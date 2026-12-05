import { haversineMeters } from './geo';
import { platformDirection, stationId } from './estimatedPositions';
import type { ShapePoint } from './gtfsFeed';
import type { RouteGeometry, RouteGeometryStop } from './gtfsGeometry';

/**
 * Where a line's trains run off their usual track today (weekend work sending the F along the A to
 * Euclid Av), found from the stops its live trips are making. Only for feeds that say which stop a
 * train is at (the subway's): their trains are placed by those stops, so off the drawn line without
 * a detour to put them on.
 */

export type DetourStop = { stopId: string; name: string; lat: number; lon: number };
export type LiveDetour = {
  /** GTFS direction_id, from the trips' platforms. */
  directionId: 0 | 1;
  /** The usual stop the trains leave the line after, or null when they start off it. */
  from: string | null;
  /** The usual stop they rejoin it at, or null when they end off it. */
  to: string | null;
  /** The stops off the line, in travel order, with `from` first and `to` last when there are. */
  stops: DetourStop[];
  /** The track between them: the subway's own shapes where one runs through each pair of stops. */
  path: ShapePoint[];
  /** The usual stops the trains skip, in travel order: those between `from` and `to` on the line. */
  skipped: DetourStop[];
  /** The usual track between them, which no train in this direction runs on now. */
  skippedPath: ShapePoint[];
  /**
   * How it was seen: 'stops', the stops live trains make (the subway's); 'gps', where vehicles
   * drive (gpsDetours.ts), with no stops known off the line; 'skipped', stops trip updates mark
   * skipped, on the usual track. Absent means 'stops'.
   */
  kind?: 'stops' | 'gps' | 'skipped';
};

type LiveTrip = { stops: readonly { stopId: string; stopName: string; lat: number; lon: number; scheduledTime: string | null }[] };

/** A run off the line counts once a train makes two stops on it; one unknown stop may be a feed slip. */
const MIN_OFF_STOPS = 2;
/** A shape passes through a stop when it comes this close. */
const ON_SHAPE_METERS = 120;

const toStop = (stop: LiveTrip['stops'][number]): DetourStop => ({ stopId: stop.stopId, name: stop.stopName, lat: stop.lat, lon: stop.lon });

function usualStations(geometry: RouteGeometry | null): Set<string> {
  const stations = new Set<string>();
  if (!geometry) return stations;
  for (const way of [geometry, ...(geometry.branches ?? [])]) for (const stop of way.stops) stations.add(stationId(stop.stopId));
  return stations;
}

/**
 * The detours live trips show, at most one per direction and pair of ends: the longest run any
 * trip still has ahead (a train halfway along knows only the rest of it). `geometry` is the line
 * as it usually runs, by direction_id. Empty when every trip keeps to the line.
 */
export function liveDetours(trips: readonly LiveTrip[], geometry: readonly [RouteGeometry | null, RouteGeometry | null], track: (from: DetourStop, to: DetourStop) => ShapePoint[] | null): LiveDetour[] {
  const usual = [usualStations(geometry[0]), usualStations(geometry[1])] as const;
  const found = new Map<string, Omit<LiveDetour, 'path' | 'skipped' | 'skippedPath'>>();
  for (const trip of trips) {
    const located = trip.stops.filter((stop) => stop.lat !== 0 || stop.lon !== 0);
    const directionId = located.map((stop) => platformDirection(stop.stopId)).find((id) => id !== null);
    if (directionId === undefined || directionId === null) continue;
    const line = usual[directionId];
    // No usual stop at all: the line itself is unknown, so nothing is "off" it.
    if (line.size === 0 || !located.some((stop) => line.has(stationId(stop.stopId)))) continue;
    for (let start = 0; start < located.length; start += 1) {
      if (line.has(stationId(located[start]!.stopId))) continue;
      let end = start;
      while (end + 1 < located.length && !line.has(stationId(located[end + 1]!.stopId))) end += 1;
      const off = located.slice(start, end + 1);
      const before = located[start - 1];
      const after = located[end + 1];
      start = end;
      if (off.length < MIN_OFF_STOPS) continue;
      // A trip whose list starts off the line may have left it before its first listed stop; it
      // still shows where the detour runs, and the train that's reached the first stop shows `from`.
      const key = `${directionId}:${before ? stationId(before.stopId) : ''}>${after ? stationId(after.stopId) : ''}`;
      const stops = [...(before ? [toStop(before)] : []), ...off.map(toStop), ...(after ? [toStop(after)] : [])];
      const known = found.get(key);
      if (!known || known.stops.length < stops.length) found.set(key, { directionId, from: before?.stopId ?? null, to: after?.stopId ?? null, stops });
    }
  }
  // The same run seen from a train that has passed its start is part of one that hasn't.
  const runs = [...found.values()].sort((a, b) => b.stops.length - a.stops.length);
  const kept: Omit<LiveDetour, 'path' | 'skipped' | 'skippedPath'>[] = [];
  for (const run of runs) {
    const covered = kept.some((other) => other.directionId === run.directionId
      && run.stops.every((stop) => other.stops.some((candidate) => stationId(candidate.stopId) === stationId(stop.stopId)))
      && (run.to === null || other.to !== null));
    if (!covered) kept.push(run);
  }
  return kept.map((run) => ({ ...run, path: detourPath(run.stops, track), ...skippedStretch(geometry[run.directionId], run.from, run.to) }));
}

