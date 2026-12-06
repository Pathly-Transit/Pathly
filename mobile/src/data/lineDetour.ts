import type { GeometryStop, RouteGeometry } from './routeGeometry';
import { splitPathAtStop } from './routeDirection';
import type { RouteNotice } from './routeNotices';
import type { LineDetour } from './transitLive';

type LatLon = { lat: number; lon: number };
type Run = { stops: readonly GeometryStop[]; path?: RouteGeometry['path'] };

export type DetouredRun = {
  /**
   * The line as today's vehicles run it: the subway's detour stops in place of the ones it skips;
   * on a bus detour or past stops not called at, the skipped ones kept and marked `skipped`, so
   * the stop list and map show them missed.
   */
  stops: GeometryStop[];
  path?: LatLon[];
  /** The usual stretch they skip, drawn faint under the detour. */
  skippedPath: LatLon[];
  /** The usual stops they skip. */
  skippedStops: GeometryStop[];
  /** The stops off the line they make instead; none known for a bus detour seen from its GPS. */
  detourStops: GeometryStop[];
  /** How it was seen (LineDetour's `kind`): 'skipped' passes the stops on the usual track. */
  kind: NonNullable<LineDetour['kind']>;
};

/** A subway platform ("A42S") is its station ("A42") whichever way it's run through; other stops are themselves. */
const stationOf = (stopId: string) => stopId.replace(/^([A-Z0-9]{3})[NS]$/, '$1');

/** What riders wait for on a line of this mode, for the notices. */
type Mode = 'subway' | 'rail' | 'bus' | 'ferry';
const vehiclesOf = (mode: Mode) => (mode === 'bus' ? 'buses' : mode === 'ferry' ? 'boats' : 'trains');
const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const span = (stops: readonly { name: string }[]) => (stops.length > 1 ? `${stops[0]!.name} to ${stops.at(-1)!.name}` : stops[0]?.name ?? '');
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

    const kind = detour.kind ?? 'stops';
    const off = detour.stops.filter((stop) => stationOf(stop.stopId) !== stationOf(detour.from ?? '') && stationOf(stop.stopId) !== stationOf(detour.to ?? ''));
    // Nothing a rider would see: no stop skipped or added, and no other way driven.
    if (off.length === 0 && end - start <= 1 && kind !== 'gps') continue;
    const anchor = start >= 0 ? run.stops[start]!.offsetMinutes : (run.stops[end]?.offsetMinutes ?? 0) - (off.length + 1) * DETOUR_STOP_MINUTES;
    const detourStops = off.map((stop, index): GeometryStop => ({ ...stop, offsetMinutes: anchor + (index + 1) * DETOUR_STOP_MINUTES }));
    const skippedStops = run.stops.slice(start + 1, end);
    // The subway's reroute runs another line: its skipped stops aren't on today's way at all.
    const marked = kind === 'stops' ? [] : skippedStops.map((stop): GeometryStop => ({ ...stop, skipped: true }));
    const stops = [...run.stops.slice(0, start + 1), ...marked, ...detourStops, ...run.stops.slice(end)];

    const usual = run.path && run.path.length >= 2 ? run.path : null;
    if (!usual) {
      const skippedPath = [...(start >= 0 ? [run.stops[start]!] : []), ...skippedStops, ...(end < run.stops.length ? [run.stops[end]!] : [])];
      return { stops, skippedPath: kind === 'skipped' ? [] : skippedPath.map(({ lat, lon }) => ({ lat, lon })), skippedStops, detourStops, kind };
    }
    const afterFrom = start >= 0 ? splitPathAtStop(usual, run.stops, start) : { behind: [], ahead: [...usual] };
    const beforeTo = end < run.stops.length
      ? splitPathAtStop(afterFrom.ahead, run.stops.slice(Math.max(0, start)), end - Math.max(0, start))
      : { behind: afterFrom.ahead, ahead: [] };
    return {
      stops,
      // Passing stops without calling, the vehicles keep to the usual track: nothing is drawn faint.
      path: detour.path.length >= 2 ? [...afterFrom.behind, ...detour.path, ...beforeTo.ahead] : [...usual],
      skippedPath: kind === 'skipped' ? [] : beforeTo.behind,
      skippedStops,
      detourStops,
      kind,
    };
  }
  return null;
}

