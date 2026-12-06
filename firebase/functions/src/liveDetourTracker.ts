import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';

import { AGENCY_CONFIGS, agencyConfig, MTA_BUS_AGENCY_IDS, type AgencyId } from './gtfsAgencies';
import { getRouteGeometry } from './gtfsDiscovery';
import type { RouteGeometry } from './gtfsGeometry';
import { fetchRealtimeFeed } from './gtfsRealtime';
import { isAgencyAvailable, loadAgencyStaticData, prepareAgencyStaticData } from './gtfsStaticData';
import {
  detectGpsDetours, EMPTY_DETOUR_STATE, mergeDetours, skippedStopDetours, stepDetourState, waysFromGeometry,
  type DetourMode, type DetourState, type SkippingTrip, type VehicleReading, type Way,
} from './gpsDetours';
import type { LiveDetour } from './liveDetours';
import { walkingPath } from './walkingGraph';

/**
 * Every minute, each GPS agency's live feeds are read once and its vehicles followed off their
 * lines (gpsDetours.ts). What that finds is saved in Firestore, so every server answers alike:
 * route status, trip plans and the maps' detour lines all read it from there.
 */

const COLLECTION = 'liveDetours';
/** Saved detours older than this are from a tracker that stopped: none are shown rather than old ones. */
const STALE_AFTER_MS = 5 * 60_000;
/** A server reads the saved detours again after this. */
const READ_CACHE_MS = 30_000;
/** Readings older than this are a vehicle the feed stopped hearing from. */
const READING_MAX_AGE_MS = 5 * 60_000;
/** Line geometry is read from storage this many routes at a time. */
const GEOMETRY_CONCURRENCY = 16;

/**
 * A bus's way between two readings along the street graph (it's built for walking, but a bus on a
 * city detour drives the same streets). Only a way about as long as the straight line counts: a
 * longer one is the graph going around something a bus drove through, and a footpath shortcut
 * can't be much shorter than the straight line.
 */
const MAX_SNAP_DETOUR = 1.6;
const SNAP_SLACK_METERS = 120;
function snapToStreets(from: { lat: number; lon: number }, to: { lat: number; lon: number }): { lat: number; lon: number }[] | null {
  const straight = Math.hypot((to.lon - from.lon) * Math.cos((from.lat * Math.PI) / 180) * 111_320, (to.lat - from.lat) * 110_540);
  if (straight < 30) return null;
  const limit = straight * MAX_SNAP_DETOUR + SNAP_SLACK_METERS;
  const walk = walkingPath(from.lat, from.lon, to.lat, to.lon, limit);
  return walk && walk.meters <= limit ? walk.path : null;
}

const BUS_AGENCIES: readonly AgencyId[] = [...MTA_BUS_AGENCY_IDS, 'nice', 'suffolk', 'njtbus'];
const RAIL_AGENCIES: readonly AgencyId[] = ['lirr', 'metronorth', 'njtrail', 'path'];

/**
 * How an agency's detours are seen from GPS, or null: the subway's are seen from the stops its trains
 * make (liveDetours.ts), and ferries are left out, since a boat's way across the water varies too
 * much from its drawn route to tell a detour from a usual trip.
 */
export function gpsDetourMode(agencyId: AgencyId): DetourMode | null {
  if (agencyConfig(agencyId).positionsFromStops) return null;
  if (BUS_AGENCIES.includes(agencyId)) return 'bus';
  if (RAIL_AGENCIES.includes(agencyId)) return 'rail';
  return null;
}

const firestore = () => getFirestore(getApps()[0] ?? initializeApp());

type Saved = { updatedAt: number; state: DetourState; detours: Record<string, LiveDetour[]> };

async function readSaved(agencyId: AgencyId): Promise<Saved | null> {
  const doc = await firestore().collection(COLLECTION).doc(agencyId).get();
  const json = doc.data()?.json;
  if (typeof json !== 'string') return null;
  try {
    return JSON.parse(json) as Saved;
  } catch {
    return null;
  }
}

/** The last state this server saved, so a warm tracker doesn't read it back each minute. */
const lastSaved = new Map<AgencyId, Saved>();

async function mapLimited<T, R>(items: readonly T[], limit: number, each: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await each(items[index]!);
    }
  }));
  return results;
}

