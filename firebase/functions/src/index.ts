import { logger } from 'firebase-functions';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { defineSecret } from 'firebase-functions/params';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';

import { getAccessibleStops as findAccessibleStops } from './accessibleStops';
import { requireAdmin } from './admin';
import { collectBackendStatus } from './backendStatus';
import { isRideReportKind, routeRideReports, saveRideReport, withReports, type RideReportKind } from './rideReports';
import { deleteRideSession, MAX_RIDER_ACCURACY_METERS, riderGapAllowed, routeRideSessions, saveRideSession, withRiders } from './rideSessions';
import { getWinterAlerts, holidayService, type HolidayService } from './serviceOutlook';
import { enforceCallableSecurity, peekRateLimits, type CallableRateLimit } from './callableSecurity';
import {
  agenciesNearStops,
  describeRoute,
  describeRouteAt,
  LINE_INDEX_FORMAT,
  MAP_LINES_FORMAT,
  listLines,
  findNearbyTransit as findNearbyTransitDiscovery,
  getAgencyLines as getAgencyLinesDiscovery,
  getNearestStopForRoute,
  getRouteGeometry as getRouteGeometryDiscovery,
  getRouteTransfers as getRouteTransfersDiscovery,
  getWalkingPathBetween,
  getWalkingPathToStop,
  liveNearbySource,
  searchRoutes,
  type StopTransfer,
} from './gtfsDiscovery';
import { AGENCY_CONFIGS, agencyConfig, type AgencyId } from './gtfsAgencies';
import { getStopPredictions } from './gtfsSchedule';
import { readLineIndex, readMapLines, refreshAllGtfsSnapshots, saveLineIndex, saveMapLines } from './gtfsSnapshots';
import { availableAgencyIds, isAgencyAvailable, loadAgencyStaticData, loadGlobalStopRouteIndex, prepareAgencyStaticData } from './gtfsStaticData';
import { nearbyIndexSource, saveNearbyIndex } from './gtfsNearbyIndex';
import { readRouteShape, saveRouteShapes } from './gtfsRouteShapes';
import { isKeepWarmCall, keepWarm, pingFunctions } from './keepWarm';
import { getLineAlerts, getRouteAlerts } from './gtfsAlerts';
import { sendSavedRouteAlerts } from './routeAlerts';
import { parsePushInstallationRequest, updatePushInstallation as savePushInstallation } from './pushInstallations';
import { getAgencyDetours, getRouteStatus } from './gtfsStatus';
import { trackAllLiveDetours } from './liveDetourTracker';
import { isInServiceArea } from './serviceArea';
import { lookupStations, prepareStopSearch, saveStopSearchIndex, searchStops, type StationLookup } from './stopSearch';
import { createFareEstimator } from './tripFares';
import { packedAgency, packedStops, savePlannerPack } from './plannerPack';
import { planTransitTrip, recoveryCoverageFor, warmTripPlanner } from './tripPlanner';
import type { RecoveryCoverage } from './tripRecoveryNetwork';
import {
  MAX_WALK_ONLY_MINUTES,
  type Itinerary,
  type LatLng,
  type PlanTripRequest,
  type TripEndpoint,
  type TravelModeOption,
  type TripPreference,
  walkOnlyItinerary,
  walkOnlyLimitMeters,
} from './tripPlanning';
import { walkingPath } from './walkingGraph';
import { addLiveStatus, disruptedLines, orderByDisruption } from './tripLive';
import { parseTripLiveRequest, selectedTripStatus } from './selectedTripStatus';
import { parseResolveRideGuideRunRequest, resolveRideGuideRun as resolveRideGuideSelection } from './rideGuideRun';
import type { ResolveRideGuideRunRequest, TripLiveRequest } from './tripLiveTypes';
import type { RouteGeometry } from './gtfsGeometry';
import { withStopEntrances, type StationSource } from './stationEntrances';

const CALLABLE_RUNTIME_SERVICE_ACCOUNT = 'pathly-callable-runtime@pathly-b7f0f.iam.gserviceaccount.com';
const GTFS_WRITER_SERVICE_ACCOUNT = 'pathly-gtfs-writer@pathly-b7f0f.iam.gserviceaccount.com';

/** Set once with: firebase functions:secrets:set GOOGLE_MAPS_API_KEY */
const googleMapsApiKey = defineSecret('GOOGLE_MAPS_API_KEY');
/** Set once with: firebase functions:secrets:set SWIFTLY_API_KEY. Needed for NICE Bus/Suffolk County Transit's real-time feeds (hosted by Swiftly, a third-party provider); not used by LIRR or subway. */
const swiftlyApiKey = defineSecret('SWIFTLY_API_KEY');
/** Set once with: firebase functions:secrets:set MTA_BUS_TIME_API_KEY. MTA Bus Time's live feed for every NYC city bus. */
const mtaBusTimeApiKey = defineSecret('MTA_BUS_TIME_API_KEY');
/**
 * Set once with: firebase functions:secrets:set NJ_TRANSIT_USERNAME (and NJ_TRANSIT_PASSWORD). NJ Transit's
 * developer account, traded for the token its rail and bus APIs take (njTransitApi.ts).
 */
const njTransitUsername = defineSecret('NJ_TRANSIT_USERNAME');
const njTransitPassword = defineSecret('NJ_TRANSIT_PASSWORD');
/** Every secret a live feed may need. */
const liveFeedSecrets = [swiftlyApiKey, mtaBusTimeApiKey, njTransitUsername, njTransitPassword];

// Keep false until web and native releases are producing valid App Check tokens. This is
// version-controlled deliberately so a deploy from a machine missing local config cannot
// silently change enforcement.
const enforceTransitAppCheck = false;
// Static GTFS roots and indexes switch together at request boundaries. One request per transit
// instance prevents an in-flight request from observing a mixture of two daily snapshots.
const protectedCallableOptions = {
  concurrency: 1,
  enforceAppCheck: enforceTransitAppCheck,
  maxInstances: 10,
  memory: '1GiB',
  serviceAccount: CALLABLE_RUNTIME_SERVICE_ACCOUNT,
} as const;
// Swiftly's NICE/Suffolk feeds have a shared provider quota. Keeping live status on one instance
// makes the short in-process feed cache coalesce every route poll into one upstream request per
// feed, while the CPU-heavy static-data endpoints can still scale horizontally.
const liveStatusCallableOptions = { ...protectedCallableOptions, maxInstances: 1 } as const;
const RATE_LIMITS = {
  // Live/nearest calls run per visible route every 30 seconds and after meaningful GPS updates.
  getRouteLiveStatus: { userPerMinute: 600 },
  // One batch per refresh of the cards on screen (every 15 s, plus on scrolling and moving).
  getRoutesLiveStatus: { userPerMinute: 120 },
  // One bounded batch for the selected journey, normally every 15–30 seconds while active.
  getTripLiveStatus: { userPerMinute: 30 },
  resolveRideGuideRun: { userPerMinute: 30 },
  // Opened on demand from route detail's "More departures" card.
  getStopDepartures: { userPerMinute: 60 },
  findNearbyTransit: { userPerMinute: 30 },
  getNearestRouteStop: { userPerMinute: 600 },
  // Route detail asks again only when its stop changes or the rider moves.
  getWalkingPath: { userPerMinute: 60 },
  getRouteGeometry: { userPerMinute: 120 },
  // The home map's line layers: one call per agency switched on.
  getAgencyLines: { userPerMinute: 30 },
  // Maps ask every two minutes while they show the agency's lines.
  getLineDetours: { userPerMinute: 30 },
  getAccessibleStops: { userPerMinute: 30 },
  // Each plan runs Pathly's own planner (several timetable searches) on a transit instance.
  planTrip: { userPerMinute: 20 },
  geocodeAddress: { userPerMinute: 10 },
  // "Choose on map" names the pin once the map comes to rest.
  reverseGeocode: { userPerMinute: 30 },
  // About one call per pause in typing, alongside Google's suggestions.
  searchTransitStops: { userPerMinute: 60 },
  searchTransitRoutes: { userPerMinute: 60 },
  // The app's line index: fetched once a day or so per device.
  listTransitLines: { userPerMinute: 10 },
  // Opening a line from a stop or transfer badge in route view.
  describeTransitRoute: { userPerMinute: 60 },
  // A rider on a vehicle reports about every 30 seconds.
  reportRide: { userPerMinute: 10 },
  stopRide: { userPerMinute: 10 },
  // A rider tapping how their ride is going.
  reportRideCondition: { userPerMinute: 10 },
  // Route View, at most once per 15 minutes per device.
  getServiceOutlook: { userPerMinute: 10 },
  // Admin-only; each call checks every live feed.
  getBackendStatus: { userPerMinute: 6 },
} satisfies Record<string, CallableRateLimit>;

// Live feeds are usually already cached by route status polling; a slow one isn't waited on long.
const TRIP_LIVE_BUDGET_MS = 2_500;
let tripLiveLookup: Parameters<typeof addLiveStatus>[3];
/** Unit-test dependency injection only. */
export function setTripLiveLookupForTests(lookup: typeof tripLiveLookup): void {
  tripLiveLookup = lookup;
}
let tripAlertsLookup: Parameters<typeof addLiveStatus>[5];
/** Unit-test dependency injection only. */
export function setTripAlertsLookupForTests(lookup: typeof tripAlertsLookup): void {
  tripAlertsLookup = lookup;
}
let tripDetoursLookup: Parameters<typeof addLiveStatus>[6];
/** Unit-test dependency injection only. */
export function setTripDetoursLookupForTests(lookup: typeof tripDetoursLookup): void {
  tripDetoursLookup = lookup;
}