/**
 * The usual stops and track a detour leaves out: on the way (the line, or the branch) that has its
 * ends, everything after `from` and before `to` (from the line's start, or to its end, without one).
 */
function skippedStretch(geometry: RouteGeometry | null, from: string | null, to: string | null): Pick<LiveDetour, 'skipped' | 'skippedPath'> {
  const none = { skipped: [], skippedPath: [] };
  if (!geometry || (from === null && to === null)) return none;
  for (const way of [geometry, ...(geometry.branches ?? [])]) {
    const indexOf = (stopId: string | null) => (stopId === null ? -1 : way.stops.findIndex((stop) => stationId(stop.stopId) === stationId(stopId)));
    const start = from === null ? -1 : indexOf(from);
    const end = to === null ? way.stops.length : indexOf(to);
    if ((from !== null && start < 0) || (to !== null && end < 0) || end <= start + 1) continue;
    const skipped = way.stops.slice(start + 1, end).map(({ lat, lon, name, stopId }) => ({ lat, lon, name, stopId }));
    const path = way.path ?? [];
    if (path.length < 2) {
      const ends = [...(start >= 0 ? [way.stops[start]!] : []), ...skipped, ...(end < way.stops.length ? [way.stops[end]!] : [])];
      return { skipped, skippedPath: ends.map(({ lat, lon }) => ({ lat, lon })) };
    }
    const first = start >= 0 ? nearest(path, way.stops[start]!, 0).index : 0;
    const last = end < way.stops.length ? nearest(path, way.stops[end]!, first).index : path.length - 1;
    return { skipped, skippedPath: last > first ? path.slice(first, last + 1) : [] };
  }
  return none;
}

function detourPath(stops: readonly DetourStop[], track: (from: DetourStop, to: DetourStop) => ShapePoint[] | null): ShapePoint[] {
  const path: ShapePoint[] = [];
  stops.slice(1).forEach((to, index) => {
    const from = stops[index]!;
    const piece = track(from, to) ?? [{ lat: from.lat, lon: from.lon }, { lat: to.lat, lon: to.lon }];
    path.push(...(path.length > 0 ? piece.slice(1) : piece));
  });
  return path;
}

function nearest(shape: readonly ShapePoint[], point: { lat: number; lon: number }, fromIndex: number): { index: number; meters: number } {
  let best = { index: -1, meters: Infinity };
  for (let index = fromIndex; index < shape.length; index += 1) {
    const meters = haversineMeters(shape[index]!.lat, shape[index]!.lon, point.lat, point.lon);
    if (meters < best.meters) best = { index, meters };
  }
  return best;
}

/**
 * The stretch of track from one stop to the next, from whichever of the agency's shapes runs through
 * both in that order (the A's, for the F sent along it): the shortest such stretch. Null when none does.
 */
export function trackFinder(shapes: () => ReadonlyMap<string, readonly ShapePoint[]>): (from: DetourStop, to: DetourStop) => ShapePoint[] | null {
  const cache = new Map<string, ShapePoint[] | null>();
  return (from, to) => {
    const key = `${stationId(from.stopId)}>${stationId(to.stopId)}`;
    if (cache.has(key)) return cache.get(key)!;
    let best: ShapePoint[] | null = null;
    for (const shape of shapes().values()) {
      const start = nearest(shape, from, 0);
      if (start.meters > ON_SHAPE_METERS) continue;
      const end = nearest(shape, to, start.index);
      if (end.meters > ON_SHAPE_METERS || end.index <= start.index) continue;
      const piece = shape.slice(start.index, end.index + 1);
      if (!best || piece.length < best.length) best = piece;
    }
    const piece = best ? [{ lat: from.lat, lon: from.lon }, ...best, { lat: to.lat, lon: to.lon }] : null;
    cache.set(key, piece);
    return piece;
  };
}

/** The detours as ways a train runs, for placing trains on them (estimatedPositions.ts). */
export function detourWays(detours: readonly LiveDetour[], directionId: 0 | 1): NonNullable<RouteGeometry['branches']> {
  return detours.filter((detour) => detour.directionId === directionId).map((detour) => ({
    headsign: detour.stops.at(-1)!.name,
    // No timetable for the detour: a minute or two a stop, enough to pace a train between them.
    stops: detour.stops.map((stop, index): RouteGeometryStop => ({ ...stop, offsetMinutes: index * 2 })),
    path: detour.path,
  }));
}
