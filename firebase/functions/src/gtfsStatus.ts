import { logger } from 'firebase-functions';
import type { transit_realtime } from 'gtfs-realtime-bindings';

import { estimatedPosition, platformDirection } from './estimatedPositions';
import { agencyConfig, type AgencyId } from './gtfsAgencies';
import { getRouteGeometry } from './gtfsDiscovery';
import type { RouteGeometry } from './gtfsGeometry';
import { fetchRealtimeFeed, sourceFreshness, timestampMilliseconds } from './gtfsRealtime';
import { loadAgencyShapes, loadAgencyStaticData } from './gtfsStaticData';
import { getStoredDetours } from './liveDetourTracker';
import { detourWays, liveDetours, trackFinder, type LiveDetour } from './liveDetours';

export type GtfsStopStatus = {
  stopId: string;
  stopName: string;
  lat: number;
  lon: number;
  sequence: number;
  sequenceKnown?: boolean;
  scheduledTime: string | null;
  delaySeconds: number | null;
};

export type GtfsTripStatus = {
  tripId: string;
  directionId: number;
  /** This trip's real LIRR peak/off-peak classification (trips.txt), resolved by trip_id — null for agencies without one, or if this live trip_id has no static match. */
  peakOffpeak: boolean | null;
  stops: GtfsStopStatus[];
  serviceDate?: string;
  startTime?: string;
  observedAt?: number | null;
  expiresAt?: number | null;
  freshness?: 'fresh' | 'stale' | 'unknown';
  scheduleRelationship?: number;
};

export type GtfsVehicleStatus = {
  tripId: string;
  directionId: number;
  lat: number;
  lon: number;
  currentStatus: string | null;
  stopId: string | null;
  /** When this position was measured (epoch seconds), or null if the feed omitted it. */
  timestamp: number | null;
  /** The position is worked out from the stop the feed names, not measured (the subway has no GPS). */
  estimated?: true;
};

export type GtfsRouteStatus = {
  routeId: string;
  routeName: string;
  trips: GtfsTripStatus[];
  vehicles: GtfsVehicleStatus[];
  /** Where live trains run off the usual line today (liveDetours.ts); only for trains placed by their stops. */
  detours?: LiveDetour[];
};

/** Each agency's track lookup, kept so the shapes are searched once per pair of stops. */
const trackFinders = new Map<AgencyId, ReturnType<typeof trackFinder>>();

/**
 * A route's live feeds, or none when its agency doesn't know which feed carries it (a subway
 * route missing from the feed map): the route then shows its timetable, untracked, instead of
 * failing outright.
 */
function liveFeedRequests(agencyId: AgencyId, routeId: string) {
  try {
    return agencyConfig(agencyId).feedRequestsForRoute(routeId);
  } catch (error) {
    logger.warn('No live feed for route; showing its timetable', {
      agencyId,
      event: 'gtfs_route_feed_unknown',
      reason: error instanceof Error ? error.message : String(error),
      routeId,
    });
    return [];
  }
}

/**
 * Live trip updates and vehicle positions for one route on any configured agency (stop
 * names/coordinates resolved via that agency's static GTFS data, delays from its real-time
 * feed) — the same logic regardless of agency; only the feed request(s) and static data
 * directory differ, both read from gtfsAgencies.ts. Most agencies publish one feed that
 * already bundles trip updates and vehicle positions together (LIRR, Metro-North, subway); Swiftly-hosted
 * agencies (NICE Bus, Suffolk County Transit) split those into two feeds instead, fetched in
 * parallel and merged here — downstream code still just sees one flat entity list either way.
 * Some agencies' realtime vehicle entities carry route_id directly on the trip descriptor (NYC
 * Subway); others don't and it's resolved via trips.txt instead (LIRR) — both are tried here
 * rather than assuming either.
 */
