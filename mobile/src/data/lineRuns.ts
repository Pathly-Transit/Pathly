import type { GeometryStop, RouteGeometry } from './routeGeometry';
import { focusStopIndex } from './routeDirection';
import { rideMinutes } from './transit';

export type LineRun = {
  stops: readonly GeometryStop[];
  path?: RouteGeometry['path'];
  /** The rider's stop in `stops`; 0 when the line has none of theirs. */
  boardIndex: number;
};

/**
 * The stops one departure makes, and the way it runs: a line can be express by day and local late
 * at night, or split into branches (the A). Behind the rider's stop it's the line as it runs there;
 * ahead, only the stops the departure calls at (`stopMinutes`), wherever the line lists them. With
 * no times of its own, the line's usual stops from there.
 */
export function departureRun(geometry: RouteGeometry, stopId: string | undefined, stopName: string | undefined, stopMinutes?: Readonly<Record<string, number>>): LineRun {
  const patterns = [geometry, ...(geometry.branches ?? [])]
    .map((pattern) => ({ pattern, boardIndex: focusStopIndex(pattern.stops, stopId, stopName) }))
    .filter(({ boardIndex }) => boardIndex >= 0);
  const usual = patterns[0];
  if (!usual) return { stops: geometry.stops, path: geometry.path, boardIndex: 0 };
  const asUsual: LineRun = { stops: usual.pattern.stops, path: usual.pattern.path, boardIndex: usual.boardIndex };
  if (!stopMinutes) return asUsual;

  const known = new Map<string, GeometryStop>();
  for (const { pattern, boardIndex } of patterns) for (const stop of pattern.stops.slice(boardIndex + 1)) if (!known.has(stop.stopId)) known.set(stop.stopId, stop);
  const calls = Object.keys(stopMinutes).filter((id) => known.has(id));
  // Most of its stops unknown: the ids aren't the line's, so they say nothing about what it skips.
  if (calls.length === 0 || calls.length < Object.keys(stopMinutes).length / 2) return asUsual;

  // Its way is the pattern that makes the most of its stops, its last one among them.
  const lastMinutes = Math.max(...calls.map((id) => stopMinutes[id]!));
  const ends = new Set(calls.filter((id) => stopMinutes[id] === lastMinutes));
  const score = ({ pattern, boardIndex }: (typeof patterns)[number]) => {
    const ahead = pattern.stops.slice(boardIndex + 1);
    return ahead.filter((stop) => stopMinutes[stop.stopId] !== undefined).length + (ahead.some((stop) => ends.has(stop.stopId)) ? 1_000 : 0);
  };
  const way = patterns.reduce((best, candidate) => (score(candidate) > score(best) ? candidate : best));
  const { boardIndex, pattern } = way;
  const board = pattern.stops[boardIndex]!;
  // A stop live vehicles skip has no time, but stays: the rider sees it's missed.
  const ahead = pattern.stops.slice(boardIndex + 1).filter((stop) => stopMinutes[stop.stopId] !== undefined || stop.skipped);
  // A stop its way doesn't list goes among the listed ones by when it's reached.
  for (const id of calls) {
    if (ahead.some((stop) => stop.stopId === id)) continue;
    const at = ahead.findIndex((other) => stopMinutes[other.stopId]! > stopMinutes[id]!);
    ahead.splice(at < 0 ? ahead.length : at, 0, known.get(id)!);
  }
  const minutes = rideMinutes([board, ...ahead], stopMinutes);
  return {
    stops: [...pattern.stops.slice(0, boardIndex + 1), ...ahead.map((stop, index) => ({ ...stop, offsetMinutes: board.offsetMinutes + minutes[index + 1]! }))],
    path: pattern.path,
    boardIndex,
  };
}
