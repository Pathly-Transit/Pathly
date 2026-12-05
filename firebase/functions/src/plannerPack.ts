import { logger } from 'firebase-functions';

import { AGENCY_CONFIGS, type AgencyId } from './gtfsAgencies';
import type { GtfsEntrance } from './gtfsFeed';
import { currentSnapshotVersion, readPlannerPackObject, savePlannerPackObject } from './gtfsSnapshots';
import {
  agencySnapshotVersion,
  hasHydratedSnapshot,
  loadAgencyStaticData,
  loadRouteStopTimes,
  readRoutingTimetableFile,
  setRoutingOnlyVersion,
} from './gtfsStaticData';
import { decodeRoutingTimetable, encodeRoutingTimetable, type RoutingTimetable } from './routingTimetable';
import { setStationSource, type StationSource } from './stationEntrances';
import { decodeRunTimetable, knowScheduleVersion, scheduleVersionForTimetable } from './tripRunSchedule';

/**
 * The planner pack: every agency's routing timetable in one file, saved by the daily refresh, with
 * the few other things planning reads (stations' published entrances). A cold planner downloads
 * this instead of every agency's whole snapshot. An agency whose entry isn't from the snapshot now
 * published is read from its snapshot, as before.
 */

/** Bumped whenever the file's format or what's built into it changes; an older file is then ignored. */
export const PLANNER_PACK_FORMAT = 1;
/** How long an instance waits before reading the file again for an agency it doesn't match. */
const RECHECK_MS = 5 * 60_000;

type EntryHeader = { agencyId: AgencyId; version: string; scheduleVersion: string; size: number; entrances: [stationId: string, points: GtfsEntrance[]][] };
type PackHeader = { format: number; agencies: EntryHeader[] };
export type PackedAgency = { version: string; timetable: RoutingTimetable };

/**
 * The timetable with each trip's GTFS stop sequences, which older prepared files don't carry (the
 * live lookups then read each route's stop times, which a packed agency doesn't have here).
 */
async function withStopSequences(agencyId: AgencyId, timetable: RoutingTimetable): Promise<RoutingTimetable> {
  if (timetable.tripSequenceStart) return timetable;
  const starts = new Uint32Array(timetable.tripIds.length + 1);
  const sequences: number[] = [];
  // A route at a time, so a city agency's stop times aren't all held at once.
  let trip = 0;
  let stopBase = 0;
  for (const pattern of timetable.patterns) {
    const { byTrip } = await loadRouteStopTimes(agencyId, timetable.routes[pattern.route]!.id);
    for (let index = 0; index < pattern.tripCount; index += 1, trip += 1) {
      const rows = [...(byTrip.get(timetable.tripIds[trip]!) ?? [])].sort((a, b) => a.stopSequence - b.stopSequence)
        .filter((row, at, all) => at === 0 || row.stopId !== all[at - 1]!.stopId);
      const matches = rows.length === pattern.stopCount
        && rows.every((row, at) => row.stopId === timetable.stopIds[timetable.patternStops[stopBase + at]!] && Number.isSafeInteger(row.stopSequence) && row.stopSequence >= 0);
      for (let at = 0; at < pattern.stopCount; at += 1) sequences.push(matches ? rows[at]!.stopSequence : -1);
      starts[trip + 1] = sequences.length;
    }
    stopBase += pattern.stopCount;
  }
  return { ...timetable, tripSequenceStart: starts, tripStopSequence: Int32Array.from(sequences) };
}

/** Builds the pack's bytes from this instance's loaded agencies (which the caller has prepared). */
export async function buildPlannerPack(agencyIds: readonly AgencyId[]): Promise<{ body: Buffer; agencies: AgencyId[] }> {
  const headers: EntryHeader[] = [];
  const files: Buffer[] = [];
  for (const agencyId of agencyIds) {
    const version = agencySnapshotVersion(agencyId);
    if (!version) continue;
    try {
      const file = await readRoutingTimetableFile(agencyId);
      if (!file) continue;
      const timetable = decodeRunTimetable(file);
      const full = await withStopSequences(agencyId, timetable);
      const saved = full === timetable ? file : encodeRoutingTimetable(full);
      headers.push({ agencyId, version, scheduleVersion: scheduleVersionForTimetable(timetable), size: saved.length, entrances: [...(loadAgencyStaticData(agencyId).entrancesByStation ?? [])] });
      files.push(saved);
    } catch (error) {
      logger.warn("Could not pack an agency's timetable for planning", { agencyId, event: 'planner_pack_agency_failed', reason: error instanceof Error ? error.message : String(error) });
    }
  }
  if (headers.length === 0) throw new Error('no agency timetable to pack');
  const json = Buffer.from(JSON.stringify({ format: PLANNER_PACK_FORMAT, agencies: headers } satisfies PackHeader));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(json.length, 0);
  return { body: Buffer.concat([length, json, ...files]), agencies: headers.map(({ agencyId }) => agencyId) };
}