/**
 * For the notices under the times: "Running via Hoyt-Schermerhorn Sts to Euclid Av" (the subway's,
 * with the stops it makes instead), "Detouring around Main St to 5 Av" (a bus seen leaving its
 * route), or "Not stopping at Jamaica" (stops passed on the usual track).
 */
export function detourNotice(detoured: DetouredRun, mode: Mode = 'subway'): RouteNotice {
  const vehicles = vehiclesOf(mode);
  const skipped = detoured.skippedStops;
  if (detoured.kind === 'skipped') {
    return {
      kind: 'alert',
      label: 'Skipping stops',
      warning: true,
      title: `Not stopping at ${span(skipped)}`,
      detail: `Live ${vehicles} are passing ${skipped.length > 1 ? 'these stops' : 'it'} without stopping right now.`,
    };
  }
  if (detoured.detourStops.length > 0) {
    const skipping = skipped.length > 0 ? `${capitalized(vehicles)} are skipping ${span(skipped)} right now. ` : '';
    return { kind: 'alert', label: 'Running on a detour', warning: true, title: `Running via ${span(detoured.detourStops)}`, detail: `${skipping}The usual line is drawn faint on the map.` };
  }
  return {
    kind: 'alert',
    label: 'Running on a detour',
    warning: true,
    title: skipped.length > 0 ? `Detouring around ${span(skipped)}` : 'Running on a detour',
    detail: skipped.length > 0
      ? `Live ${vehicles} are leaving the route and skipping ${span(skipped)} right now. Where they're driving instead is on the map, the usual route faint.`
      : `Live ${vehicles} are leaving the usual route for a stretch right now. Where they're driving instead is on the map.`,
  };
}

export type DetouredGeometry = { geometry: RouteGeometry; detour: DetouredRun };

/**
 * The line in `directionId` as today's trains run it: its usual way (and any branch the detour
 * leaves) with the detour in place of the stops they skip, so the stop list, the departures' stop
 * times and GO follow the trains. Null when no live detour leaves it.
 */
export function detourGeometry(geometry: RouteGeometry, detours: readonly LineDetour[] | undefined, directionId: number | undefined): DetouredGeometry | null {
  const main = withDetour(geometry, detours, directionId);
  if (!main) return null;
  const branches = geometry.branches?.map((branch) => {
    const detoured = withDetour(branch, detours, directionId);
    return detoured ? { ...branch, stops: detoured.stops, path: detoured.path ?? branch.path } : branch;
  });
  return {
    geometry: { ...geometry, stops: main.stops, path: main.path ?? geometry.path, ...(branches ? { branches } : {}) },
    detour: main,
  };
}

/** The stop the rider would board at, when today's trains skip it: matched by station, else by name. */
export function skippedRiderStop(detour: DetouredRun, stopId: string | undefined, stopName: string | undefined): GeometryStop | null {
  return detour.skippedStops.find((stop) => (stopId ? stationOf(stop.stopId) === stationOf(stopId) : false) || (!!stopName && stop.name === stopName)) ?? null;
}

/** For a rider whose stop the vehicles skip: said first, so they don't wait there. */
export function skippedStopNotice(stop: GeometryStop, detoured: DetouredRun, mode: Mode = 'subway'): RouteNotice {
  const vehicles = vehiclesOf(mode);
  const instead = detoured.detourStops.length > 0 ? ` They're running via ${detoured.detourStops[0]!.name} instead.`
    : detoured.kind === 'gps' ? " They're detouring around it." : '';
  return {
    kind: 'alert',
    label: 'Not stopping here',
    warning: true,
    title: `${capitalized(vehicles)} aren't stopping at ${stop.name} right now`,
    detail: `Live ${vehicles} are skipping it.${instead} Check another stop or line before you go.`,
  };
}
