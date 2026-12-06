import type { ShapePoint } from './gtfsFeed';
import type { RouteGeometry, RouteGeometryStop } from './gtfsGeometry';
import type { DetourStop, LiveDetour } from './liveDetours';

/**
 * Detours seen from vehicles' GPS (buses, commuter rail): their trip updates keep listing the usual
 * stops, so only where the vehicles drive shows a detour. Each tracker run (liveDetourTracker.ts)
 * steps the state with the latest readings, then reads the detours off it. Pure, for tests.
 *
 * A vehicle is off route when it's well away from every way its line runs (both directions, every
 * branch). Off-route readings are kept per vehicle until it's back on the line; that's a run. A run
 * counts only when the vehicle was seen on the line before leaving it (not a bus coming from the
 * depot), and a detour needs real evidence: two vehicles around the same stretch, or one that
 * went a good way off and came back. Readings near the ends of the line (layovers) and far from
 * it (a wrong trip on the vehicle) are ignored.
 */

export type DetourMode = 'bus' | 'rail';
type Limits = {
  /** Farther than this from every way is off route: past GPS jitter and lanes on the other side. */
  offMeters: number;
  /** Farther than this is a vehicle not on this line at all (a deadhead, a wrong trip). */
  ignoreBeyondMeters: number;
  /** Within this of either end of a way it's laying over or turning, not detouring. */
  terminalMeters: number;
  /** One vehicle alone is a detour after this many off-route readings over this much ground. */
  singleMinReadings: number;
  singleMinMeters: number;
  /** Runs leaving and rejoining within this of each other are around the same stretch. */
  sameStretchMeters: number;
};
export const DETOUR_LIMITS: Record<DetourMode, Limits> = {
  bus: { offMeters: 150, ignoreBeyondMeters: 3_000, terminalMeters: 400, singleMinReadings: 3, singleMinMeters: 500, sameStretchMeters: 400 },
  rail: { offMeters: 400, ignoreBeyondMeters: 15_000, terminalMeters: 1_200, singleMinReadings: 3, singleMinMeters: 1_500, sameStretchMeters: 1_500 },
};

/** Runs are evidence this long after their last reading. */
export const RUN_HISTORY_MS = 30 * 60_000;
/** A vehicle off route and not heard from this long has gone (out of service, or the feed lost it). */
const OPEN_STALE_MS = 10 * 60_000;
/** A vehicle last seen on the line this long ago no longer counts as having just left it. */
const LEFT_WITHIN_MS = 10 * 60_000;
const MAX_RUN_POINTS = 60;
const MAX_DETOURS_PER_ROUTE = 4;

export type Reading = { lat: number; lon: number; t: number };
export type VehicleReading = Reading & { vehicleId: string; routeId: string };
export type OffRun = { vehicleId: string; routeId: string; points: Reading[]; rejoin: Reading | null; left: boolean };
export type DetourState = {
  /** Vehicles off route now, by vehicle id. */
  open: OffRun[];
  /** Runs that ended: back on the line (`rejoin`) or gone. */
  runs: OffRun[];
  /** When each vehicle was last on its line, away from its ends (epoch ms). */
  lastOn: Record<string, number>;
};
export const EMPTY_DETOUR_STATE: DetourState = { open: [], runs: [], lastOn: {} };

/** One way a line runs in one direction: its stops and its track (GTFS shapes). */
export type Way = { directionId: 0 | 1; stops: readonly RouteGeometryStop[]; path: readonly ShapePoint[] };

/** A line's ways from its geometry by direction; only ways with a real track: a line joining stops cuts corners buses don't. */
export function waysFromGeometry(geometry: readonly [RouteGeometry | null, RouteGeometry | null]): Way[] {
  return ([0, 1] as const).flatMap((directionId) => {
    const line = geometry[directionId];
    if (!line) return [];
    return [line, ...(line.branches ?? [])]
      .filter((way) => (way.path?.length ?? 0) >= 2 && way.stops.length >= 2)
      .map((way) => ({ directionId, stops: way.stops, path: way.path! }));
  });
}

