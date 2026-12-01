import type { MapLine, MapLineKind } from './lineLayers';

/**
 * The stops of the lines a rider switched on (Map routes), as dots: only ones in view, once zoomed
 * in enough to tell them apart, and one dot where several lines stop together.
 */

/** Zoom from which each kind's stops show: stations are far apart, a bus stops every other block. */
const STOPS_FROM_ZOOM: Record<MapLineKind, number> = { rail: 11.5, ferry: 12, subway: 13, bus: 15 };
/** How far past the middle of the map (px) stops are drawn, so a short pan doesn't run out of them. */
const REACH_PX = 900;
/** Stops this near with one name are one place: a station's platforms, or a bus stop's two lines. */
const SAME_STOP_DEGREES = 0.0006;
const MAX_STOPS = 600;

export type LineStopDot = {
  key: string;
  name: string;
  kind: MapLineKind;
  point: { latitude: number; longitude: number };
  /** The line's color; null where lines of different colors stop. */
  color: string | null;
};

export function lineStopDots(lines: readonly MapLine[], center: { latitude: number; longitude: number }, zoom: number): LineStopDot[] {
  const reachLon = (REACH_PX * 360) / (256 * 2 ** zoom);
  const reachLat = reachLon * Math.cos((center.latitude * Math.PI) / 180);
  const places = new Map<string, LineStopDot[]>();
  const dots: LineStopDot[] = [];
  for (const line of lines) {
    const kind = line.kind ?? 'bus';
    if (zoom < STOPS_FROM_ZOOM[kind]) continue;
    for (const stop of line.stops ?? []) {
      if (Math.abs(stop.latitude - center.latitude) > reachLat || Math.abs(stop.longitude - center.longitude) > reachLon) continue;
      const named = places.get(stop.name) ?? [];
      const shared = named.find((dot) => Math.abs(dot.point.latitude - stop.latitude) <= SAME_STOP_DEGREES && Math.abs(dot.point.longitude - stop.longitude) <= SAME_STOP_DEGREES);
      if (shared) {
        if (shared.color !== line.color) shared.color = null;
        // A station outranks the bus stop outside it.
        if (shared.kind === 'bus') shared.kind = kind;
        continue;
      }
      if (dots.length >= MAX_STOPS) return dots;
      const dot: LineStopDot = { key: `${line.key}|${stop.name}|${stop.latitude},${stop.longitude}`, name: stop.name, kind, point: { latitude: stop.latitude, longitude: stop.longitude }, color: line.color };
      places.set(stop.name, [...named, dot]);
      dots.push(dot);
    }
  }
  return dots;
}
