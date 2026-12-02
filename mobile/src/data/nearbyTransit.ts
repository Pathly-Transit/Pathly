
import type { Coordinates } from '../hooks/useCurrentLocation';
import { callable } from '../lib/firebase';
import { whenWarm } from './backendWarmup';
import { distanceMeters } from './rideGeometry';
import { preferredDirectionIndex, compassOrdered, type LiveSource, type RouteDetail, type TransitDirection } from './transit';

type DiscoveredDirection = { stopId: string; name: string; headsign: string | null; distanceMeters?: number; stopsAhead?: number | null; lat?: number; lon?: number; heading?: number } | null;

export type DiscoveredRoute = {
  agencyId: LiveSource['agencyId'];
  agencyDisplayName: string;
  routeId: string;
  routeName: string;
  shortName: string;
  /** Hex, with a leading "#". */
  color: string;
  distanceMeters: number;
  direction1: DiscoveredDirection;
  direction0: DiscoveredDirection;
};

type FindNearbyTransitResponse = { routes: DiscoveredRoute[] };

const findNearbyTransitCallable = callable<{ lat: number; lon: number }, FindNearbyTransitResponse>('findNearbyTransit',
);

/**
 * Every real nearby route, across every configured agency (Metro-North, LIRR, subway, NICE Bus, Suffolk
 * County Transit — gtfsAgencies.ts), sorted closest first — not a fixed handful of hand-picked
 * lines. Each result already carries both directions' real nearest stop (independently
 * resolved — see getNearestStopForRoute's own comment for why that matters), ready to convert
 * into a `RouteDetail` via `discoveredRouteToRouteDetail`.
 *
 * Throws on failure rather than swallowing it into an empty array — the caller needs to tell
 * "checked, nothing real is nearby" apart from "couldn't check," the same honest-state
 * principle applied everywhere else live data is fetched in this app.
 */
export async function fetchNearbyTransit(location: Coordinates): Promise<readonly DiscoveredRoute[]> {
  const ticket = ++latestNearbyTicket;
  await whenWarm('findNearbyTransit');
  // One search at a time. Each backend instance answers one request at a time, so a second search
  // sent while the first still runs (the map panned again) started another cold instance, and
  // every one of them loaded the area's timetables from scratch: 20 s or more each. Waiting for
  // the running one, then searching only the latest point, reuses its now-warm instance.
  while (nearbyInFlight) {
    await nearbyInFlight;
    if (ticket !== latestNearbyTicket) throw new NearbySearchSupersededError();
  }
  if (ticket !== latestNearbyTicket) throw new NearbySearchSupersededError();
  const request = findNearbyTransitCallable({ lat: location.latitude, lon: location.longitude });
  nearbyInFlight = request.then(() => undefined, () => undefined).finally(() => {
    nearbyInFlight = null;
  });
  const { data } = await request;
  return data.routes;
}

/** A nearby search dropped before it was sent, because a newer one replaced it. */
export class NearbySearchSupersededError extends Error {
  constructor() {
    super('A newer nearby search replaced this one');
    this.name = 'NearbySearchSupersededError';
  }
}

let latestNearbyTicket = 0;
let nearbyInFlight: Promise<void> | null = null;

/** The real (agencyId, routeId) a `liveSource` identifies — the stable key used to tell "is this the same real line" apart from comparing `RouteDetail.id`s, which differ between a route's demo-catalog id (e.g. "ronkonkoma") and its synthesized discovered one (e.g. "lirr:10") even when they're the exact same real route. */
export function liveSourceKey(liveSource: Pick<LiveSource, 'agencyId' | 'routeId'>): string {
  return `${liveSource.agencyId}:${liveSource.routeId}`;
}

/**
 * Drops any discovered route that's the exact same real line as one of `pinnedRoutes` (e.g.
 * discovering LIRR route "10" near Stony Brook when the Port Jefferson Branch card — the same
 * real line, different id — is already pinned) so it isn't shown twice in the Nearby section.
 * Routes elsewhere in the demo catalog but *not* currently pinned are left alone — with the
 * Nearby tab now fully dynamic, that's the only way they'd ever be reachable from it, which is
 * correct: they're real nearby lines like any other, not special-cased just because this app
 * also happens to use them as Recents/Favorites illustrative scenarios.
 *
 * Operates on already-converted `RouteDetail`s (not raw `DiscoveredRoute`s) and is meant to be
 * a pure, render-time computation over whatever was last fetched — pin/unpin should never by
 * itself trigger a network re-fetch (a discovered route dropping out of the *raw* fetched list
 * while its own detail page happens to be open, mid-pin, would otherwise be able to kick the
 * rider back to Home — this keeps the full discovered set around for lookups regardless of
 * pin state, only filtering *what's displayed* in the Nearby section).
 */