// --- Along a path -------------------------------------------------------------------------------

type Located = { meters: number; along: number; point: ShapePoint };
const lengthsCache = new WeakMap<readonly ShapePoint[], number[]>();

const metersPerLon = (lat: number) => Math.cos((lat * Math.PI) / 180) * 111_320;
const METERS_PER_LAT = 110_540;

function distance(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  return Math.hypot((b.lon - a.lon) * metersPerLon((a.lat + b.lat) / 2), (b.lat - a.lat) * METERS_PER_LAT);
}

/** Meters from the path's start to each of its points. */
function cumulative(path: readonly ShapePoint[]): number[] {
  const known = lengthsCache.get(path);
  if (known) return known;
  const lengths = [0];
  for (let index = 1; index < path.length; index += 1) lengths.push(lengths[index - 1]! + distance(path[index - 1]!, path[index]!));
  lengthsCache.set(path, lengths);
  return lengths;
}

/** The spot on `path` nearest `point`: how far off it is, and how far along the path. */
function locate(path: readonly ShapePoint[], point: { lat: number; lon: number }): Located {
  const lengths = cumulative(path);
  const scale = metersPerLon(point.lat);
  let best: Located = { meters: Infinity, along: 0, point: path[0]! };
  for (let index = 0; index < path.length - 1; index += 1) {
    const a = path[index]!;
    const b = path[index + 1]!;
    const [ax, ay] = [(a.lon - point.lon) * scale, (a.lat - point.lat) * METERS_PER_LAT];
    const [dx, dy] = [(b.lon - a.lon) * scale, (b.lat - a.lat) * METERS_PER_LAT];
    const length = dx * dx + dy * dy;
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length));
    const meters = Math.hypot(ax + t * dx, ay + t * dy);
    if (meters < best.meters) {
      best = { meters, along: lengths[index]! + t * (lengths[index + 1]! - lengths[index]!), point: { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) } };
    }
  }
  return best;
}

/** The path between two distances along it. */
function slicePath(path: readonly ShapePoint[], from: number, to: number): ShapePoint[] {
  const lengths = cumulative(path);
  const at = (along: number): ShapePoint => {
    const found = lengths.findIndex((_, i) => i < path.length - 1 && lengths[i + 1]! >= along);
    const index = found >= 0 ? found : Math.max(0, path.length - 2);
    const span = lengths[index + 1]! - lengths[index]!;
    const t = span === 0 ? 0 : Math.max(0, Math.min(1, (along - lengths[index]!) / span));
    const a = path[index]!;
    const b = path[index + 1] ?? a;
    return { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) };
  };
  const inside = path.filter((_, index) => lengths[index]! > from && lengths[index]! < to);
  return [at(from), ...inside, at(to)].map(rounded);
}

const rounded = (point: { lat: number; lon: number }): ShapePoint => ({ lat: Math.round(point.lat * 1e5) / 1e5, lon: Math.round(point.lon * 1e5) / 1e5 });

function trackMeters(points: readonly { lat: number; lon: number }[]): number {
  return points.slice(1).reduce((sum, point, index) => sum + distance(points[index]!, point), 0);
}

// --- Stepping the state --------------------------------------------------------------------------

/**
 * The state after this run's `readings`. `waysOf` gives a line's ways (none: its readings are
 * skipped). Runs and memories older than the history are dropped.
 */
