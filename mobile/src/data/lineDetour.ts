import type { GeometryStop, RouteGeometry } from './routeGeometry';
import { splitPathAtStop } from './routeDirection';
import type { RouteNotice } from './routeNotices';
import type { LineDetour } from './transitLive';

type LatLon = { lat: number; lon: number };
type Run = { stops: readonly GeometryStop[]; path?: RouteGeometry['path'] };

export type DetouredRun = {
  /** The line as today's trains run it: the detour's stops in place of the ones they skip. */
  stops: GeometryStop[];
  path?: LatLon[];
  /** The usual stretch they skip, drawn faint under the detour. */
  skippedPath: LatLon[];
  /** The usual stops they skip. */
  skippedStops: GeometryStop[];
  /** The stops off the line they make instead. */
  detourStops: GeometryStop[];
};

/** A subway platform ("A42S") is its station ("A42") whichever way it's run through. */
const stationOf = (stopId: string) => stopId.replace(/[NS]$/, '');
/** No timetable for the detour: about two minutes a stop. */
const DETOUR_STOP_MINUTES = 2;

/**
 * `run` as today's trains run it, when a live detour in `directionId` leaves it (the F sent along
 * the A to Euclid Av): null when none does, or the detour's ends aren't on this run.
 */
export function withDetour(run: Run, detours: readonly LineDetour[] | undefined, directionId: number | undefined): DetouredRun | null {
  if (!detours || directionId === undefined) return null;
  for (const detour of detours) {
    if (detour.directionId !== directionId || (detour.from === null && detour.to === null)) continue;
    const indexOf = (stopId: string | null) => (stopId === null ? -1 : run.stops.findIndex((stop) => stationOf(stop.stopId) === stationOf(stopId)));
    const fromIndex = indexOf(detour.from);
    const toIndex = indexOf(detour.to);
    if ((detour.from !== null && fromIndex < 0) || (detour.to !== null && toIndex < 0)) continue;
    const start = detour.from === null ? -1 : fromIndex;
    const end = detour.to === null ? run.stops.length : toIndex;
    if (end <= start) continue;

    const off = detour.stops.filter((stop) => stationOf(stop.stopId) !== stationOf(detour.from ?? '') && stationOf(stop.stopId) !== stationOf(detour.to ?? ''));
    if (off.length === 0) continue;
    const anchor = start >= 0 ? run.stops[start]!.offsetMinutes : (run.stops[end]?.offsetMinutes ?? 0) - (off.length + 1) * DETOUR_STOP_MINUTES;
    const detourStops = off.map((stop, index): GeometryStop => ({ ...stop, offsetMinutes: anchor + (index + 1) * DETOUR_STOP_MINUTES }));
    const skippedStops = run.stops.slice(start + 1, end);
    const stops = [...run.stops.slice(0, start + 1), ...detourStops, ...run.stops.slice(end)];

    const usual = run.path && run.path.length >= 2 ? run.path : null;
    if (!usual) {
      const skippedPath = [...(start >= 0 ? [run.stops[start]!] : []), ...skippedStops, ...(end < run.stops.length ? [run.stops[end]!] : [])];
      return { stops, skippedPath: skippedPath.map(({ lat, lon }) => ({ lat, lon })), skippedStops, detourStops };
    }
    const afterFrom = start >= 0 ? splitPathAtStop(usual, run.stops, start) : { behind: [], ahead: [...usual] };
    const beforeTo = end < run.stops.length
      ? splitPathAtStop(afterFrom.ahead, run.stops.slice(Math.max(0, start)), end - Math.max(0, start))
      : { behind: afterFrom.ahead, ahead: [] };
    return {
      stops,
      path: [...afterFrom.behind, ...detour.path, ...beforeTo.ahead],
      skippedPath: beforeTo.behind,
      skippedStops,
      detourStops,
    };
  }
  return null;
}

/** "Running via Hoyt-Schermerhorn Sts to Euclid Av", for the notices under the times. */
export function detourNotice(detoured: DetouredRun): RouteNotice {
  const span = (stops: readonly { name: string }[]) => (stops.length > 1 ? `${stops[0]!.name} to ${stops.at(-1)!.name}` : stops[0]?.name ?? '');
  const skipping = detoured.skippedStops.length > 0 ? `Trains are skipping ${span(detoured.skippedStops)} right now. ` : '';
  return {
    kind: 'alert',
    label: 'Running on a detour',
    warning: true,
    title: `Running via ${span(detoured.detourStops)}`,
    detail: `${skipping}The usual line is drawn faint on the map.`,
  };
}