/** Refresh official static feeds daily; each agency publishes atomically and retries safely. */
export const refreshGtfsStaticData = onSchedule(
  {
    concurrency: 1,
    maxBackoffSeconds: 300,
    maxInstances: 1,
    // City bus feeds (Brooklyn: 164 MB unpacked, 2.4M stop times) are staged and prepared in /tmp,
    // which is held in memory, and their route files uploaded one by one: room for both, once a day.
    memory: '4GiB',
    minBackoffSeconds: 60,
    retryCount: 3,
    // Just after midnight, so a feed waiting for its start date takes over as that day begins.
    schedule: '15 0 * * *',
    serviceAccount: GTFS_WRITER_SERVICE_ACCOUNT,
    timeZone: 'America/New_York',
    timeoutSeconds: 1800,
    // NJ Transit's timetables come from its token-authenticated API.
    secrets: [njTransitUsername, njTransitPassword],
  },
  async () => {
    try {
      await refreshAllGtfsSnapshots();
    } finally {
      // Even after one agency failed: the others' new lines still belong in the list.
      await saveCurrentLineIndex();
      await saveCurrentPlannerPack();
      await saveCurrentNearbyIndex();
      await saveCurrentStopSearchIndex();
      await saveCurrentMapLines();
      await saveCurrentRouteShapes();
    }
  },
);

/**
 * Builds the app's line list from every agency's current snapshot and saves it, so a cold
 * listTransitLines reads one small file instead of loading every agency. A failure is only logged:
 * listTransitLines then keeps the previous list, or builds its own.
 */