export function filterOutPinnedDuplicates(
  discoveredRoutes: readonly RouteDetail[],
  pinnedRoutes: readonly RouteDetail[],
): RouteDetail[] {
  const pinnedKeys = new Set(
    pinnedRoutes
      .map((route) => route.liveSource)
      .filter((liveSource): liveSource is LiveSource => liveSource != null)
      .map(liveSourceKey),
  );
  return discoveredRoutes.filter((route) => !route.liveSource || !pinnedKeys.has(liveSourceKey(route.liveSource)));
}

/**
 * Builds a dynamically-discovered route into the same `RouteDetail` shape every other route
 * uses, so it works with the existing cards/detail page/live-data pipeline unchanged. Unlike
 * the demo catalog, there's no hand-authored illustrative map/stop data to fall back on — this
 * always has a `liveSource`, so RouteDetailView always uses the real backend-derived map and
 * timing instead, and never needs it.
 */
export function discoveredRouteToRouteDetail(discovered: DiscoveredRoute): RouteDetail {
  const { direction1, direction0 } = discovered;
  const fallbackStopId = direction1?.stopId ?? direction0?.stopId ?? '';

  const directionFor = (primary: DiscoveredDirection, other: DiscoveredDirection): TransitDirection => ({
    // The destination alone ("Patchogue"), not "Toward Patchogue".
    direction: primary?.headsign ?? 'Schedule unavailable',
    live: false,
    minutes: 0,
    stopName: primary?.name ?? other?.name ?? 'Unknown stop',
    stopId: primary?.stopId,
    distanceMeters: primary?.distanceMeters,
    stopLat: primary?.lat,
    stopLon: primary?.lon,
    stopsAhead: primary?.stopsAhead ?? undefined,
    ...(primary?.heading != null ? { heading: primary.heading } : {}),
    unavailable: true,
  });
  // Direction 1 comes first unless direction 0 is clearly the one to ride: on the Staten Island
  // Ferry's St. George side, or at the end of a line (see preferredDirectionIndex).
  const byDirectionId: [TransitDirection, TransitDirection] = [directionFor(direction1, direction0), directionFor(direction0, direction1)];
  const direction1Index = preferredDirectionIndex(byDirectionId) === 1 ? 1 : 0;
  const lead = direction1Index === 0 ? direction1 ?? direction0 : direction0;

  // Like the map: uptown or west on the left, downtown or east on the right, whichever came up first.
  return compassOrdered({
    agency: discovered.agencyDisplayName,
    alert: 'No delays reported on this route.',
    color: discovered.color,
    destination: lead?.headsign ?? discovered.routeName,
    direction: lead?.headsign ?? discovered.routeName,
    directions: direction1Index === 0 ? byDirectionId : [byDirectionId[1], byDirectionId[0]],
    id: `${discovered.agencyId}:${discovered.routeId}`,
    liveSource: {
      agencyId: discovered.agencyId,
      routeId: discovered.routeId,
      direction1StopId: direction1?.stopId ?? fallbackStopId,
      direction0StopId: direction0?.stopId ?? fallbackStopId,
      direction1Index,
    },
    predictions: [],
    routeName: discovered.routeName,
    shortName: discovered.shortName,
  });
}

const searchTransitRoutesCallable = callable<{ query: string; lat: number; lon: number }, { routes: DiscoveredRoute[] }>('searchTransitRoutes');
const describeTransitRouteCallable = callable<{ agencyId: string; routeId: string; lat: number; lon: number }, { route: DiscoveredRoute }>('describeTransitRoute');

const lineSearchCache = new Map<string, Promise<readonly DiscoveredRoute[]>>();

/**
 * Lines whose name matches a search ("1", "B46", "Port Jefferson"), best match first, at their
 * stops nearest `near`. Answers are kept for the session (by query and rough location), and a
 * failed call (a cold instance timing out) is tried once more before giving up.
 */
export function searchTransitRoutes(query: string, near: Coordinates): Promise<readonly DiscoveredRoute[]> {
  const key = `${query.toLowerCase()}|${near.latitude.toFixed(2)},${near.longitude.toFixed(2)}`;
  const cached = lineSearchCache.get(key);
  if (cached) return cached;
  const ask = () => searchTransitRoutesCallable({ query, lat: near.latitude, lon: near.longitude }).then(({ data }) => data.routes);
  const promise = ask().catch(() => ask());
  lineSearchCache.set(key, promise);
  promise.catch(() => lineSearchCache.delete(key));
  return promise;
}

const describedLines = new Map<string, Promise<DiscoveredRoute>>();

/** A line at its stops nearest a point. Kept for the session: the stops only change with the timetable. */
function describeAt(agencyId: LiveSource['agencyId'], routeId: string, at: Coordinates): Promise<DiscoveredRoute> {
  const key = `${agencyId}:${routeId}@${at.latitude.toFixed(4)},${at.longitude.toFixed(4)}`;
  const known = describedLines.get(key);
  if (known) return known;
  // Sent to the server search is warming, not to a second cold one.
  const described = whenWarm('describeTransitRoute')
    .then(() => describeTransitRouteCallable({ agencyId, routeId, lat: at.latitude, lon: at.longitude }))
    .then(({ data }) => data.route);
  describedLines.set(key, described);
  described.catch(() => describedLines.delete(key));
  return described;
}

