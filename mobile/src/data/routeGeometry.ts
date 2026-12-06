
import { callable } from '../lib/firebase';
import { whenWarm } from './backendWarmup';
import { readLineCopy, saveLineCopy } from './lineCopies';
import type { StationEntrance } from './stationEntrances';
import type { StationTransfer, TransferMode } from './stationTransfers';
import type { LiveSource } from './transit';

/**
 * `offsetMinutes` is this stop's real scheduled time, relative to `stops[0]` — see gtfsDiscovery.ts's getRouteGeometry.
 * `entrances`: the station's ways in and out, for subway and PATH stations (stationEntrances.ts).
 */
/** `skipped`: live vehicles aren't stopping there now (lineDetour.ts); kept in the line so riders see it's missed. */
export type GeometryStop = { stopId: string; name: string; lat: number; lon: number; offsetMinutes: number; entrances?: readonly StationEntrance[]; skipped?: true };
/** `path` is the agency's published track/street geometry (GTFS shapes); absent when it has none (or from an older backend), in which case the line joins the stops. `transfers` (each stop's other lines) come along when the backend has the route saved. */
export type RouteGeometry = { headsign: string; stops: readonly GeometryStop[]; path?: readonly { lat: number; lon: number }[]; transfers?: StopTransfers; branches?: readonly LineBranch[] };
/** Another way a direction's trips run, calling at stops the usual one doesn't: a branch, or the late-night local. */
export type LineBranch = Pick<RouteGeometry, 'headsign' | 'stops' | 'path'>;

type RouteGeometryResponse = { headsign: string; stops: GeometryStop[]; path?: { lat: number; lon: number }[]; transfers?: StopTransfers; branches?: LineBranch[] };

const getRouteGeometryCallable = callable<{ agencyId: string; routeId: string; directionId: 0 | 1 }, RouteGeometryResponse>('getRouteGeometry',
);

const cache = new Map<string, Promise<RouteGeometry | null>>();

/**
 * The real station sequence for a route's direction — derived generically on the backend from
 * its actual scheduled trips (gtfsDiscovery.ts), not hand-authored per route. Works for any
 * route with a `liveSource`, not a fixed handful. Cached per route+direction for the app
 * session, since it's static enough not to need re-fetching every time a route is opened. A line
 * opened before answers at once from the device, and the server's answer is used from then on.
 */
export function fetchRouteGeometry(source: Pick<LiveSource, 'agencyId' | 'routeId'>, directionId: 0 | 1): Promise<RouteGeometry | null> {
  const cacheKey = `${source.agencyId}:${source.routeId}:${directionId}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const fresh = whenWarm('getRouteGeometry')
    .then(() => getRouteGeometryCallable({ agencyId: source.agencyId, routeId: source.routeId, directionId }))
    .then(({ data }) => data)
    .catch(() => null);
  const promise = readLineCopy(cacheKey).then((copy) => copy ?? fresh);
  cache.set(cacheKey, promise);
  void fresh.then(async (geometry) => {
    // A failed request is asked again next time rather than kept for the session.
    if (!geometry) {
      cache.delete(cacheKey);
      return;
    }
    const copy = await promise;
    // Transfers the server had to work out apart (fetchRouteTransfers) stay with the line.
    const complete = geometry.transfers || !copy?.transfers ? geometry : { ...geometry, transfers: copy.transfers };
    cache.set(cacheKey, Promise.resolve(complete));
    if (complete.transfers) void saveLineCopy(cacheKey, complete);
  });
  return promise;
}

/** Starts loading a line's two directions as it's tapped, so its map doesn't wait for the page. */
export function prefetchRouteGeometry(source: Pick<LiveSource, 'agencyId' | 'routeId'>): void {
  void fetchRouteGeometry(source, 1).then(() => fetchRouteGeometry(source, 0));
}

/** A line to change to at a stop, with the ids to open it in route view. */
export type LineTransfer = StationTransfer & { agencyId: LiveSource['agencyId']; routeId: string };

/** Mirrors firebase/functions/src/gtfsDiscovery.ts's StopTransfer. */
type StopTransfer = { agencyId: LiveSource['agencyId']; agencyDisplayName: string; routeId: string; shortName: string; color: string };
type StopTransfers = Record<string, readonly StopTransfer[]>;

const getRouteTransfersCallable = callable<{ agencyId: string; routeId: string; directionId: 0 | 1 }, { transfers: StopTransfers }>('getRouteTransfers');
const transfersCache = new Map<string, Promise<Readonly<Record<string, readonly LineTransfer[]>>>>();

/** How long to wait before asking again for transfers that failed to load. */
const RETRY_AFTER_MS = [1_000, 4_000];

/** Asks, and again after a failure, so the badges don't wait for the page to be reopened. */
async function askAgain<T>(ask: () => Promise<T>): Promise<T> {
  for (const wait of RETRY_AFTER_MS) {
    try {
      return await ask();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return ask();
}

/** Forgets loaded lines and their transfers (tests that answer with their own). */
export function clearRouteTransfersCache(): void {
  transfersCache.clear();
  cache.clear();
}

function transferMode(agencyId: LiveSource['agencyId']): TransferMode {
  if (agencyId === 'subway' || agencyId === 'path') return 'subway';
  if (agencyId === 'lirr' || agencyId === 'metronorth' || agencyId === 'njtrail') return 'rail';
  if (agencyId === 'nycferry' || agencyId === 'siferry') return 'ferry';
  return 'bus';
}

/**
 * The other lines at each stop of a route's direction, keyed by stop id, from every agency's
 * real data. They usually come with the route's stops; otherwise they're asked for, again if that
 * fails. Empty (never an error) when they can't load, so the stop list simply has no badges.
 * Cached per route and direction for the app session.
 */
export function fetchRouteTransfers(source: LiveSource, directionId: 0 | 1): Promise<Readonly<Record<string, readonly LineTransfer[]>>> {
  const cacheKey = `${source.agencyId}:${source.routeId}:${directionId}`;
  const cached = transfersCache.get(cacheKey);
  if (cached) return cached;
  const promise = fetchRouteGeometry(source, directionId)
    .then(async (geometry) => {
      if (geometry?.transfers) return geometry.transfers;
      const { transfers } = (await askAgain(() => getRouteTransfersCallable({ agencyId: source.agencyId, routeId: source.routeId, directionId }))).data;
      if (geometry && Object.keys(transfers).length > 0) {
        const complete = { ...geometry, transfers };
        cache.set(cacheKey, Promise.resolve(complete));
        void saveLineCopy(cacheKey, complete);
      }
      return transfers;
    })
    .then((found) => Object.fromEntries(Object.entries(found).map(([stopId, transfers]) => [stopId, transfers.map((transfer): LineTransfer => ({
      agency: transfer.agencyDisplayName,
      agencyId: transfer.agencyId,
      color: transfer.color,
      mode: transferMode(transfer.agencyId),
      name: transfer.shortName,
      routeId: transfer.routeId,
      textColor: null,
    }))])))
    .catch(() => ({}));
  transfersCache.set(cacheKey, promise);
  // Nothing found (or a failed request) is asked again next time rather than kept for the session.
  void promise.then((transfers) => {
    if (Object.keys(transfers).length === 0) transfersCache.delete(cacheKey);
  });
  return promise;
}