/** One agency's step: read its feeds once, follow its vehicles, save what's found. Returns the detours found. */
export async function trackAgencyDetours(agencyId: AgencyId, nowMs = Date.now()): Promise<number> {
  const mode = gpsDetourMode(agencyId);
  const config = AGENCY_CONFIGS[agencyId];
  if (!mode) return 0;
  if (config.liveFeedSecret !== undefined && !process.env[config.liveFeedSecret]) return 0;
  await prepareAgencyStaticData(agencyId);
  if (!isAgencyAvailable(agencyId)) return 0;
  const { routesById, tripsById } = loadAgencyStaticData(agencyId);

  // Most agencies have one feed for every route (MTA Bus Time's covers all six bus agencies): asked once.
  const requests = new Map<string, Record<string, string> | undefined>();
  for (const routeId of routesById.keys()) {
    try {
      for (const request of config.feedRequestsForRoute(routeId)) requests.set(request.url, request.headers);
    } catch {
      // A route no feed carries.
    }
  }
  const feeds = await Promise.all([...requests].map(([url, headers]) => fetchRealtimeFeed(url, headers).catch(() => null)));

  const readings: VehicleReading[] = [];
  const skipping: SkippingTrip[] = [];
  for (const feed of feeds) {
    if (!feed || feed.differential) continue;
    for (const entity of feed.entities) {
      if (entity.isDeleted) continue;
      const vehicle = entity.vehicle;
      const tripId = vehicle?.trip?.tripId;
      if (vehicle?.position && tripId) {
        // `||`: protobufjs reports an absent route_id as "".
        const routeId = vehicle.trip?.routeId || tripsById.get(tripId)?.routeId;
        const t = (vehicle.timestamp != null ? Number(String(vehicle.timestamp)) * 1000 : null) || feed.observedAt || nowMs;
        if (routeId && routesById.has(routeId) && nowMs - t <= READING_MAX_AGE_MS) {
          readings.push({ vehicleId: vehicle.vehicle?.id || tripId, routeId, t, lat: vehicle.position.latitude, lon: vehicle.position.longitude });
        }
      }
      const update = entity.tripUpdate;
      if (update?.trip.tripId && (update.stopTimeUpdate ?? []).some((stop) => stop.scheduleRelationship === 1)) {
        const routeId = update.trip.routeId || tripsById.get(update.trip.tripId)?.routeId;
        if (routeId && routesById.has(routeId)) {
          const meta = tripsById.get(update.trip.tripId);
          skipping.push({
            routeId,
            tripId: update.trip.tripId,
            directionId: meta?.directionId ?? null,
            stops: (update.stopTimeUpdate ?? []).filter((stop) => stop.stopId).map((stop) => ({ stopId: stop.stopId!, skipped: stop.scheduleRelationship === 1 })),
          });
        }
      }
    }
  }

  const routeIds = [...new Set([...readings.map((each) => each.routeId), ...skipping.map((trip) => trip.routeId)])];
  const ways = new Map<string, Way[]>();
  await mapLimited(routeIds, GEOMETRY_CONCURRENCY, async (routeId) => {
    const geometry = await Promise.all(([0, 1] as const).map((directionId) => getRouteGeometry(agencyId, routeId, directionId).catch(() => null)));
    ways.set(routeId, waysFromGeometry(geometry as [RouteGeometry | null, RouteGeometry | null]));
  });
  const waysOf = (routeId: string) => ways.get(routeId) ?? [];

  const previous = lastSaved.get(agencyId) ?? await readSaved(agencyId).catch(() => null);
  const state = stepDetourState(previous?.state ?? EMPTY_DETOUR_STATE, readings, waysOf, mode, nowMs);
  const detours = mergeDetours(detectGpsDetours(state, waysOf, mode, mode === 'bus' ? snapToStreets : undefined), skippedStopDetours(skipping, waysOf));
  const saved: Saved = { updatedAt: nowMs, state, detours: Object.fromEntries(detours) };
  await firestore().collection(COLLECTION).doc(agencyId).set({ updatedAt: nowMs, json: JSON.stringify(saved) });
  lastSaved.set(agencyId, saved);
  return [...detours.values()].reduce((sum, each) => sum + each.length, 0);
}

/** Every GPS agency's step; one failing (its feed down) leaves the others. */
export async function trackAllLiveDetours(nowMs = Date.now()): Promise<void> {
  const agencies = (Object.keys(AGENCY_CONFIGS) as AgencyId[]).filter((agencyId) => gpsDetourMode(agencyId) !== null);
  const results = await Promise.allSettled(agencies.map((agencyId) => trackAgencyDetours(agencyId, nowMs)));
  const failed = agencies.filter((_, index) => results[index]!.status === 'rejected');
  const found = results.reduce((sum, result) => sum + (result.status === 'fulfilled' ? result.value : 0), 0);
  if (failed.length > 0) {
    logger.warn('Some agencies could not be checked for detours', {
      event: 'live_detours_partial',
      failed,
      reasons: results.flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : [])).slice(0, 3),
    });
  }
  if (found > 0) logger.info('Live detours found', { event: 'live_detours_found', found });
}

const readCache = new Map<AgencyId, { at: number; promise: Promise<ReadonlyMap<string, readonly LiveDetour[]>> }>();
const NONE: ReadonlyMap<string, readonly LiveDetour[]> = new Map();

/** Live status never waits on the saved detours longer than this: it goes without them. */
const READ_BUDGET_MS = 1_500;

/**
 * A GPS agency's saved detours by route; none when the tracker hasn't saved any lately, Firestore
 * is slow to answer, or there's no project to read from (tests, local runs).
 */
export function getStoredDetours(agencyId: AgencyId, nowMs = Date.now()): Promise<ReadonlyMap<string, readonly LiveDetour[]>> {
  if (!gpsDetourMode(agencyId) || (!process.env.GCLOUD_PROJECT && !process.env.FIREBASE_CONFIG)) return Promise.resolve(NONE);
  const cached = readCache.get(agencyId);
  if (cached && nowMs - cached.at < READ_CACHE_MS) return cached.promise;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), READ_BUDGET_MS);
  });
  const promise = Promise.race([readSaved(agencyId), late])
    .then((saved) => (saved && nowMs - saved.updatedAt <= STALE_AFTER_MS ? new Map(Object.entries(saved.detours)) : NONE))
    .catch(() => NONE)
    .finally(() => clearTimeout(timer));
  readCache.set(agencyId, { at: nowMs, promise });
  return promise;
}

/** Unit-test dependency injection only. */
export function clearStoredDetoursForTests(): void {
  readCache.clear();
  lastSaved.clear();
}