export async function getRouteStatus(agencyId: AgencyId, routeId: string): Promise<GtfsRouteStatus> {
  const { routesById, stopsById, tripsById } = loadAgencyStaticData(agencyId);
  const route = routesById.get(routeId);
  if (!route) throw new Error(`Unknown ${agencyId} route_id "${routeId}"`);

  const config = agencyConfig(agencyId);
  // A live feed whose key isn't set (MTA Bus Time before its secret exists) isn't asked at all:
  // the route then shows its timetable, untracked, as when a feed is down.
  const keyMissing = config.liveFeedSecret !== undefined && !process.env[config.liveFeedSecret];
  const feedRequests = keyMissing ? [] : liveFeedRequests(agencyId, routeId);
  const feeds = await Promise.all(feedRequests.map((request) => fetchRealtimeFeed(request.url, request.headers)));
  const entities = feeds.flatMap((feed) => feed.entities.map((entity) => ({ entity, feed })));
  const trips: GtfsTripStatus[] = [];
  const vehicles: GtfsVehicleStatus[] = [];
  // Trains that say only which stop they're at or heading to.
  const stopReports: transit_realtime.VehiclePosition[] = [];

  for (const { entity, feed } of entities) {
    if (entity.isDeleted || feed.differential) continue;
    const tripUpdate = entity.tripUpdate;
    const updateTripMeta = tripUpdate ? tripsById.get(tripUpdate.trip.tripId ?? '') : undefined;
    // NYC Ferry leaves route_id empty on trip updates; its trip_ids match trips.txt, which knows.
    if (tripUpdate && (tripUpdate.trip.routeId || updateTripMeta?.routeId) === routeId) {
      const tripId = tripUpdate.trip.tripId ?? '';
      const tripMeta = updateTripMeta;

      const stops: GtfsStopStatus[] = (tripUpdate.stopTimeUpdate ?? []).map((update) => {
        const stopId = update.stopId ?? '';
        const stop = stopsById.get(stopId);
        const event = update.scheduleRelationship === 1 || update.scheduleRelationship === 2 ? undefined : update.arrival ?? update.departure;
        const time = timestampMilliseconds(event?.time);
        return {
          stopId,
          stopName: stop?.name ?? stopId,
          lat: stop?.lat ?? 0,
          lon: stop?.lon ?? 0,
          sequence: update.stopSequence ?? 0,
          ...(Object.hasOwn(update, 'stopSequence') && Number.isSafeInteger(update.stopSequence) && (update.stopSequence ?? -1) >= 0 ? { sequenceKnown: true } : {}),
          scheduledTime: time !== null && Number.isFinite(new Date(time).getTime()) ? new Date(time).toISOString() : null,
          delaySeconds: event && Object.hasOwn(event, 'delay') ? event.delay ?? null : null,
        };
      });

      const freshness = sourceFreshness(feed.observedAt, timestampMilliseconds(tripUpdate.timestamp));
      trips.push({
        tripId,
        directionId: tripUpdate.trip.directionId ?? tripMeta?.directionId ?? 0,
        peakOffpeak: tripMeta?.peakOffpeak ?? null,
        stops,
        ...(tripUpdate.trip.startDate ? { serviceDate: tripUpdate.trip.startDate } : {}),
        ...(tripUpdate.trip.startTime ? { startTime: tripUpdate.trip.startTime } : {}),
        observedAt: freshness.observedAt,
        expiresAt: freshness.expiresAt,
        freshness: freshness.state,
        ...(Object.hasOwn(tripUpdate.trip, 'scheduleRelationship') ? { scheduleRelationship: tripUpdate.trip.scheduleRelationship ?? 0 } : {}),
      });
      continue;
    }

    const vehicle = entity.vehicle;
    const vehicleTripId = vehicle?.trip?.tripId;
    if (!vehicle || !vehicleTripId) continue;
    if (!vehicle.position) {
      if (config.positionsFromStops && vehicle.stopId && vehicle.trip?.routeId === routeId) stopReports.push(vehicle);
      continue;
    }
    const vehicleTripMeta = tripsById.get(vehicleTripId);
    // `||`, not `??`: protobufjs reports an absent route_id as "" (LIRR omits it on vehicles),
    // which `??` would keep, filtering out every LIRR train.
    const vehicleRouteId = vehicle.trip?.routeId || vehicleTripMeta?.routeId;
    if (vehicleRouteId !== routeId) continue;

    vehicles.push({
      tripId: vehicleTripId,
      // Static trips.txt first: LIRR omits direction on vehicle positions and protobufjs then
      // reports a default 0 (so `??` never falls through), which mislabeled about a third of
      // Port Jefferson trains. The feed's value is only used for trips missing from trips.txt.
      directionId: vehicleTripMeta?.directionId ?? vehicle.trip?.directionId ?? 0,
      lat: vehicle.position.latitude,
      lon: vehicle.position.longitude,
      currentStatus: vehicle.currentStatus ?? null,
      stopId: vehicle.stopId ?? null,
      // protobuf uint64 decodes to a Long object; String() + Number() unwraps it safely.
      timestamp: vehicle.timestamp != null ? Number(String(vehicle.timestamp)) : null,
    });
  }

  if (!config.positionsFromStops) {
    // Vehicles with GPS: their detours are the tracker's, seen from where they drive (liveDetourTracker.ts).
    const tracked = (await getStoredDetours(agencyId)).get(routeId) ?? [];
    return { routeId, routeName: route.name, trips, vehicles, ...(tracked.length > 0 ? { detours: [...tracked] } : {}) };
  }
  const geometryOf = (directionId: 0 | 1): Promise<RouteGeometry | null> => getRouteGeometry(agencyId, routeId, directionId).catch(() => null);
  const geometry = await Promise.all([geometryOf(0), geometryOf(1)]) as [RouteGeometry | null, RouteGeometry | null];
  let track = trackFinders.get(agencyId);
  if (!track) {
    track = trackFinder(() => loadAgencyShapes(agencyId));
    trackFinders.set(agencyId, track);
  }
  const detours = liveDetours(trips, geometry, track);
  if (stopReports.length > 0) vehicles.push(...vehiclesAtStops(agencyId, stopReports, trips, geometry, detours));
  return { routeId, routeName: route.name, trips, vehicles, ...(detours.length > 0 ? { detours } : {}) };
}