export async function savePlannerPack(agencyIds: readonly AgencyId[]): Promise<{ agencies: AgencyId[]; bytes: number }> {
  const { body, agencies } = await buildPlannerPack(agencyIds);
  await savePlannerPackObject(body);
  return { agencies, bytes: body.length };
}

type PackEntry = { header: EntryHeader; file: Buffer };
/** The pack's entries, still compressed. Throws when the file isn't one. */
export function readPackEntries(body: Buffer): Map<AgencyId, PackEntry> {
  const length = body.readUInt32LE(0);
  const header = JSON.parse(body.toString('utf8', 4, 4 + length)) as PackHeader;
  const entries = new Map<AgencyId, PackEntry>();
  if (header.format !== PLANNER_PACK_FORMAT) return entries;
  let offset = 4 + length;
  for (const entry of header.agencies) {
    const file = body.subarray(offset, offset + entry.size);
    offset += entry.size;
    if (file.length !== entry.size) throw new Error('planner pack is truncated');
    if (AGENCY_CONFIGS[entry.agencyId]) entries.set(entry.agencyId, { header: entry, file });
  }
  return entries;
}

let pack: { readAtMs: number; entries: Promise<Map<AgencyId, PackEntry>> } | undefined;
const adopted = new Map<AgencyId, PackedAgency>();

function packEntries(nowMs: number, reread: boolean): Promise<Map<AgencyId, PackEntry>> {
  if (pack && (!reread || nowMs - pack.readAtMs < RECHECK_MS)) return pack.entries;
  const entries = readPlannerPackObject().then((body) => (body ? readPackEntries(body) : new Map<AgencyId, PackEntry>())).catch((error: unknown) => {
    logger.warn('Could not read the planner pack', { event: 'planner_pack_failed', reason: error instanceof Error ? error.message : String(error) });
    return new Map<AgencyId, PackEntry>();
  });
  pack = { readAtMs: nowMs, entries };
  return entries;
}

function stationSource(timetable: RoutingTimetable, entrances: EntryHeader['entrances']): StationSource {
  const indexes = new Map(timetable.stopIds.map((stopId, index) => [stopId, index]));
  const published = new Map(entrances);
  return {
    station(stopId) {
      const own = indexes.get(stopId);
      const parent = own === undefined ? -1 : timetable.stopParent[own]!;
      const index = parent >= 0 ? parent : own;
      const id = index === undefined ? stopId : timetable.stopIds[index]!;
      return {
        id,
        ...(index === undefined ? {} : { point: { lat: timetable.stopLat[index]! / 1e6, lon: timetable.stopLon[index]! / 1e6 } }),
        published: published.get(id) ?? [],
      };
    },
  };
}

/**
 * The agency from the pack, in use from now on (its version, run schedules and station entrances
 * answer from it), or null when the pack has nothing from the snapshot now published, or this
 * instance already holds the agency's whole snapshot.
 */
export async function packedAgency(agencyId: AgencyId, nowMs = Date.now()): Promise<PackedAgency | null> {
  if (hasHydratedSnapshot(agencyId)) return null;
  const [version, entries] = await Promise.all([currentSnapshotVersion(agencyId, nowMs), packEntries(nowMs, false)]);
  const current = adopted.get(agencyId);
  // The published version can't be read just now: the last one used still serves.
  if (version === null) return current ?? null;
  if (current?.version === version) return current;
  let entry = entries.get(agencyId);
  if (entry?.header.version !== version) entry = (await packEntries(nowMs, true)).get(agencyId);
  if (!entry || entry.header.version !== version) return null;
  try {
    const timetable = decodeRoutingTimetable(entry.file);
    const packed = { version, timetable };
    knowScheduleVersion(timetable, entry.header.scheduleVersion);
    setRoutingOnlyVersion(agencyId, version);
    setStationSource(agencyId, stationSource(timetable, entry.header.entrances));
    adopted.set(agencyId, packed);
    return packed;
  } catch (error) {
    logger.warn("Could not read an agency's packed timetable", { agencyId, event: 'planner_pack_agency_unreadable', reason: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

/** The agency is read from its snapshot instead: its whole timetable answers from now on. */
export function releasePackedAgency(agencyId: AgencyId): void {
  if (!adopted.delete(agencyId)) return;
  setRoutingOnlyVersion(agencyId, null);
  setStationSource(agencyId, null);
}

/** Every stop of a packed agency, by name and place. */
export function* packedStops({ timetable }: PackedAgency): Generator<{ stopId: string; name: string; lat: number; lon: number }> {
  for (let index = 0; index < timetable.stopIds.length; index += 1) {
    yield { stopId: timetable.stopIds[index]!, name: timetable.stopNames[index]!, lat: timetable.stopLat[index]! / 1e6, lon: timetable.stopLon[index]! / 1e6 };
  }
}

/** Unit-test isolation only. */
export function resetPlannerPackForTests(): void {
  pack = undefined;
  for (const agencyId of [...adopted.keys()]) releasePackedAgency(agencyId);
}