export function stepDetourState(state: DetourState, readings: readonly VehicleReading[], waysOf: (routeId: string) => readonly Way[], mode: DetourMode, nowMs: number): DetourState {
  const limits = DETOUR_LIMITS[mode];
  const open = new Map(state.open.map((run) => [run.vehicleId, { ...run, points: [...run.points] }]));
  const runs = [...state.runs];
  const lastOn = { ...state.lastOn };
  for (const reading of [...readings].sort((a, b) => a.t - b.t)) {
    const ways = waysOf(reading.routeId);
    if (ways.length === 0) continue;
    const atEnd = ways.some((way) => distance(way.stops[0]!, reading) <= limits.terminalMeters || distance(way.stops.at(-1)!, reading) <= limits.terminalMeters);
    if (atEnd) continue;
    const meters = Math.min(...ways.map((way) => locate(way.path, reading).meters));
    if (meters > limits.ignoreBeyondMeters) continue;
    const point = { ...rounded(reading), t: reading.t };
    const current = open.get(reading.vehicleId);
    if (current && current.routeId !== reading.routeId) open.delete(reading.vehicleId);
    const run = open.get(reading.vehicleId);
    if (meters > limits.offMeters) {
      if (run) {
        if (point.t > run.points.at(-1)!.t && run.points.length < MAX_RUN_POINTS) run.points.push(point);
      } else {
        const wasOn = lastOn[reading.vehicleId];
        open.set(reading.vehicleId, { vehicleId: reading.vehicleId, routeId: reading.routeId, points: [point], rejoin: null, left: wasOn !== undefined && point.t - wasOn <= LEFT_WITHIN_MS });
      }
    } else {
      if (run) {
        open.delete(reading.vehicleId);
        // A single reading off route is GPS jitter, not a run.
        if (run.points.length >= 2) runs.push({ ...run, rejoin: point });
      }
      lastOn[reading.vehicleId] = point.t;
    }
  }
  for (const [vehicleId, run] of open) {
    if (nowMs - run.points.at(-1)!.t <= OPEN_STALE_MS) continue;
    open.delete(vehicleId);
    if (run.points.length >= 2) runs.push(run);
  }
  for (const [vehicleId, at] of Object.entries(lastOn)) if (nowMs - at > LEFT_WITHIN_MS) delete lastOn[vehicleId];
  return {
    open: [...open.values()],
    runs: runs.filter((run) => nowMs - (run.rejoin ?? run.points.at(-1)!).t <= RUN_HISTORY_MS),
    lastOn,
  };
}

// --- Reading detours off the state ---------------------------------------------------------------

type Fitted = { run: OffRun; wayIndex: number; start: number; end: number };

/**
 * Where on its line a run was off it: from abreast of its first off-route reading to abreast of its
 * last (readings a minute apart can't say exactly where it turned). The way is the one it moved
 * forward along, from leaving to coming back.
 */
function fit(run: OffRun, ways: readonly Way[]): Fitted | null {
  let best: (Fitted & { score: number }) | null = null;
  ways.forEach((way, wayIndex) => {
    const leave = locate(way.path, run.points[0]!);
    const back = locate(way.path, run.rejoin ?? run.points.at(-1)!);
    if (back.along <= leave.along) return;
    const lastOff = locate(way.path, run.points.at(-1)!).along;
    const score = leave.meters + back.meters;
    if (!best || score < best.score) best = { run, wayIndex, start: leave.along, end: Math.max(leave.along, Math.min(lastOff, back.along)), score };
  });
  return best;
}

const toDetourStop = ({ lat, lon, name, stopId }: RouteGeometryStop): DetourStop => ({ stopId, name, lat, lon });

/** The way along streets between two readings, or null to join them straight. */
export type StreetSnap = (from: ShapePoint, to: ShapePoint) => ShapePoint[] | null;

/**
 * The detours each line's runs show, by route. `snap` puts a bus's track on the streets between
 * its readings (a minute apart, a straight line between them cuts across blocks).
 */