/** Trains placed by the stop each reports (estimatedPositions.ts), in the direction of its platform. */
function vehiclesAtStops(agencyId: AgencyId, reports: readonly transit_realtime.VehiclePosition[], trips: readonly GtfsTripStatus[], geometry: readonly [RouteGeometry | null, RouteGeometry | null], detours: readonly LiveDetour[]): GtfsVehicleStatus[] {
  const { stopsById } = loadAgencyStaticData(agencyId);
  // A train on a detour is placed along it: its ways come first, so a stop on both reads as the detour's.
  const onDetour = new Set(detours.flatMap((detour) => detour.stops.slice(detour.from ? 1 : 0, detour.to ? -1 : undefined).map((stop) => stop.stopId)));
  const withDetours = ([0, 1] as const).map((directionId): RouteGeometry | null => {
    const usual = geometry[directionId];
    const ways = detourWays(detours, directionId);
    if (ways.length === 0) return usual;
    const [first, ...rest] = ways;
    return { headsign: first!.headsign, stops: first!.stops, path: first!.path, branches: [...rest, ...(usual ? [usual, ...(usual.branches ?? [])] : [])] };
  });
  const tripsByRun = new Map(trips.map((trip) => [`${trip.tripId}@${trip.serviceDate ?? ''}`, trip]));
  const nowMs = Date.now();
  return reports.flatMap((vehicle): GtfsVehicleStatus[] => {
    const tripId = vehicle.trip!.tripId!;
    const stopId = vehicle.stopId!;
    const stop = stopsById.get(stopId);
    const directionId = platformDirection(stopId);
    if (!stop || directionId === null) return [];
    const trip = tripsByRun.get(`${tripId}@${vehicle.trip!.startDate ?? ''}`);
    const arrival = trip?.stops.find((update) => update.stopId === stopId)?.scheduledTime;
    const detoured = onDetour.has(stopId) || (trip?.stops.some((update) => onDetour.has(update.stopId)) ?? false);
    const ways = detoured ? withDetours[directionId] : geometry[directionId];
    const at = estimatedPosition({ stopId, status: vehicle.currentStatus, stop, arrivesAt: arrival ? Date.parse(arrival) : null }, ways ?? null, nowMs);
    return [{
      tripId,
      directionId,
      lat: at.lat,
      lon: at.lon,
      currentStatus: vehicle.currentStatus ?? null,
      stopId,
      timestamp: vehicle.timestamp != null ? Number(String(vehicle.timestamp)) : null,
      estimated: true,
    }];
  });
}

/** One line's detour as a map draws it: where trains run today, and the usual stretch they skip. */
export type MapDetour = Pick<LiveDetour, 'directionId' | 'path' | 'skippedPath' | 'kind'> & { routeId: string };

/** The agency-wide answer is shared this long: the feeds behind it change every half minute or so. */
const AGENCY_DETOURS_TTL_MS = 60_000;
const agencyDetoursCache = new Map<AgencyId, { expiresAt: number; promise: Promise<MapDetour[]> }>();

/**
 * Every line's live detours on an agency, for maps that draw all its lines: the subway's from the
 * stops its trains make, worked out here; other agencies' from the tracker's saved ones.
 */
export function getAgencyDetours(agencyId: AgencyId): Promise<MapDetour[]> {
  if (!agencyConfig(agencyId).positionsFromStops) {
    return getStoredDetours(agencyId).then((byRoute) => [...byRoute].flatMap(([routeId, detours]) => detours.map(({ directionId, kind, path, skippedPath }) => ({ routeId, directionId, path, skippedPath, ...(kind ? { kind } : {}) }))));
  }
  const cached = agencyDetoursCache.get(agencyId);
  if (cached && cached.expiresAt > Date.now()) return cached.promise;
  const promise = Promise.all([...loadAgencyStaticData(agencyId).routesById.keys()].map(async (routeId) => {
    const status = await getRouteStatus(agencyId, routeId).catch(() => null);
    return (status?.detours ?? []).map(({ directionId, path, skippedPath }) => ({ routeId, directionId, path, skippedPath }));
  })).then((lines) => lines.flat());
  agencyDetoursCache.set(agencyId, { expiresAt: Date.now() + AGENCY_DETOURS_TTL_MS, promise });
  promise.catch(() => agencyDetoursCache.delete(agencyId));
  return promise;
}