/** A line found in search, described at its stops nearest the rider (to open in route view). */
export async function describeTransitLine(agencyId: LiveSource['agencyId'], routeId: string, near: Coordinates): Promise<DiscoveredRoute> {
  return describeAt(agencyId, routeId, near);
}

/**
 * One line opened at a particular stop (a stop row or transfer badge in route view): its route
 * view stays on the stop nearest `at`, wherever the rider is. Its id carries the point, so the
 * same line at two stations is two route views (and two live entries), each with its own times.
 */
export async function fetchRouteAtStop(agencyId: LiveSource['agencyId'], routeId: string, at: Coordinates): Promise<RouteDetail> {
  return routeDetailAt(await describeAt(agencyId, routeId, at), at);
}

/** `discoveredRouteToRouteDetail`, pinned to the stops nearest `at` rather than the rider. */
export function routeDetailAt(discovered: DiscoveredRoute, at: Coordinates): RouteDetail {
  const route = discoveredRouteToRouteDetail(discovered);
  return {
    ...route,
    id: `${route.id}@${at.latitude.toFixed(5)},${at.longitude.toFixed(5)}`,
    liveSource: { ...route.liveSource!, anchor: at },
  };
}

/** How near a line's stop must be to a tapped map stop to count as stopping there (meters). */
const AT_STOP_METERS = 60;
const routesAtStopCache = new Map<string, Promise<readonly DiscoveredRoute[]>>();
const simplified = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The lines that stop at a station or bus stop tapped on the map: nearby lines whose stop, in
 * either direction, has the stop's name (a terminal's "Ramp D S44 & S94" counts for Ramp D); when
 * none has, the lines whose stop is right there. Searched at the stop itself without replacing
 * Nearby's own search, and kept for the session. Throws when the search fails, so the list can
 * say it couldn't check.
 */
export function fetchRoutesAtStop(at: Coordinates, name: string): Promise<readonly DiscoveredRoute[]> {
  const key = `${name}|${at.latitude.toFixed(5)},${at.longitude.toFixed(5)}`;
  const cached = routesAtStopCache.get(key);
  if (cached) return cached;
  const target = simplified(name);
  const directionsOf = (route: DiscoveredRoute) => [route.direction0, route.direction1].filter((direction): direction is NonNullable<typeof direction> => direction !== null);
  const promise = whenWarm('findNearbyTransit')
    .then(() => findNearbyTransitCallable({ lat: at.latitude, lon: at.longitude }))
    .then(({ data }) => {
      const named = data.routes.filter((route) => directionsOf(route).some((direction) => simplified(direction.name).startsWith(target)));
      if (named.length) return named;
      return data.routes.filter((route) => directionsOf(route).some((direction) => {
        const meters = direction.lat !== undefined && direction.lon !== undefined
          ? distanceMeters({ lat: at.latitude, lon: at.longitude }, { lat: direction.lat, lon: direction.lon })
          : direction.distanceMeters;
        return meters !== undefined && meters <= AT_STOP_METERS;
      }));
    });
  routesAtStopCache.set(key, promise);
  promise.catch(() => routesAtStopCache.delete(key));
  return promise;
}

/** The order Nearby last listed lines in, and where the rider was when it was set. */
export type NearbyOrder = { at: Coordinates; keys: string[] };

/** Within this far of where the order was set, the rider hasn't really moved: a fix wanders about as much between tall buildings. */
const SAME_PLACE_METERS = 150;

/**
 * `routes` (closest first) in the order they were last listed in, while the rider is still where
 * they were then: two stations about as far away would trade places with every wandering fix.
 * A line not listed before goes in after the one it follows by distance.
 */
export function steadyNearby(routes: readonly DiscoveredRoute[], at: Coordinates, previous: NearbyOrder | null): { routes: readonly DiscoveredRoute[]; order: NearbyOrder } {
  const moved = !previous || distanceMeters({ lat: at.latitude, lon: at.longitude }, { lat: previous.at.latitude, lon: previous.at.longitude }) > SAME_PLACE_METERS;
  if (moved) return { routes, order: { at, keys: routes.map(liveSourceKey) } };
  const places = new Map(previous.keys.map((key, index) => [key, index]));
  let after = -1;
  const placed = routes.map((route) => {
    after = places.get(liveSourceKey(route)) ?? after;
    return { route, place: places.get(liveSourceKey(route)) ?? after + 0.5 };
  });
  const steady = placed.sort((a, b) => a.place - b.place).map(({ route }) => route);
  return { routes: steady, order: { at: previous.at, keys: steady.map(liveSourceKey) } };
}