export function detectGpsDetours(state: DetourState, waysOf: (routeId: string) => readonly Way[], mode: DetourMode, snap?: StreetSnap): Map<string, LiveDetour[]> {
  const limits = DETOUR_LIMITS[mode];
  const byRoute = new Map<string, Fitted[]>();
  // Only runs from vehicles seen leaving their line: a bus off route from its first reading may be coming from the depot.
  for (const run of [...state.runs, ...state.open]) {
    if (!run.left || run.points.length < 2) continue;
    const fitted = fit(run, waysOf(run.routeId));
    if (fitted) byRoute.set(run.routeId, [...(byRoute.get(run.routeId) ?? []), fitted]);
  }
  const found = new Map<string, LiveDetour[]>();
  for (const [routeId, fitted] of byRoute) {
    const ways = waysOf(routeId);
    const detours: LiveDetour[] = [];
    for (const wayIndex of new Set(fitted.map((each) => each.wayIndex))) {
      const way = ways[wayIndex]!;
      for (const stretch of sameStretches(fitted.filter((each) => each.wayIndex === wayIndex), limits.sameStretchMeters)) {
        const complete = stretch.filter((each) => each.run.rejoin !== null);
        if (complete.length === 0) continue;
        const best = complete.reduce((a, b) => (b.run.points.length > a.run.points.length ? b : a));
        const vehicles = new Set(stretch.map((each) => each.run.vehicleId)).size;
        const lone = best.run.points.length >= limits.singleMinReadings && trackMeters(best.run.points) >= limits.singleMinMeters;
        if (vehicles < 2 && !lone) continue;
        detours.push(detourFrom(best, way, snap));
      }
    }
    if (detours.length > 0) found.set(routeId, detours.slice(0, MAX_DETOURS_PER_ROUTE));
  }
  return found;
}

/** Runs grouped by where they leave and rejoin the way, overlapping within `slack` meters. */
function sameStretches(fitted: readonly Fitted[], slack: number): Fitted[][] {
  const groups: { start: number; end: number; members: Fitted[] }[] = [];
  for (const each of [...fitted].sort((a, b) => a.start - b.start)) {
    const group = groups.find((candidate) => each.start <= candidate.end + slack && each.end >= candidate.start - slack);
    if (group) {
      group.members.push(each);
      group.start = Math.min(group.start, each.start);
      group.end = Math.max(group.end, each.end);
    } else {
      groups.push({ start: each.start, end: each.end, members: [each] });
    }
  }
  return groups.map((group) => group.members);
}

/** A track through `points`, each step along the streets where `snap` finds a way. */
function onStreets(points: readonly ShapePoint[], snap: StreetSnap | undefined): ShapePoint[] {
  if (!snap) return [...points];
  const track: ShapePoint[] = [points[0]!];
  for (let index = 1; index < points.length; index += 1) {
    const piece = snap(points[index - 1]!, points[index]!);
    track.push(...(piece && piece.length >= 2 ? piece.slice(1) : [points[index]!]));
  }
  return track;
}

function detourFrom(fitted: Fitted, way: Way, snap?: StreetSnap): LiveDetour {
  const stopAlong = way.stops.map((stop) => locate(way.path, stop).along);
  // The last stop before it was off the line (it was served) and the first after: one it was off
  // the line beside is skipped.
  let fromIndex = -1;
  stopAlong.forEach((along, index) => {
    if (along < fitted.start) fromIndex = index;
  });
  const toIndex = stopAlong.findIndex((along) => along > fitted.end);
  const from = fromIndex >= 0 ? way.stops[fromIndex]! : null;
  const to = toIndex >= 0 ? way.stops[toIndex]! : null;
  const skipped = way.stops.slice(fromIndex + 1, toIndex >= 0 ? toIndex : way.stops.length).map(toDetourStop);
  const leave = locate(way.path, fitted.run.points[0]!).point;
  const back = locate(way.path, fitted.run.points.at(-1)!).point;
  return {
    directionId: way.directionId,
    from: from?.stopId ?? null,
    to: to?.stopId ?? null,
    // No stops are known off the line (temporary stops aren't published): just its ends.
    stops: [...(from ? [toDetourStop(from)] : []), ...(to ? [toDetourStop(to)] : [])],
    path: onStreets([leave, ...fitted.run.points, back].map(rounded), snap).map(rounded),
    skipped,
    skippedPath: slicePath(way.path, fitted.start, fitted.end),
    kind: 'gps',
  };
}

