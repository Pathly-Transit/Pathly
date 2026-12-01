import { haversineMeters } from './geo';
import type { RouteGeometry } from './gtfsGeometry';

/**
 * Where a train is, for feeds that say which stop it's at or heading to but never where it is (the
 * subway's: its trains have no GPS). At a stop it's drawn there; between stops, along the track by
 * how soon the feed says it arrives.
 */

/** GTFS-RT VehicleStopStatus, as the feed is decoded (a number) or named. */
const isStopped = (status: unknown) => status === 1 || status === 'STOPPED_AT';
const isIncoming = (status: unknown) => status === 0 || status === 'INCOMING_AT';

/** A train that has left one stop and not reached the next is drawn this far along at least and at most. */
const MIN_FRACTION = 0.1;
const MAX_FRACTION = 0.9;
/** "Incoming" is the train pulling in. */
const INCOMING_FRACTION = 0.9;
const MIN_RUN_SECONDS = 30;

type Point = { lat: number; lon: number };

/** A subway platform ("127N") belongs to a station ("127"), which is what line geometry lists. */
export const stationId = (stopId: string) => stopId.replace(/[NS]$/, '');

/** Subway platforms end in N or S: GTFS direction 0 runs north, 1 south. Null for any other stop. */
export function platformDirection(stopId: string): 0 | 1 | null {
  return stopId.endsWith('N') ? 0 : stopId.endsWith('S') ? 1 : null;
}

function projectOnto(path: readonly Point[], point: Point, from: number): { segment: number; t: number; distance: number } {
  const scale = Math.cos((point.lat * Math.PI) / 180);
  let best = { segment: from, t: 0, distance: Infinity };
  for (let segment = from; segment < path.length - 1; segment += 1) {
    const a = path[segment]!;
    const b = path[segment + 1]!;
    const [ax, ay] = [(a.lon - point.lon) * scale, a.lat - point.lat];
    const [dx, dy] = [(b.lon - a.lon) * scale, b.lat - a.lat];
    const length = dx * dx + dy * dy;
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length));
    const distance = Math.hypot(ax + t * dx, ay + t * dy);
    if (distance < best.distance) best = { segment, t, distance };
  }
  return best;
}

const between = (a: Point, b: Point, t: number): Point => ({ lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) });

/** The track from one stop to the next: `path` between them, or a straight line without one. */
function trackBetween(path: readonly Point[] | undefined, from: Point, to: Point): Point[] {
  if (!path || path.length < 2) return [from, to];
  const start = projectOnto(path, from, 0);
  const end = projectOnto(path, to, start.segment);
  if (end.segment < start.segment || (end.segment === start.segment && end.t <= start.t)) return [from, to];
  return [
    between(path[start.segment]!, path[start.segment + 1]!, start.t),
    ...path.slice(start.segment + 1, end.segment + 1),
    between(path[end.segment]!, path[end.segment + 1]!, end.t),
  ];
}

/** The point `fraction` of the way along a track. */
function pointAlong(track: readonly Point[], fraction: number): Point {
  const lengths = track.slice(1).map((point, index) => haversineMeters(track[index]!.lat, track[index]!.lon, point.lat, point.lon));
  let left = lengths.reduce((sum, length) => sum + length, 0) * fraction;
  for (let index = 0; index < lengths.length; index += 1) {
    if (left <= lengths[index]!) return between(track[index]!, track[index + 1]!, lengths[index]! === 0 ? 0 : left / lengths[index]!);
    left -= lengths[index]!;
  }
  return track[track.length - 1]!;
}

/**
 * The estimated position of a train that reports `stopId`. `stop` is that stop, `arrivesAt` when it's
 * predicted there (epoch ms, null when unknown) and `geometry` the line in its direction.
 */
export function estimatedPosition(
  report: { stopId: string; status: unknown; stop: Point; arrivesAt: number | null },
  geometry: RouteGeometry | null,
  nowMs: number,
): Point {
  const at = { lat: report.stop.lat, lon: report.stop.lon };
  if (isStopped(report.status) || !geometry) return at;
  const station = stationId(report.stopId);
  for (const way of [geometry, ...(geometry.branches ?? [])]) {
    const index = way.stops.findIndex((stop) => stationId(stop.stopId) === station);
    if (index < 0) continue;
    // Not yet at the line's first stop: waiting to start there.
    if (index === 0) return at;
    const previous = way.stops[index - 1]!;
    const runSeconds = Math.max(MIN_RUN_SECONDS, (way.stops[index]!.offsetMinutes - previous.offsetMinutes) * 60);
    const timed = report.arrivesAt === null ? 0.5 : 1 - (report.arrivesAt - nowMs) / 1000 / runSeconds;
    const fraction = isIncoming(report.status) ? Math.max(INCOMING_FRACTION, Math.min(0.97, timed)) : Math.max(MIN_FRACTION, Math.min(MAX_FRACTION, timed));
    return pointAlong(trackBetween(way.path, previous, way.stops[index]!), fraction);
  }
  return at;
}