export async function saveCurrentLineIndex(): Promise<void> {
  try {
    await prepareAllAgencyStaticData({ tolerant: true });
    const lines = listLines();
    if (lines.length === 0) throw new Error('no lines to save');
    await saveLineIndex(LINE_INDEX_FORMAT, lines);
    logger.info('Saved the line list', { event: 'line_index_saved', lineCount: lines.length });
  } catch (error) {
    logger.warn('Could not save the line list', { event: 'line_index_failed', reason: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Builds the nearby index (gtfsNearbyIndex.ts) from every agency's current snapshot and saves it,
 * so a nearby search reads small files instead of downloading timetables. A failure is only
 * logged: searches then keep the previous index where it still matches, or read the timetables.
 */
export async function saveCurrentNearbyIndex(): Promise<void> {
  const startedAt = Date.now();
  try {
    await prepareAllAgencyStaticData({ tolerant: true });
    const { saved, bytes } = await saveNearbyIndex(availableAgencyIds());
    logger.info('Saved the nearby index', { event: 'nearby_index_saved', agencies: saved, bytes, ms: Date.now() - startedAt });
  } catch (error) {
    logger.warn('Could not save the nearby index', { event: 'nearby_index_failed', reason: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Builds the stop search index (stopSearch.ts) from every agency's current snapshot and saves it,
 * so a cold search reads one small file instead of every timetable. A failure is only logged:
 * searches then keep the previous index, or read the timetables.
 */
export async function saveCurrentStopSearchIndex(): Promise<void> {
  try {
    await prepareAllAgencyStaticData({ tolerant: true });
    const { stops, bytes } = await saveStopSearchIndex();
    logger.info('Saved the stop search index', { event: 'stop_search_index_saved', stops, bytes });
  } catch (error) {
    logger.warn('Could not save the stop search index', { event: 'stop_search_index_failed', reason: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Saves every agency's routing timetable in one file (plannerPack.ts), so a cold trip planner reads
 * that instead of every snapshot. A failure is only logged: the planner then reads the snapshots.
 */
export async function saveCurrentPlannerPack(): Promise<void> {
  const startedAt = Date.now();
  try {
    await prepareAllAgencyStaticData({ tolerant: true });
    const { agencies, bytes } = await savePlannerPack(availableAgencyIds());
    logger.info('Saved the planner pack', { event: 'planner_pack_saved', agencies, bytes, ms: Date.now() - startedAt });
  } catch (error) {
    logger.warn('Could not save the planner pack', { event: 'planner_pack_save_failed', reason: error instanceof Error ? error.message : String(error) });
  }
}

/** Every LIRR stop, for its fare zones: from the planner pack, else its timetable. */
async function lirrStops(): Promise<Iterable<{ name: string; lat: number; lon: number }>> {
  const packed = await packedAgency('lirr').catch(() => null);
  if (packed) return packedStops(packed);
  await prepareAgencyStaticData('lirr');
  return loadAgencyStaticData('lirr').stopsById.values();
}

/** NJ Transit's rail stations, for matching a ride's stations to their fares; none until its timetable is published. */
async function njtRailStops(): Promise<Iterable<{ stopId: string; name: string; lat: number; lon: number }>> {
  const packed = await packedAgency('njtrail').catch(() => null);
  if (packed) return packedStops(packed);
  try {
    await prepareAgencyStaticData('njtrail');
    return [...loadAgencyStaticData('njtrail').stopsById.entries()].map(([stopId, stop]) => ({ stopId, name: stop.name, lat: stop.lat, lon: stop.lon }));
  } catch {
    return [];
  }
}

/**
 * Saves each route's line, stops and transfers (gtfsRouteShapes.ts), so route view reads one small file. An
 * agency that fails is only logged: getRouteGeometry then reads its timetable.
 */
export async function saveCurrentRouteShapes(): Promise<void> {
  const startedAt = Date.now();
  const { saved, routes } = await saveRouteShapes(availableAgencyIds());
  logger.info('Saved the route shapes', { event: 'route_shapes_saved', agencies: saved, routes, ms: Date.now() - startedAt });
}

/**
 * Saves each agency's lines as the map layers draw them, so switching a layer on reads one small
 * file. An agency that fails keeps its last file; with none, getAgencyLines builds the lines.
 */
export async function saveCurrentMapLines(): Promise<void> {
  let saved = 0;
  const failed: string[] = [];
  for (const agencyId of availableAgencyIds()) {
    try {
      const lines = await getAgencyLinesDiscovery(agencyId);
      if (lines.length === 0) throw new Error('no lines to save');
      await saveMapLines(agencyId, MAP_LINES_FORMAT, lines);
      saved += 1;
    } catch {
      failed.push(agencyId);
    }
  }
  logger.info('Saved the map lines', { event: 'map_lines_saved', saved, failed });
}

/**
 * Follow buses' and trains' GPS off their lines every minute (liveDetourTracker.ts), so detours show
 * on the maps and stop lists and trip plans go around them. The subway's are found from its feed.
 */
export const trackLiveDetours = onSchedule(
  {
    maxInstances: 1,
    // Every bus agency's routes and trips are held to match vehicles to their lines.
    memory: '2GiB',
    retryCount: 0,
    schedule: '* * * * *',
    serviceAccount: CALLABLE_RUNTIME_SERVICE_ACCOUNT,
    timeZone: 'America/New_York',
    timeoutSeconds: 110,
    secrets: liveFeedSecrets,
  },
  async () => {
    await trackAllLiveDetours();
  },
);

/** Push new service alerts on riders' saved lines (routeAlerts.ts), every five minutes. */
export const sendRouteAlerts = onSchedule(
  {
    maxInstances: 1,
    retryCount: 0,
    schedule: '*/5 * * * *',
    timeZone: 'America/New_York',
    timeoutSeconds: 240,
    // NICE and Suffolk's alerts come from Swiftly; NJ Transit's from its own API.
    secrets: [swiftlyApiKey, njTransitUsername, njTransitPassword],
  },
  async () => {
    const { sent } = await sendSavedRouteAlerts();
    if (sent > 0) logger.info('Sent saved-route alerts', { sent });
  },
);

function requiredString(value: unknown, name: string, maxLength = 128): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new HttpsError('invalid-argument', `${name} is required and must be at most ${maxLength} characters`);
  }
  return value.trim();
}

function requiredAgencyId(value: unknown): AgencyId {
  const agencyId = requiredString(value, 'agencyId', 32);
  if (!Object.hasOwn(AGENCY_CONFIGS, agencyId)) throw new HttpsError('invalid-argument', 'agencyId is not supported');
  return agencyId as AgencyId;
}

function requiredRouteId(agencyId: AgencyId, value: unknown): string {
  const routeId = requiredString(value, 'routeId');
  // An agency whose timetable isn't published yet (a new on-demand one) has no routes to serve.
  if (!isAgencyAvailable(agencyId)) throw new HttpsError('unavailable', `agencyId "${agencyId}" has no timetable yet`);
  if (!loadAgencyStaticData(agencyId).routesById.has(routeId)) {
    throw new HttpsError('invalid-argument', `routeId is not supported for agencyId "${agencyId}"`);
  }
  return routeId;
}

function requiredCoordinates(lat: unknown, lon: unknown): { lat: number; lon: number } {
  if (
    typeof lat !== 'number' ||
    typeof lon !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    throw new HttpsError('invalid-argument', 'lat and lon must be valid coordinates');
  }
  return { lat, lon };
}

/** `lat`/`lon` (optional): resolve the nearest stop per direction server-side and use it instead of the given stop ids. */
type RouteLiveStatusRequest = { agencyId: AgencyId; routeId: string; direction1StopId: string; direction0StopId: string; lat?: number; lon?: number };

/**
 * Live trip updates and vehicle positions for one route on any configured agency (gtfsAgencies.ts),
 * plus departure predictions at a station — padded with the real published timetable when live
 * has nothing upcoming, for agencies where that's reliable (see getStopPredictions). One
 * callable for every agency rather than one per agency; see routes.txt/stops.txt under each
 * agency's static_data directory for valid IDs. LIRR and subway need no API key; NICE
 * Bus/Suffolk County Transit's Swiftly-hosted feeds do — declaring the secret here makes it
 * available as `process.env.SWIFTLY_API_KEY` wherever this call ends up (gtfsAgencies.ts),
 * without every other callable needing to know about it.
 * Client call: httpsCallable(functions, 'getRouteLiveStatus')({ agencyId, routeId, direction1StopId, direction0StopId }).
 * (For agencies where one stop_id serves a station regardless of direction, pass the same id
 * for both direction1StopId and direction0StopId.)
 */
export const getRouteLiveStatus = onCall<RouteLiveStatusRequest>({ ...liveStatusCallableOptions, secrets: liveFeedSecrets }, async (request) => {
  const uid = await enforceCallableSecurity(request, 'getRouteLiveStatus', RATE_LIMITS.getRouteLiveStatus);
  const data = request.data ?? ({} as RouteLiveStatusRequest);
  await prepareAgencyStaticData(requiredAgencyId(data.agencyId));
  return routeLiveStatus(data, uid);
});

const SELECTED_ALERTS_BUDGET_MS = 1_500;

/** The answer, or `fallback` when it takes longer than this (the work carries on, for the next call). */
function withinBudget<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Predictions and disruption facts for exact selected runs; never invokes the route planner. */
export const getTripLiveStatus = onCall<TripLiveRequest>({ ...liveStatusCallableOptions, minInstances: 0, secrets: liveFeedSecrets }, async (request) => {
  await enforceCallableSecurity(request, 'getTripLiveStatus', RATE_LIMITS.getTripLiveStatus);
  const data = parseTripLiveRequest(request.data);
  const unavailableAgencies = new Set<AgencyId>();
  // Complete root switches before parallel reads; a timed-out live lookup cannot race a later
  // request's snapshot preparation. A failed agency leaves the other legs independently usable.
  for (const agencyId of new Set(data.legs.map(({ runRef }) => runRef.agencyId))) {
    try { await prepareAgencyStaticData(agencyId); } catch { unavailableAgencies.add(agencyId); }
  }
  return selectedTripStatus(data, { unavailableAgencies, alertsFor: (ref) => withinBudget(getLineAlerts(ref.agencyId, ref.routeId), SELECTED_ALERTS_BUDGET_MS, []) });
});

/** Give Route View's exact chosen departure a canonical active-trip reference, without rerouting. */
export const resolveRideGuideRun = onCall<ResolveRideGuideRunRequest>({ ...protectedCallableOptions, minInstances: 0 }, async (request) => {
  await enforceCallableSecurity(request, 'resolveRideGuideRun', RATE_LIMITS.resolveRideGuideRun);
  const data = parseResolveRideGuideRunRequest(request.data);
  try { await prepareAgencyStaticData(data.agencyId); } catch { return { version: 1 as const, status: 'unknown' as const, reason: 'unavailable' as const }; }
  return resolveRideGuideSelection(data);
});

/** One route's live status — the shared body of getRouteLiveStatus and getRoutesLiveStatus. Its agency's static data must already be prepared. */
async function routeLiveStatus(data: RouteLiveStatusRequest, uid?: string) {
  const agencyId = requiredAgencyId(data.agencyId);
  const routeId = requiredRouteId(agencyId, data.routeId);
  let direction1StopId = requiredString(data.direction1StopId, 'direction1StopId');
  let direction0StopId = requiredString(data.direction0StopId, 'direction0StopId');
  // Location is optional, but when either coordinate is sent both must be valid.
  const location = data.lat !== undefined || data.lon !== undefined ? requiredCoordinates(data.lat, data.lon) : null;

  // With the rider's location, the nearest stop is resolved here (in parallel with the live
  // feed) rather than by a separate prior call, so a route needs one round trip, not two. Each
  // direction falls back to the given stop id if it can't be resolved.
  const hasLocation = location !== null;
  const [status, nearestStop, alerts, rideSessions, rideReports] = await Promise.all([
    getRouteStatus(agencyId, routeId),
    location ? getNearestStopForRoute(agencyId, routeId, location.lat, location.lon).catch(() => null) : Promise.resolve(null),
    getRouteAlerts(agencyId, routeId),
    routeRideSessions(agencyId, routeId),
    routeRideReports(agencyId, routeId),
  ]);
  direction1StopId = nearestStop?.direction1?.stopId ?? direction1StopId;
  direction0StopId = nearestStop?.direction0?.stopId ?? direction0StopId;
  const stopPredictions = await getStopPredictions(agencyId, routeId, direction1StopId, direction0StopId, status.trips);
  return { ...status, vehicles: withReports(withRiders(status.vehicles, rideSessions, uid, Date.now()), rideReports, Date.now()), stopPredictions, alerts, ...(hasLocation ? { nearestStop } : {}) };
}

type ReportRideRequest = { agencyId: AgencyId; routeId: string; tripId: string; lat: number; lon: number; accuracyMeters: number };

/**
 * A rider who opted in says they're on a vehicle (mobile/src/data/rideTracking.ts). Accepted only
 * with an accurate fix near where the agency's own feed puts that vehicle; anything else ends the
 * rider's session instead. Client call: httpsCallable(functions, 'reportRide')({ agencyId, routeId, tripId, lat, lon, accuracyMeters }).
 */
export const reportRide = onCall<ReportRideRequest>({ ...liveStatusCallableOptions, secrets: liveFeedSecrets }, async (request) => {
  const uid = await enforceCallableSecurity(request, 'reportRide', RATE_LIMITS.reportRide);
  // Anyone can mint a guest session, so guests can't place vehicles for other riders.
  if (request.auth?.token.firebase?.sign_in_provider === 'anonymous') throw new HttpsError('permission-denied', 'Create an account to share rides.');
  const data = request.data ?? ({} as ReportRideRequest);
  const agencyId = requiredAgencyId(data.agencyId);
  await prepareAgencyStaticData(agencyId);
  const routeId = requiredRouteId(agencyId, data.routeId);
  const tripId = requiredString(data.tripId, 'tripId');
  const rider = requiredCoordinates(data.lat, data.lon);
  const accurate = typeof data.accuracyMeters === 'number' && data.accuracyMeters >= 0 && data.accuracyMeters <= MAX_RIDER_ACCURACY_METERS;
  const now = Date.now();
  const vehicle = (await getRouteStatus(agencyId, routeId)).vehicles.find((candidate) => candidate.tripId === tripId);
  if (!accurate || !vehicle || !riderGapAllowed(vehicle, rider, now)) {
    await deleteRideSession(uid);
    return { accepted: false };
  }
  await saveRideSession(uid, agencyId, routeId, tripId, rider, now);
  return { accepted: true };
});

type ReportRideConditionRequest = ReportRideRequest & { kind: RideReportKind };

/**
 * A rider says how their ride is going (rideReports.ts). Like reportRide it needs an accurate fix
 * near that vehicle, so only someone on it can report; the fix is checked, not stored.
 */
export const reportRideCondition = onCall<ReportRideConditionRequest>({ ...liveStatusCallableOptions, secrets: liveFeedSecrets }, async (request) => {
  const uid = await enforceCallableSecurity(request, 'reportRideCondition', RATE_LIMITS.reportRideCondition);
  if (request.auth?.token.firebase?.sign_in_provider === 'anonymous') throw new HttpsError('permission-denied', 'Create an account to report on rides.');
  const data = request.data ?? ({} as ReportRideConditionRequest);
  if (!isRideReportKind(data.kind)) throw new HttpsError('invalid-argument', 'kind is not a known report');
  const agencyId = requiredAgencyId(data.agencyId);
  await prepareAgencyStaticData(agencyId);
  const routeId = requiredRouteId(agencyId, data.routeId);
  const tripId = requiredString(data.tripId, 'tripId');
  const rider = requiredCoordinates(data.lat, data.lon);
  const accurate = typeof data.accuracyMeters === 'number' && data.accuracyMeters >= 0 && data.accuracyMeters <= MAX_RIDER_ACCURACY_METERS;
  const now = Date.now();
  const vehicle = (await getRouteStatus(agencyId, routeId)).vehicles.find((candidate) => candidate.tripId === tripId);
  if (!accurate || !vehicle || !riderGapAllowed(vehicle, rider, now)) return { accepted: false };
  await saveRideReport(uid, agencyId, routeId, tripId, data.kind, now);
  return { accepted: true };
});

/** The rider got off, turned sharing off, or left the page: their position is deleted now. */
export const stopRide = onCall({ ...protectedCallableOptions, minInstances: 0 }, async (request) => {
  const uid = await enforceCallableSecurity(request, 'stopRide', RATE_LIMITS.stopRide);
  await deleteRideSession(uid);
  return { ok: true };
});

const MAX_HOLIDAY_DATES = 3;
type ServiceOutlookRequest = { agencyId?: AgencyId; routeId?: string; holidayDates?: string[] };

/** A route's timetable on the holidays the device asks about; any trouble just leaves them out. */
async function routeHolidayService({ agencyId, routeId, holidayDates }: ServiceOutlookRequest): Promise<Record<string, HolidayService>> {
  if (typeof agencyId !== 'string' || typeof routeId !== 'string' || !Array.isArray(holidayDates)) return {};
  if (!Object.hasOwn(AGENCY_CONFIGS, agencyId)) throw new HttpsError('invalid-argument', 'agencyId is not supported');
  const dates = holidayDates.slice(0, MAX_HOLIDAY_DATES).filter((date) => typeof date === 'string' && /^\d{8}$/.test(date));
  try {
    await prepareAgencyStaticData(agencyId);
    if (!isAgencyAvailable(agencyId) || !loadAgencyStaticData(agencyId).routesById.has(routeId)) return {};
    return Object.fromEntries(dates.map((date) => [date, holidayService(agencyId, routeId, date)]));
  } catch (error) {
    logger.warn('Could not read a holiday timetable', { agencyId, reason: error instanceof Error ? error.message : String(error) });
    return {};
  }
}

/** Winter weather riders should plan around, and how a route's timetable changes on coming holidays (serviceOutlook.ts); the holiday dates are worked out on the device. */
export const getServiceOutlook = onCall<ServiceOutlookRequest>({ ...protectedCallableOptions, minInstances: 0 }, async (request) => {
  await enforceCallableSecurity(request, 'getServiceOutlook', RATE_LIMITS.getServiceOutlook);
  const [winterAlerts, holidays] = await Promise.all([getWinterAlerts(), routeHolidayService(request.data ?? {})]);
  return { winterAlerts, holidayService: holidays };
});

/** The most routes one batch may ask for (a screenful of cards with room to spare). */
const MAX_BATCH_ROUTES = 12;
type RoutesLiveStatusRequest = { routes: Omit<RouteLiveStatusRequest, 'lat' | 'lon'>[]; lat?: number; lon?: number };

/**
 * Live status for several routes in one request — every card on screen at once. Live status runs
 * on one instance, one request at a time (see liveStatusCallableOptions), so one batch instead of
 * a request per card means the screen waits in that queue once, not once per card. Each route
 * succeeds or fails on its own: `results[i]` is `{ ok: true, data }` (getRouteLiveStatus's
 * response) or `{ ok: false, code }`.
 * Client call: httpsCallable(functions, 'getRoutesLiveStatus')({ routes: [{ agencyId, routeId, direction1StopId, direction0StopId }, ...], lat, lon }).
 */
// minInstances 0 stated outright, so a deploy clears the earlier always-on setting (it billed while idle).
export const getRoutesLiveStatus = onCall<RoutesLiveStatusRequest>({ ...liveStatusCallableOptions, minInstances: 0, secrets: liveFeedSecrets }, async (request) => {
  const uid = await enforceCallableSecurity(request, 'getRoutesLiveStatus', RATE_LIMITS.getRoutesLiveStatus);
  const data = request.data ?? ({} as RoutesLiveStatusRequest);
  if (!Array.isArray(data.routes) || data.routes.length === 0 || data.routes.length > MAX_BATCH_ROUTES) {
    throw new HttpsError('invalid-argument', `routes must list 1 to ${MAX_BATCH_ROUTES} routes`);
  }
  const location = data.lat !== undefined || data.lon !== undefined ? requiredCoordinates(data.lat, data.lon) : null;

  // Each agency's static snapshot is prepared once, one after another (preparing can switch the
  // active snapshot, which must not happen while another route is reading it); then every route
  // is answered in parallel.
  const agencies = new Set<AgencyId>();
  for (const route of data.routes) {
    if (typeof route?.agencyId === 'string' && Object.hasOwn(AGENCY_CONFIGS, route.agencyId)) agencies.add(route.agencyId as AgencyId);
  }
  for (const agencyId of agencies) await prepareAgencyStaticData(agencyId);

  const results = await Promise.all(data.routes.map(async (route) => {
    try {
      return { ok: true as const, data: await routeLiveStatus({ ...route, ...(location ? { lat: location.lat, lon: location.lon } : {}) }, uid) };
    } catch (error) {
      if (error instanceof HttpsError) return { ok: false as const, code: error.code };
      logger.error('Batched route live status failed', { agencyId: route?.agencyId, routeId: route?.routeId, reason: error instanceof Error ? error.message : String(error) });
      return { ok: false as const, code: 'internal' };
    }
  }));
  return { results };
});

type StopDeparturesRequest = { agencyId: AgencyId; routeId: string; direction1StopId: string; direction0StopId: string; directionId: 0 | 1 };

/** Enough for any route's remaining day at one stop (the busiest subway stops run well under this). */
const FULL_DEPARTURES_LIMIT = 200;

/**
 * Every remaining departure today from one stop in one direction (plus the next service day's
 * first departures when fewer than six remain), merged live and scheduled exactly like
 * getRouteLiveStatus's tiles — for route detail's "More departures" page.
 * Client call: httpsCallable(functions, 'getStopDepartures')({ agencyId, routeId, direction1StopId, direction0StopId, directionId }).
 */
// Reads the same live feeds as getRouteLiveStatus, so it shares that instance's feed cache and quota.
export const getStopDepartures = onCall<StopDeparturesRequest>({ ...liveStatusCallableOptions, secrets: liveFeedSecrets }, async (request) => {
  await enforceCallableSecurity(request, 'getStopDepartures', RATE_LIMITS.getStopDepartures);
  const data = request.data ?? ({} as StopDeparturesRequest);
  const agencyId = requiredAgencyId(data.agencyId);
  await prepareAgencyStaticData(agencyId);
  const routeId = requiredRouteId(agencyId, data.routeId);
  const direction1StopId = requiredString(data.direction1StopId, 'direction1StopId');
  const direction0StopId = requiredString(data.direction0StopId, 'direction0StopId');
  const { directionId } = data;
  if (directionId !== 0 && directionId !== 1) throw new HttpsError('invalid-argument', 'directionId must be 0 or 1');

  const status = await getRouteStatus(agencyId, routeId);
  const predictions = await getStopPredictions(agencyId, routeId, direction1StopId, direction0StopId, status.trips, FULL_DEPARTURES_LIMIT);
  return { departures: directionId === 1 ? predictions.towardDirection1 : predictions.towardDirection0 };
});

/** Sent once by the app when it opens; see warmTransitInstance. */
type WarmupRequest = { warmup?: boolean };

/** The functions a rider waits on, which keepServersWarm keeps a server of (each answers isKeepWarmCall). */
const KEPT_WARM = ['findNearbyTransit', 'getRouteGeometry', 'getWalkingPath', 'searchTransitStops', 'describeTransitRoute', 'planTrip'] as const;

/** Keeps a server of each ready, so a rider doesn't wait while one starts (keepWarm.ts). Not overnight. */
export const keepServersWarm = onSchedule(
  {
    maxInstances: 1,
    memory: '256MiB',
    retryCount: 0,
    schedule: '*/5 5-23,0 * * *',
    serviceAccount: CALLABLE_RUNTIME_SERVICE_ACCOUNT,
    timeZone: 'America/New_York',
    timeoutSeconds: 180,
  },
  async () => {
    await pingFunctions(KEPT_WARM, `https://us-central1-${process.env.GCLOUD_PROJECT}.cloudfunctions.net`);
  },
);
const calledToKeepWarm = (request: { data: unknown }) => isKeepWarmCall(request.data, CALLABLE_RUNTIME_SERVICE_ACCOUNT);

/**
 * How many agencies' timetables a cold instance downloads at once. One at a time took ~15 s for
 * all twelve; every agency at once could buffer too many ZIPs for a 1 GiB instance.
 */
const AGENCY_PREPARE_CONCURRENCY = 3;

/**
 * Readies these agencies' timetables (every agency's by default), a few downloads at a time.
 * `tolerant`: one agency's failure doesn't fail the rest.
 */
async function prepareAllAgencyStaticData({ tolerant = false, agencyIds = Object.keys(AGENCY_CONFIGS) as AgencyId[] }: { tolerant?: boolean; agencyIds?: readonly AgencyId[] } = {}): Promise<void> {
  const queue = [...agencyIds];
  const worker = async () => {
    for (let agencyId = queue.shift(); agencyId; agencyId = queue.shift()) {
      const preparing = prepareAgencyStaticData(agencyId);
      await (tolerant ? preparing.catch(() => undefined) : preparing);
    }
  };
  await Promise.all(Array.from({ length: AGENCY_PREPARE_CONCURRENCY }, worker));
}

/** Agencies loaded wherever the rider is (no `stopBounds`): the ones a warm-up readies. */
const UNBOUNDED_AGENCY_IDS = (Object.keys(AGENCY_CONFIGS) as AgencyId[]).filter((agencyId) => !AGENCY_CONFIGS[agencyId].stopBounds);

/**
 * Answers a `{ warmup: true }` call: brings this (possibly cold) instance's static data up — the
 * current snapshot and small files of every agency loaded wherever the rider is, plus the stop
 * indexes nearby search starts from — so the rider's first real request finds it ready. The
 * warm-up doesn't know where the rider is, so agencies with `stopBounds` (the city's buses and
 * ferries) wait for a request near them. Returns no transit data. The app waits for this before
 * its first real call, since with concurrency 1 a request arriving mid-warm-up would otherwise
 * start a second cold instance.
 */
async function warmTransitInstance({ stopIndexes }: { stopIndexes: boolean }): Promise<{ warmed: true }> {
  await prepareAllAgencyStaticData({ agencyIds: UNBOUNDED_AGENCY_IDS });
  for (const agencyId of UNBOUNDED_AGENCY_IDS) {
    if (!isAgencyAvailable(agencyId)) continue;
    loadAgencyStaticData(agencyId);
    if (stopIndexes) await loadGlobalStopRouteIndex(agencyId);
  }
  return { warmed: true };
}

type FindNearbyTransitRequest = { lat: number; lon: number } & WarmupRequest;

/**
 * Every real route, on every configured agency, near a point — not limited to the handful of
 * routes this app has hand-built UI for. Each result already carries its own nearest stop and
 * both directions' real headsigns/stop_ids, ready to pass straight into getRouteLiveStatus for
 * live predictions, or getRouteGeometry for a real map.
 * Client call: httpsCallable(functions, 'findNearbyTransit')({ lat, lon }), or ({ warmup: true }).
 */
// minInstances 0 stated outright, so a deploy clears the earlier always-on setting (it billed while idle).
export const findNearbyTransit = onCall<FindNearbyTransitRequest>({ ...protectedCallableOptions, minInstances: 0 }, async (request) => {
  if (await calledToKeepWarm(request)) return keepWarm(warmNearbySearch);
  await enforceCallableSecurity(request, 'findNearbyTransit', RATE_LIMITS.findNearbyTransit);
  if (request.data?.warmup === true) return warmNearbySearch();
  const { lat, lon } = requiredCoordinates(request.data?.lat, request.data?.lon);
  // Each agency is read only once the search could reach it (on Long Island, never the city's
  // buses), from the nightly nearby index where it's current, else from its timetable.
  const routes = await findNearbyTransitDiscovery(lat, lon, undefined, await nearbySearchSource());
  return { routes };
});

/** Where nearby searches read agencies from: the nearby index, falling back to the timetables. */
function nearbySearchSource() {
  return nearbyIndexSource(liveNearbySource((agencyId) => prepareAgencyStaticData(agencyId)));
}

/**
 * The nearby search's warm-up: reads the agencies a search anywhere starts from (those without
 * `stopBounds`), from the nearby index where it's current, so the first real search finds them ready.
 */
async function warmNearbySearch(): Promise<{ warmed: true }> {
  const source = await nearbySearchSource();
  await Promise.all(UNBOUNDED_AGENCY_IDS.map((agencyId) => source.load(agencyId)));
  return { warmed: true };
}

type NearestRouteStopRequest = { agencyId: AgencyId; routeId: string; lat: number; lon: number };

/**
 * The nearest stop *on this specific route* to a point — not just the nearest station
 * system-wide. Lets a route card follow the rider's real location instead of anchoring to one
 * fixed station, for any route with a `liveSource`, not just the handful this app hand-picked
 * stations for originally.
 * Client call: httpsCallable(functions, 'getNearestRouteStop')({ agencyId, routeId, lat, lon }).
 */
export const getNearestRouteStop = onCall<NearestRouteStopRequest>(protectedCallableOptions, async (request) => {
  await enforceCallableSecurity(request, 'getNearestRouteStop', RATE_LIMITS.getNearestRouteStop);
  const data = request.data ?? ({} as NearestRouteStopRequest);
  const agencyId = requiredAgencyId(data.agencyId);
  await prepareAgencyStaticData(agencyId);
  const routeId = requiredRouteId(agencyId, data.routeId);
  const { lat, lon } = requiredCoordinates(data.lat, data.lon);

  const stop = await getNearestStopForRoute(agencyId, routeId, lat, lon);
  if (!stop) throw new HttpsError('not-found', `No stops found for ${agencyId} route "${routeId}"`);
  return stop;
});

type WalkingPathRequest = { agencyId: AgencyId; stopId: string; lat: number; lon: number; stopLat?: number; stopLon?: number } & WarmupRequest;

/**
 * The walk from the rider to a stop along the streets (walkingGraph.ts), for route detail's
 * dotted line to the stop it shows. `walk` is null where there's no walk to draw: no walking data
 * on this instance, the stop is out of walking range, or it can't be reached on foot. With the
 * stop's position (`stopLat`, `stopLon`, which nearby search and live status report), no
 * timetable is read; without it (older apps), the stop is looked up in its agency's timetable.
 * Client call: httpsCallable(functions, 'getWalkingPath')({ agencyId, stopId, lat, lon, stopLat?, stopLon? }), or ({ warmup: true }).
 */
export const getWalkingPath = onCall<WalkingPathRequest>(protectedCallableOptions, async (request) => {
  if (await calledToKeepWarm(request)) return { warmed: true };
  await enforceCallableSecurity(request, 'getWalkingPath', RATE_LIMITS.getWalkingPath);
  // Starting the instance is the whole cold start once no timetable is read.
  if (request.data?.warmup === true) return { warmed: true };
  const data = request.data ?? ({} as WalkingPathRequest);
  const agencyId = requiredAgencyId(data.agencyId);
  const stopId = requiredString(data.stopId, 'stopId');
  const { lat, lon } = requiredCoordinates(data.lat, data.lon);
  if (data.stopLat !== undefined || data.stopLon !== undefined) {
    const stop = requiredCoordinates(data.stopLat, data.stopLon);
    return { walk: getWalkingPathBetween(lat, lon, stop.lat, stop.lon) };
  }
  await prepareAgencyStaticData(agencyId);
  return { walk: getWalkingPathToStop(agencyId, stopId, lat, lon) };
});

type RouteGeometryRequest = { agencyId: AgencyId; routeId: string; directionId: 0 | 1 } & WarmupRequest;

/**
 * A representative real station sequence for any route's direction on any configured agency,
 * derived generically from its longest scheduled trip — not limited to routes with hand-built
 * geometry. See gtfsDiscovery.ts for the "longest trip" caveat on branches that split partway
 * (e.g. LIRR's Port Jefferson Branch at Huntington).
 * Client call: httpsCallable(functions, 'getRouteGeometry')({ agencyId, routeId, directionId }), or ({ warmup: true }).
 */
export const getRouteGeometry = onCall<RouteGeometryRequest>(protectedCallableOptions, async (request) => {
  if (await calledToKeepWarm(request)) return keepWarm(warmNearbySearch);
  await enforceCallableSecurity(request, 'getRouteGeometry', RATE_LIMITS.getRouteGeometry);
  if (request.data?.warmup === true) return warmNearbySearch();
  const data = request.data ?? ({} as RouteGeometryRequest);
  const agencyId = requiredAgencyId(data.agencyId);
  const { directionId } = data;
  if (directionId !== 0 && directionId !== 1) throw new HttpsError('invalid-argument', 'directionId must be 0 or 1');
  // The daily refresh's file for this route: a cold instance doesn't wait on the agency's timetable.
  const saved = await readRouteShape(agencyId, requiredString(data.routeId, 'routeId', 100), directionId);
  if (saved) return { ...saved.geometry, stops: withStopEntrances(agencyId, saved.geometry.stops, saved.stations), ...branchesWithEntrances(agencyId, saved.geometry, saved.stations), transfers: saved.transfers };
  await prepareAgencyStaticData(agencyId);
  const routeId = requiredRouteId(agencyId, data.routeId);

  const geometry = await getRouteGeometryDiscovery(agencyId, routeId, directionId);
  if (!geometry) throw new HttpsError('not-found', `No scheduled trips found for ${agencyId} route "${routeId}" direction ${directionId}`);
  // Each station's ways in and out, for the stop list (stationEntrances.ts).
  return { ...geometry, stops: withStopEntrances(agencyId, geometry.stops), ...branchesWithEntrances(agencyId, geometry) };
});

function branchesWithEntrances(agencyId: AgencyId, { branches }: RouteGeometry, stations?: StationSource) {
  return branches ? { branches: branches.map((branch) => ({ ...branch, stops: withStopEntrances(agencyId, branch.stops, stations) })) } : {};
}

/**
 * Every line of one agency, simplified, for the home map's line layers ("all subway lines").
 * Client call: httpsCallable(functions, 'getAgencyLines')({ agencyId }).
 */
export const getAgencyLines = onCall<{ agencyId: AgencyId }>(protectedCallableOptions, async (request) => {
  await enforceCallableSecurity(request, 'getAgencyLines', RATE_LIMITS.getAgencyLines);
  const agencyId = requiredAgencyId(request.data?.agencyId);
  const saved = await readMapLines(agencyId, MAP_LINES_FORMAT);
  if (saved) return { lines: saved as Awaited<ReturnType<typeof getAgencyLinesDiscovery>> };
  // On-demand agencies (S76/S74's MTA Bus files) are fetched here; one with no data has no lines.
  await prepareAgencyStaticData(agencyId).catch(() => undefined);
  if (!isAgencyAvailable(agencyId)) return { lines: [] };
  return { lines: await getAgencyLinesDiscovery(agencyId) };
});

/**
 * Where the agency's trains run off their usual lines right now (gtfsStatus.ts), for maps drawing
 * all its lines. Client call: httpsCallable(functions, 'getLineDetours')({ agencyId }).
 */
export const getLineDetours = onCall<{ agencyId: AgencyId }>({ ...liveStatusCallableOptions, minInstances: 0, secrets: liveFeedSecrets }, async (request) => {
  await enforceCallableSecurity(request, 'getLineDetours', RATE_LIMITS.getLineDetours);
  const agencyId = requiredAgencyId(request.data?.agencyId);
  // The subway's are worked out here from its feeds; other agencies' were saved by the tracker.
  if (agencyConfig(agencyId).positionsFromStops) await prepareAgencyStaticData(agencyId);
  return { detours: await getAgencyDetours(agencyId) };
});

/**
 * The agency's stops a wheelchair user can board at, for route view's wheelchair marks.
 * Client call: httpsCallable(functions, 'getAccessibleStops')({ agencyId }).
 */
export const getAccessibleStops = onCall<{ agencyId: AgencyId }>(protectedCallableOptions, async (request) => {
  await enforceCallableSecurity(request, 'getAccessibleStops', RATE_LIMITS.getAccessibleStops);
  const agencyId = requiredAgencyId(request.data?.agencyId);
  await prepareAgencyStaticData(agencyId).catch(() => undefined);
  if (agencyId !== 'subway' && !isAgencyAvailable(agencyId)) return { everyStop: false, stopIds: [] };
  return findAccessibleStops(agencyId);
});

/**
 * Lines a rider can change to at each stop of a route's direction, keyed by stop id. Separate from
 * getRouteGeometry because it reads every agency's data: the stop list shows first, badges after.
 * Client call: httpsCallable(functions, 'getRouteTransfers')({ agencyId, routeId, directionId }).
 */
export const getRouteTransfers = onCall<RouteGeometryRequest>(protectedCallableOptions, async (request): Promise<{ transfers: Record<string, StopTransfer[]> }> => {
  await enforceCallableSecurity(request, 'getRouteTransfers', RATE_LIMITS.getRouteGeometry);
  const data = request.data ?? ({} as RouteGeometryRequest);
  const agencyId = requiredAgencyId(data.agencyId);
  const { directionId } = data;
  if (directionId !== 0 && directionId !== 1) throw new HttpsError('invalid-argument', 'directionId must be 0 or 1');
  // Saved with the route's line, when it is: no timetable is loaded.
  const saved = await readRouteShape(agencyId, requiredString(data.routeId, 'routeId', 100), directionId);
  if (saved) return { transfers: saved.transfers };
  await prepareAgencyStaticData(agencyId);
  const routeId = requiredRouteId(agencyId, data.routeId);
  // Only the agencies with a stop near this route: a Long Island route doesn't download the city's buses.
  const geometry = await getRouteGeometryDiscovery(agencyId, routeId, directionId);
  await prepareAllAgencyStaticData({ agencyIds: agenciesNearStops(geometry?.stops ?? []) });
  return { transfers: await getRouteTransfersDiscovery(agencyId, routeId, directionId) };
});

type SearchTransitRoutesRequest = { query?: unknown; lat?: unknown; lon?: unknown } & WarmupRequest;

/**
 * Lines whose name matches a search ("1", "B46", "Port Jefferson"), each with its stops nearest
 * the given point, so search can open them in route view.
 * Client call: httpsCallable(functions, 'searchTransitRoutes')({ query, lat, lon }).
 */
export const searchTransitRoutes = onCall<SearchTransitRoutesRequest>(protectedCallableOptions, async (request) => {
  await enforceCallableSecurity(request, 'searchTransitRoutes', RATE_LIMITS.searchTransitRoutes);
  // Opening search warms an instance, so the first line typed doesn't wait on every agency loading.
  if (request.data?.warmup === true) return warmTransitInstance({ stopIndexes: false });
  const query = requiredString(request.data?.query, 'query', 40);
  const { lat, lon } = requiredCoordinates(request.data?.lat, request.data?.lon);
  await prepareAllAgencyStaticData();
  return { routes: await searchRoutes(query, lat, lon) };
});

/**
 * Every line's name, agency and color, for searching lines on the device as the rider types.
 * Client call: httpsCallable(functions, 'listTransitLines')({}).
 */
export const listTransitLines = onCall(protectedCallableOptions, async (request) => {
  await enforceCallableSecurity(request, 'listTransitLines', RATE_LIMITS.listTransitLines);
  // The list the daily refresh saved: a cold instance doesn't wait on every agency's timetables.
  const saved = await readLineIndex(LINE_INDEX_FORMAT);
  if (saved) return { lines: saved };
  await prepareAllAgencyStaticData({ tolerant: true });
  return { lines: listLines() };
});

type DescribeTransitRouteRequest = { agencyId?: unknown; routeId?: unknown; lat?: unknown; lon?: unknown } & WarmupRequest;

/**
 * One line described like a Nearby card, at its stops nearest a point: route view opens a tapped
 * stop, or a transfer badge's line, this way.
 * Client call: httpsCallable(functions, 'describeTransitRoute')({ agencyId, routeId, lat, lon }).
 */
export const describeTransitRoute = onCall<DescribeTransitRouteRequest>(protectedCallableOptions, async (request) => {
  if (await calledToKeepWarm(request)) return keepWarm(warmNearbySearch);
  await enforceCallableSecurity(request, 'describeTransitRoute', RATE_LIMITS.describeTransitRoute);
  // Search warms one as it opens, so a tapped line opens without a cold start.
  if (request.data?.warmup === true) return warmNearbySearch();
  const agencyId = requiredAgencyId(request.data?.agencyId);
  const { lat, lon } = requiredCoordinates(request.data?.lat, request.data?.lon);
  // From the nearby index where it's current: the same answer, without loading the timetable.
  const indexed = await (await nearbySearchSource()).load(agencyId).then((data) => data?.route(requiredString(request.data?.routeId, 'routeId', 100)), () => null);
  const fromIndex = indexed ? describeRouteAt(agencyId, indexed, lat, lon) : null;
  if (fromIndex) return { route: fromIndex };
  await prepareAgencyStaticData(agencyId);
  const routeId = requiredRouteId(agencyId, request.data?.routeId);
  const route = await describeRoute(agencyId, routeId, lat, lon);
  if (!route) throw new HttpsError('not-found', `No usable stops for ${agencyId} route "${routeId}"`);
  return { route };
});

const TRIP_MODES: readonly TravelModeOption[] = ['subway', 'bus', 'rail'];
const TRIP_PREFERENCES: readonly TripPreference[] = ['best', 'fastest', 'transfers', 'cheapest'];
// From a week back to 100 days ahead; the published timetables reach a month or more out.
const TRIP_TIME_PAST_MS = 7 * 24 * 60 * 60 * 1000;
const TRIP_TIME_FUTURE_MS = 100 * 24 * 60 * 60 * 1000;
const PLACE_LOOKUP_TIMEOUT_MS = 8_000;

function outOfArea(): HttpsError {
  return new HttpsError('invalid-argument', 'This trip is outside the area Pathly covers.', { reason: 'out-of-area' });
}

function badTripRequest(message: string): HttpsError {
  return new HttpsError('invalid-argument', message, { reason: 'bad-request' });
}

function requiredEndpoint(value: unknown, name: string): TripEndpoint {
  if (!value || typeof value !== 'object') throw badTripRequest(`${name} is required`);
  const { placeId, lat, lng, label } = value as Record<string, unknown>;
  if (typeof label !== 'string' || label.length === 0 || label.length > 200) throw badTripRequest(`${name}.label is invalid`);
  const hasPlace = placeId !== undefined;
  if (hasPlace && (typeof placeId !== 'string' || !/^[A-Za-z0-9_-]{1,300}$/.test(placeId))) throw badTripRequest(`${name}.placeId is invalid`);
  const hasCoordinates = lat !== undefined || lng !== undefined;
  if (hasCoordinates) {
    if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) throw badTripRequest(`${name} coordinates are invalid`);
    if (!isInServiceArea(lat, lng)) throw outOfArea();
  }
  if (!hasPlace && !hasCoordinates) throw badTripRequest(`${name} needs a placeId or coordinates`);
  return { label, ...(hasPlace ? { placeId: placeId as string } : {}), ...(hasCoordinates ? { lat: lat as number, lng: lng as number } : {}) };
}

/** Validates a planTrip request; endpoints given as coordinates must be in the service area. */
export function requiredPlanTripRequest(data: unknown, nowMs = Date.now()): PlanTripRequest {
  const request = (data ?? {}) as Record<string, unknown>;
  const origin = requiredEndpoint(request.origin, 'origin');
  const destination = requiredEndpoint(request.destination, 'destination');

  const time = request.time as Record<string, unknown> | undefined;
  let tripTime: PlanTripRequest['time'];
  if (time?.mode === 'now') {
    tripTime = { mode: 'now' };
  } else if ((time?.mode === 'depart' || time?.mode === 'arrive') && typeof time.at === 'string') {
    const at = Date.parse(time.at);
    if (!Number.isFinite(at) || at < nowMs - TRIP_TIME_PAST_MS || at > nowMs + TRIP_TIME_FUTURE_MS) throw badTripRequest('time.at is outside the plannable window');
    tripTime = { mode: time.mode, at: new Date(at).toISOString() };
  } else {
    throw badTripRequest('time is invalid');
  }

  const { preference, modes } = request;
  if (typeof preference !== 'string' || !TRIP_PREFERENCES.includes(preference as TripPreference)) throw badTripRequest('preference is invalid');
  if (!Array.isArray(modes) || modes.some((mode) => !TRIP_MODES.includes(mode as TravelModeOption))) throw badTripRequest('modes are invalid');
  if (request.ferry !== undefined && typeof request.ferry !== 'boolean') throw badTripRequest('ferry is invalid');
  // Ferries alone (the app's Ferry switch the only one on) send no other mode, and say so.
  if (modes.length === 0 && request.ferry !== true) throw badTripRequest('modes are invalid');
  if (request.lessWalking !== undefined && typeof request.lessWalking !== 'boolean') throw badTripRequest('lessWalking is invalid');
  const { maxTransfers, maxWalkMinutes } = request;
  if (maxTransfers !== undefined && (typeof maxTransfers !== 'number' || !Number.isInteger(maxTransfers) || maxTransfers < 0 || maxTransfers > 5)) throw badTripRequest('maxTransfers is invalid');
  if (maxWalkMinutes !== undefined && (typeof maxWalkMinutes !== 'number' || !Number.isInteger(maxWalkMinutes) || maxWalkMinutes < 1 || maxWalkMinutes > 120)) throw badTripRequest('maxWalkMinutes is invalid');
  if (request.expressBus !== undefined && typeof request.expressBus !== 'boolean') throw badTripRequest('expressBus is invalid');
  if (request.stepFree !== undefined && typeof request.stepFree !== 'boolean') throw badTripRequest('stepFree is invalid');
  const walkOnly = request.walkOnlyMaxMinutes;
  if (walkOnly !== undefined && (typeof walkOnly !== 'number' || !Number.isInteger(walkOnly) || walkOnly < 1 || walkOnly > MAX_WALK_ONLY_MINUTES)) throw badTripRequest('walkOnlyMaxMinutes is invalid');
  let recovery: PlanTripRequest['recovery'];
  if (request.recovery !== undefined) {
    if (!request.recovery || typeof request.recovery !== 'object' || Array.isArray(request.recovery) || tripTime.mode === 'arrive') throw badTripRequest('recovery requires a departure request');
    const value = request.recovery as Record<string, unknown>;
    if (!Array.isArray(value.excludedRuns) || value.excludedRuns.length > 12) throw badTripRequest('recovery.excludedRuns is invalid');
    const excludedRuns = value.excludedRuns.length ? parseTripLiveRequest({ version: 1, legs: value.excludedRuns.map((runRef, index) => ({ legKey: String(index), runRef })) }).legs.map((leg) => leg.runRef) : [];
    let preferredRoute: NonNullable<PlanTripRequest['recovery']>['preferredRoute'];
    if (value.preferredRoute !== undefined) {
      if (!value.preferredRoute || typeof value.preferredRoute !== 'object' || Array.isArray(value.preferredRoute)) throw badTripRequest('recovery.preferredRoute is invalid');
      const route = value.preferredRoute as Record<string, unknown>;
      preferredRoute = { agencyId: requiredAgencyId(route.agencyId), routeId: requiredString(route.routeId, 'routeId') };
    }
    const incomingRun = value.incomingRun === undefined ? undefined
      : parseTripLiveRequest({ version: 1, legs: [{ legKey: 'incoming', runRef: value.incomingRun }] }).legs[0]!.runRef;
    recovery = { excludedRuns, ...(preferredRoute ? { preferredRoute } : {}), ...(incomingRun ? { incomingRun } : {}) };
  }
  return {
    origin,
    destination,
    time: tripTime,
    preference: preference as TripPreference,
    modes: [...new Set(modes as TravelModeOption[])],
    ...(request.ferry === false ? { ferry: false } : {}),
    ...(request.lessWalking === true ? { lessWalking: true } : {}),
    ...(maxTransfers !== undefined ? { maxTransfers } : {}),
    ...(maxWalkMinutes !== undefined ? { maxWalkMinutes } : {}),
    ...(request.expressBus === false ? { expressBus: false } : {}),
    ...(request.stepFree === true ? { stepFree: true } : {}),
    ...(walkOnly !== undefined ? { walkOnlyMaxMinutes: walkOnly } : {}),
    ...(recovery ? { recovery } : {}),
  };
}

/**
 * Where an endpoint is: its coordinates, or for a Google place id alone (sent by apps that saved
 * a trip before every endpoint carried coordinates), the place's location from Google Places.
 */
async function endpointLocation(endpoint: TripEndpoint): Promise<LatLng> {
  if (endpoint.lat !== undefined && endpoint.lng !== undefined) return { lat: endpoint.lat, lng: endpoint.lng };
  let location: { latitude?: number; longitude?: number } | undefined;
  try {
    const response = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(endpoint.placeId ?? '')}`, {
      headers: { 'X-Goog-Api-Key': googleMapsApiKey.value(), 'X-Goog-FieldMask': 'location' },
      signal: AbortSignal.timeout(PLACE_LOOKUP_TIMEOUT_MS),
    });
    if (response.ok) location = ((await response.json()) as { location?: { latitude?: number; longitude?: number } }).location;
    else logger.warn('Could not locate a trip endpoint', { event: 'trip_planning_place_unavailable', httpStatus: response.status });
  } catch (error) {
    logger.warn('Could not locate a trip endpoint', { event: 'trip_planning_place_unavailable', reason: error instanceof Error ? error.message : String(error) });
  }
  if (location?.latitude === undefined || location.longitude === undefined) throw new HttpsError('unavailable', 'Trips could not be loaded right now.');
  return { lat: location.latitude, lng: location.longitude };
}

type PlannerWarmupRequest = WarmupRequest & { lat?: unknown; lng?: unknown; rehearse?: unknown };

/** Where a warm-up says the rider is; none when it doesn't, or it's somewhere no trip starts. */
function warmupOrigin({ lat, lng }: PlannerWarmupRequest): LatLng | undefined {
  return typeof lat === 'number' && typeof lng === 'number' && isInServiceArea(lat, lng) ? { lat, lng } : undefined;
}

/** Trips answered at most: the planner's own, plus walking the whole way. */
const MAX_TRIP_RESULTS = 8;

/** Unit-test dependency injection only: plan with this instead of Pathly's planner. */
let transitPlanner = planTransitTrip;
export function setTransitPlannerForTests(planner: typeof planTransitTrip | undefined): void {
  transitPlanner = planner ?? planTransitTrip;
}

/**
 * Real transit itineraries between two places, planned by Pathly itself (tripPlanner.ts) from the
 * agencies' published timetables and OpenStreetMap's pedestrian network (walkingGraph.ts), so a plan
 * costs no outside request.
 * Each leg is then checked against the agencies' live feeds (tripLive.ts). An empty list means no
 * transit trip gets there.
 * Client call: httpsCallable(functions, 'planTrip')({ origin, destination, time, preference, modes, ferry?, lessWalking?, maxTransfers?, maxWalkMinutes?, expressBus?, stepFree?, walkOnlyMaxMinutes? }),
 * or ({ warmup: true, lat?, lng?, rehearse? }): where the rider is, and whether to plan a trip or two for practice.
 */
export const planTrip = onCall<PlanTripRequest & PlannerWarmupRequest, Promise<{ itineraries: Itinerary[]; recoveryCoverage?: RecoveryCoverage } | { warmed: true }>>(
  // The bus feeds' keys for the live check (NYC, Suffolk, and NICE buses, tripLive.ts); the Maps key
  // only locates a place sent without coordinates. Every agency's timetable is held for planning.
  // A new instance first loads every timetable and builds the network, which took over a minute on
  // one CPU: it was killed at the 60 s limit before finishing, so no instance ever stayed warm. Two
  // CPUs (which need at least 4 GiB here) and room to finish that first load let it warm up.
  { ...protectedCallableOptions, cpu: 2, memory: '4GiB', secrets: [googleMapsApiKey, ...liveFeedSecrets], timeoutSeconds: 300 },
  async (request) => {
    if (await calledToKeepWarm(request)) return keepWarm(() => Promise.all([lirrStops(), njtRailStops(), warmTripPlanner({ rehearse: true })]));
    await enforceCallableSecurity(request, 'planTrip', RATE_LIMITS.planTrip);
    // Opening search warms an instance, so it's loading while the rider picks a destination.
    if (request.data?.warmup === true) {
      await Promise.all([lirrStops(), njtRailStops(), warmTripPlanner({ origin: warmupOrigin(request.data), rehearse: request.data.rehearse === true })]);
      return { warmed: true };
    }
    const nowMs = Date.now();
    const trip = requiredPlanTripRequest(request.data, nowMs);
    const [origin, destination] = await Promise.all([endpointLocation(trip.origin), endpointLocation(trip.destination)]);
    if (![origin, destination].every((point) => isInServiceArea(point.lat, point.lng))) throw outOfArea();

    // Fares come from the agencies' published fare rules; the LIRR's depend on each station's zone.
    const [lirr, njtRail] = await Promise.all([lirrStops(), njtRailStops()]);
    const estimateFare = createFareEstimator(lirr, njtRail);
    const planStartedMs = Date.now();
    let itineraries: Itinerary[];
    try {
      itineraries = await transitPlanner({ request: trip, origin, destination, nowMs, estimateFare });
    } catch (error) {
      logger.error('Trip planning failed', { event: 'trip_planning_unavailable', reason: error instanceof Error ? error.message : String(error) });
      throw new HttpsError('unavailable', 'Trips could not be loaded right now.');
    }
    const plannedMs = Date.now();
    const walkOnly = walkOnlyOption(trip, origin, destination, nowMs, itineraries);
    if (walkOnly) itineraries.push(walkOnly);
    // Each leg against the agencies' live feeds: cancelled trips, live times, missed connections.
    const recoveryCoverage = recoveryCoverageFor(itineraries);
    const checked = await addLiveStatus(itineraries, TRIP_LIVE_BUDGET_MS, nowMs, tripLiveLookup, undefined, tripAlertsLookup, tripDetoursLookup);
    const checkedMs = Date.now();
    // A line that's suspended or delayed: plan around it too, and offer what runs normally first.
    const avoidRoutes = disruptedLines(checked);
    if (avoidRoutes.size > 0) {
      const around = await transitPlanner({ request: trip, origin, destination, nowMs, estimateFare, avoidRoutes })
        .then((found) => addLiveStatus(found, TRIP_LIVE_BUDGET_MS, nowMs, tripLiveLookup, undefined, tripAlertsLookup, tripDetoursLookup))
        .catch(() => []);
      checked.push(...around);
      const byArrival = (a: Itinerary, b: Itinerary) => Date.parse(a.arrivalTime) - Date.parse(b.arrivalTime);
      // Cheapest first when that's what was asked for, so the most there's room for keeps them.
      checked.sort(trip.preference === 'cheapest' ? (a, b) => (a.fare?.cents ?? Infinity) - (b.fare?.cents ?? Infinity) || byArrival(a, b) : byArrival);
    }
    logger.info('Planned a trip', { event: 'trip_planned', results: checked.length, readyMs: planStartedMs - nowMs, planMs: plannedMs - planStartedMs, liveMs: checkedMs - plannedMs, aroundMs: Date.now() - checkedMs });
    return { itineraries: orderByDisruption(checked, MAX_TRIP_RESULTS, trip.preference === 'cheapest' || trip.preference === 'best'), ...(recoveryCoverage ? { recoveryCoverage } : {}) };
  },
);

/**
 * Walking the whole way, when the rider asked for it (walkOnlyMaxMinutes) and it's short enough,
 * from Pathly's street graph. The search stops at the farthest the cap allows, so a long trip
 * costs no more than a short one.
 */
function walkOnlyOption(trip: PlanTripRequest, from: LatLng, to: LatLng, nowMs: number, itineraries: Itinerary[]): Itinerary | null {
  if (!trip.walkOnlyMaxMinutes || itineraries.some((itinerary) => itinerary.steps.every((step) => step.kind === 'walk'))) return null;
  const walk = walkingPath(from.lat, from.lng, to.lat, to.lng, walkOnlyLimitMeters(trip.walkOnlyMaxMinutes));
  if (!walk) return null;
  return walkOnlyItinerary({ meters: walk.meters, path: walk.path.map((spot) => ({ lat: spot.lat, lng: spot.lon })) }, trip.time, nowMs, trip.destination.label, trip.walkOnlyMaxMinutes);
}

type GeocodeRequest = { address: string };
type GeocodeResult = { lat: number; lng: number; formattedAddress: string };
type GeocodingApiResponse = {
  status: string;
  results: { formatted_address: string; geometry: { location: { lat: number; lng: number } } }[];
};

/**
 * Proxies the Geocoding API so the Maps Platform key never ships in the app bundle.
 * Client call: httpsCallable(functions, 'geocodeAddress')({ address }).
 */
export const geocodeAddress = onCall<GeocodeRequest, Promise<GeocodeResult>>(
  // No current client calls this billable proxy, so it is safe to require App Check now.
  {
    enforceAppCheck: true,
    maxInstances: 1,
    secrets: [googleMapsApiKey],
    serviceAccount: CALLABLE_RUNTIME_SERVICE_ACCOUNT,
  },
  async (request) => {
    await enforceCallableSecurity(request, 'geocodeAddress', RATE_LIMITS.geocodeAddress);
    const address = requiredString(request.data?.address, 'address', 200);

    const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
    url.searchParams.set('address', address);
    // Pathly is in English; without this Google may answer in another language.
    url.searchParams.set('language', 'en');
    url.searchParams.set('key', googleMapsApiKey.value());

    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    const body = (await response.json()) as GeocodingApiResponse;

    if (body.status !== 'OK' || !body.results[0]) {
      throw new HttpsError('not-found', `No geocoding result for "${address}" (${body.status})`);
    }

    const [result] = body.results;
    return {
      lat: result.geometry.location.lat,
      lng: result.geometry.location.lng,
      formattedAddress: result.formatted_address,
    };
  },
);

type ReverseGeocodeRequest = { lat?: unknown; lon?: unknown };
type ReverseGeocodingApiResponse = { status: string; results: { formatted_address: string; place_id: string }[] };

/**
 * The street address at a point, for "Choose on map": "123 Main St" and "Stony Brook, NY 11790".
 * Client call: httpsCallable(functions, 'reverseGeocode')({ lat, lon }).
 */
export const reverseGeocode = onCall<ReverseGeocodeRequest>(
  { ...protectedCallableOptions, memory: '256MiB', secrets: [googleMapsApiKey], timeoutSeconds: 15 },
  async (request) => {
    await enforceCallableSecurity(request, 'reverseGeocode', RATE_LIMITS.reverseGeocode);
    const { lat, lon } = requiredCoordinates(request.data?.lat, request.data?.lon);
    const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
    url.searchParams.set('latlng', `${lat},${lon}`);
    url.searchParams.set('result_type', 'street_address|premise|route|intersection');
    url.searchParams.set('language', 'en');
    url.searchParams.set('key', googleMapsApiKey.value());
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    const body = (await response.json()) as ReverseGeocodingApiResponse;
    const result = body.status === 'OK' ? body.results[0] : undefined;
    if (!result) return { address: null };
    const [title = result.formatted_address, ...rest] = result.formatted_address.replace(/, USA$/, '').split(', ');
    return { address: { placeId: result.place_id, title, subtitle: rest.join(', ') } };
  },
);

/**
 * Admin-only health of the backend: each agency's published timetable snapshot and its age, the
 * last scheduled refresh, whether its live feed answers, and the caller's own rate-limit allowance.
 * Client call: httpsCallable(functions, 'getBackendStatus')().
 */
export const getBackendStatus = onCall({ ...protectedCallableOptions, secrets: liveFeedSecrets }, async (request) => {
  const uid = await enforceCallableSecurity(request, 'getBackendStatus', RATE_LIMITS.getBackendStatus);
  requireAdmin(request);
  const [agencies, myRateLimits] = await Promise.all([collectBackendStatus(), peekRateLimits(uid, RATE_LIMITS)]);
  return { checkedAt: new Date().toISOString(), agencies, myRateLimits };
});

type SearchTransitStopsRequest = { query?: string; near?: { lat: number; lng: number }; stations?: StationLookup[] } & WarmupRequest;

const MAX_STATION_LOOKUPS = 8;
const STATION_KINDS = new Set(['subway', 'rail', 'bus', 'ferry']);

function requiredStations(value: unknown): StationLookup[] {
  if (!Array.isArray(value) || value.length > MAX_STATION_LOOKUPS) {
    throw new HttpsError('invalid-argument', `stations must be a list of at most ${MAX_STATION_LOOKUPS}`);
  }
  return value.map((station: unknown) => {
    const { name, kind } = (station ?? {}) as Partial<StationLookup>;
    if (typeof kind !== 'string' || !STATION_KINDS.has(kind)) throw new HttpsError('invalid-argument', 'station kind is invalid');
    return { name: requiredString(name, 'station name', 120), kind };
  });
}

/**
 * Pathly's own stops whose names match a search query, each with the lines serving it, for the
 * destination search screen (Google's suggestions don't say which lines stop at a station). With
 * `stations` instead, finds the Pathly stop for each of Google's station suggestions.
 * Client call: httpsCallable(functions, 'searchTransitStops')({ query, near? } | { stations, near? }), or ({ warmup: true }).
 */
export const searchTransitStops = onCall<SearchTransitStopsRequest>(protectedCallableOptions, async (request) => {
  if (await calledToKeepWarm(request)) return keepWarm(() => prepareStopSearch(prepareAllAgencyStaticData));
  await enforceCallableSecurity(request, 'searchTransitStops', RATE_LIMITS.searchTransitStops);
  // Opening search warms an instance, so the first words typed don't wait on a cold start.
  if (request.data?.warmup === true) {
    await prepareStopSearch(prepareAllAgencyStaticData);
    return { warmed: true };
  }
  const stations = request.data?.stations === undefined ? undefined : requiredStations(request.data.stations);
  const query = stations ? undefined : requiredString(request.data?.query, 'query', 80);
  const near = request.data?.near;
  const point = near === undefined ? undefined : (() => {
    const { lat, lon } = requiredCoordinates(near?.lat, near?.lng);
    return { lat, lng: lon };
  })();
  // The index the daily refresh saved: a cold instance doesn't wait on every agency's timetables.
  await prepareStopSearch(prepareAllAgencyStaticData);
  if (stations) return { stations: await lookupStations(stations, point) };
  return { stops: await searchStops(query!, point) };
});

/** The private installation capability also permits cleanup after the Firebase user signed out. */
export const updatePushInstallation = onCall(protectedCallableOptions, async (request) => {
  const data = parsePushInstallationRequest(request.data);
  if (data.token !== null && (!request.auth || request.auth.uid !== data.ownerUid || request.auth.token.firebase?.sign_in_provider === 'anonymous')) {
    throw new HttpsError('unauthenticated', 'Sign in to register alerts.');
  }
  // Cleanup has no account session after sign-out. The unguessable capability is checked by the
  // transaction; its own hash-keyed budget prevents one valid installation flooding cleanup.
  if (!request.auth) {
    // Also bound total unauthenticated tombstone creation: inventing capabilities must not
    // provide an unbounded public Firestore write endpoint.
    await enforceCallableSecurity({ ...request, auth: { uid: 'signed-out-push-cleanup', token: {} } } as typeof request,
      'updatePushInstallation-global-cleanup', { userPerMinute: 300 });
  }
  const rateRequest = request.auth ? request : { ...request, auth: { uid: `push-installation:${data.capability}`, token: {} } } as typeof request;
  await enforceCallableSecurity(rateRequest, 'updatePushInstallation', { userPerMinute: 30 });
  const firestore = getFirestore(getApps()[0] ?? initializeApp());
  return savePushInstallation(firestore, data, request.auth?.uid ?? null);
});