// --- Stops the feed says trips skip --------------------------------------------------------------

export type SkippingTrip = { routeId: string; tripId: string; directionId: number | null; stops: readonly { stopId: string; skipped: boolean }[] };

/** Two trips skipping the same stops is the line, not one late train dropping a stop. */
const MIN_SKIPPING_TRIPS = 2;

/**
 * Stops trips' updates mark SKIPPED, where two or more trips skip the same run of them: the line
 * passes them by (the vehicles still run that way; the GPS runs say if they don't).
 */
export function skippedStopDetours(trips: readonly SkippingTrip[], waysOf: (routeId: string) => readonly Way[]): Map<string, LiveDetour[]> {
  const seen = new Map<string, { trips: Set<string>; routeId: string; directionId: number | null; from: string; to: string; skipped: string[] }>();
  for (const trip of trips) {
    for (let index = 1; index < trip.stops.length - 1; index += 1) {
      if (!trip.stops[index]!.skipped || trip.stops[index - 1]!.skipped) continue;
      let end = index;
      while (end + 1 < trip.stops.length && trip.stops[end + 1]!.skipped) end += 1;
      const after = trip.stops[end + 1];
      if (!after) break;
      const skipped = trip.stops.slice(index, end + 1).map((stop) => stop.stopId);
      const from = trip.stops[index - 1]!.stopId;
      const key = `${trip.routeId}|${from}|${skipped.join(',')}|${after.stopId}`;
      const known = seen.get(key) ?? { trips: new Set<string>(), routeId: trip.routeId, directionId: trip.directionId, from, to: after.stopId, skipped };
      known.trips.add(trip.tripId);
      seen.set(key, known);
      index = end;
    }
  }
  const found = new Map<string, LiveDetour[]>();
  for (const run of seen.values()) {
    if (run.trips.size < MIN_SKIPPING_TRIPS) continue;
    const way = waysOf(run.routeId).find((candidate) => {
      const ids = candidate.stops.map((stop) => stop.stopId);
      const a = ids.indexOf(run.from);
      const b = ids.indexOf(run.to);
      return a >= 0 && b > a && (run.directionId === null || candidate.directionId === run.directionId);
    });
    if (!way) continue;
    const ids = way.stops.map((stop) => stop.stopId);
    const fromStop = way.stops[ids.indexOf(run.from)]!;
    const toStop = way.stops[ids.indexOf(run.to)]!;
    const skipped = way.stops.filter((stop) => run.skipped.includes(stop.stopId)).map(toDetourStop);
    if (skipped.length === 0) continue;
    const detour: LiveDetour = {
      directionId: way.directionId,
      from: run.from,
      to: run.to,
      stops: [toDetourStop(fromStop), toDetourStop(toStop)],
      // The vehicles still run the line here; they just don't stop.
      path: slicePath(way.path, locate(way.path, fromStop).along, locate(way.path, toStop).along),
      skipped,
      skippedPath: [],
      kind: 'skipped',
    };
    found.set(run.routeId, [...(found.get(run.routeId) ?? []), detour]);
  }
  return found;
}

/** Both kinds by route: stops skipped inside a GPS detour are that detour, not another. */
export function mergeDetours(gps: ReadonlyMap<string, LiveDetour[]>, skipped: ReadonlyMap<string, LiveDetour[]>): Map<string, LiveDetour[]> {
  const merged = new Map(gps);
  for (const [routeId, detours] of skipped) {
    const around = gps.get(routeId) ?? [];
    const extra = detours.filter((detour) => !around.some((other) => other.directionId === detour.directionId
      && detour.skipped.every((stop) => other.skipped.some((candidate) => candidate.stopId === stop.stopId))));
    if (extra.length > 0) merged.set(routeId, [...around, ...extra].slice(0, MAX_DETOURS_PER_ROUTE));
  }
  return merged;
}
