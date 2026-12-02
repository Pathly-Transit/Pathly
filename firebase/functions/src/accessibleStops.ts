import type { AgencyId } from './gtfsAgencies';
import { loadAgencyStaticData, prepareAgencyStaticData } from './gtfsStaticData';

/**
 * Which of an agency's stops a wheelchair user can board at. `everyStop`: the whole agency is
 * step-free (every fixed-route bus kneels or carries a ramp or lift, and every ferry boards level),
 * so its stops aren't listed.
 */
export type AccessibleStops = { everyStop: boolean; stopIds: string[] };

/**
 * NY Open Data's "MTA Subway Stations": the subway's own GTFS has no wheelchair_boarding, so ADA
 * status comes from here. `ada` is 0 none, 1 fully accessible, 2 partially (one direction only).
 */
const SUBWAY_STATIONS_URL = 'https://data.ny.gov/resource/39hk-dx4f.json?$select=gtfs_stop_id,ada,ada_northbound,ada_southbound&$limit=1000';
const SUBWAY_CACHE_MS = 24 * 60 * 60 * 1000;
const STEP_FREE_AGENCIES = new Set<AgencyId>(['nice', 'suffolk', 'bx', 'bk', 'mn', 'qn', 'si', 'busco', 'nycferry', 'siferry']);

/** PATH's feed doesn't say. Every New Jersey station, World Trade Center and 33rd Street; none between. */
const PATH_ACCESSIBLE_STOP_IDS = ['26724', '26727', '26728', '26729', '26730', '26731', '26732', '26733', '26734'];

type SubwayStationRow = { gtfs_stop_id?: string; ada?: string; ada_northbound?: string; ada_southbound?: string };

let subwayCache: { at: number; stopIds: string[] } | null = null;

/** Subway stations (and, where only one direction is, their "N"/"S" platforms) with step-free access. */
export function subwayAccessibleStopIds(rows: readonly SubwayStationRow[]): string[] {
  const ids = new Set<string>();
  for (const row of rows) {
    const station = row.gtfs_stop_id?.trim();
    if (!station || !row.ada || row.ada === '0') continue;
    const north = row.ada === '1' || row.ada_northbound === '1';
    const south = row.ada === '1' || row.ada_southbound === '1';
    if (north && south) ids.add(station);
    if (north) ids.add(`${station}N`);
    if (south) ids.add(`${station}S`);
  }
  return [...ids].sort();
}

async function subwayStopIds(): Promise<string[]> {
  if (subwayCache && Date.now() - subwayCache.at < SUBWAY_CACHE_MS) return subwayCache.stopIds;
  try {
    const response = await fetch(SUBWAY_STATIONS_URL, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`subway stations ${response.status}`);
    const stopIds = subwayAccessibleStopIds((await response.json()) as SubwayStationRow[]);
    if (stopIds.length > 0) subwayCache = { at: Date.now(), stopIds };
    return stopIds;
  } catch {
    // Stale beats nothing: a station's elevator status changes rarely.
    return subwayCache?.stopIds ?? [];
  }
}

/** See AccessibleStops. Agencies whose GTFS carries wheelchair_boarding (LIRR) are read from it. */
export async function getAccessibleStops(agencyId: AgencyId): Promise<AccessibleStops> {
  if (STEP_FREE_AGENCIES.has(agencyId)) return { everyStop: true, stopIds: [] };
  if (agencyId === 'subway') return { everyStop: false, stopIds: await subwayStopIds() };
  if (agencyId === 'path') return { everyStop: false, stopIds: [...PATH_ACCESSIBLE_STOP_IDS] };
  const { stopsById } = loadAgencyStaticData(agencyId);
  const stopIds: string[] = [];
  for (const stop of stopsById.values()) {
    // A platform with no answer of its own takes its station's (GTFS wheelchair_boarding inheritance).
    const wheelchair = stop.wheelchair ?? (stop.parentStation ? stopsById.get(stop.parentStation)?.wheelchair : null);
    if (wheelchair) stopIds.push(stop.stopId);
  }
  return { everyStop: false, stopIds: stopIds.sort() };
}

/** An agency's step-free stops, for planning; null when every one is. */
export type StepFreeLookup = (agencyId: AgencyId) => Promise<ReadonlySet<string> | null>;

const PLANNING_CACHE_MS = 24 * 60 * 60 * 1000;
const planningCache = new Map<AgencyId, { at: number; stops: ReadonlySet<string> }>();

/** An agency's step-free stops; none when they can't be found out, so nothing unknown is called step-free. */
export const stepFreeStops: StepFreeLookup = async (agencyId) => {
  const cached = planningCache.get(agencyId);
  if (cached && Date.now() - cached.at < PLANNING_CACHE_MS) return cached.stops;
  if (STEP_FREE_AGENCIES.has(agencyId)) return null;
  if (agencyId !== 'subway' && agencyId !== 'path') await prepareAgencyStaticData(agencyId).catch(() => undefined);
  const stops = new Set(await getAccessibleStops(agencyId).then((answer) => answer.stopIds).catch(() => []));
  if (stops.size > 0) planningCache.set(agencyId, { at: Date.now(), stops });
  return stops;
};
