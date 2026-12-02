import type { LatLng, TransitStep, TripStep } from './tripPlanning';

/**
 * A station's ways in and out, as the backend serves them with route stops and trip legs
 * (firebase/functions/src/stationEntrances.ts): subway and PATH stations only. The subway's say
 * which corner or side of which streets they're at (`street`: "Broadway & W 34th St, NE corner");
 * otherwise each says which side of the station it's on (`corner`), when it isn't right at the
 * station's own point. A ride's and a route direction's leave out those to the other platform only.
 */
export type EntranceKind = 'stair' | 'elevator' | 'escalator' | 'stair-escalator' | 'ramp' | 'street' | 'passage' | 'station-house' | 'walkway' | 'entrance';
export type EntranceAccess = 'both' | 'entry' | 'exit';
export type EntranceCorner = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';
export type StationEntrance = { lat: number; lon: number; kind: EntranceKind; access: EntranceAccess; corner?: EntranceCorner; street?: string };

const KINDS = new Set<EntranceKind>(['stair', 'elevator', 'escalator', 'stair-escalator', 'ramp', 'street', 'passage', 'station-house', 'walkway', 'entrance']);
const CORNERS = new Set<EntranceCorner>(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);
const ACCESS = new Set<EntranceAccess>(['both', 'entry', 'exit']);

/** "NE corner" or "N side"; undefined when the entrance is right at the station. */
function sideName(corner: EntranceCorner | undefined): string | undefined {
  if (!corner) return undefined;
  return corner.length === 2 ? `${corner} corner` : `${corner} side`;
}

/** A list row: "Broadway & W 34th St, NE corner", "N side (exit only)", "Station entrance". */
export function entranceLabel(entrance: StationEntrance): string {
  const access = entrance.access === 'exit' ? ' (exit only)' : entrance.access === 'entry' ? ' (entrance only)' : '';
  return `${entranceName(entrance)}${access}`;
}

/**
 * Where an entrance is, for a card already headed as the way in or out: its streets and corner, or
 * its side of the station. What it is (stair, elevator, passageway) is left out.
 */
export function entranceName(entrance: StationEntrance): string {
  return entrance.street ?? sideName(entrance.corner) ?? 'Station entrance';
}

/** "Enter at Broadway & W 34th St, NE corner", "Exit on the N side", "Enter at the station entrance". */
export function entranceInstruction(entrance: StationEntrance, use: 'enter' | 'exit'): string {
  const verb = use === 'enter' ? 'Enter' : 'Exit';
  if (entrance.street) return `${verb} at ${entrance.street}`;
  const side = sideName(entrance.corner);
  return side ? `${verb} ${entrance.corner!.length === 2 ? 'at' : 'on'} the ${side}` : `${verb} at the station entrance`;
}

/** A station's entrances as list rows, alike ones together: "Broadway & W 34th St, NE corner (2 entrances)", in the order they come (clockwise from north). */
export function entranceRows(entrances: readonly StationEntrance[]): string[] {
  const counts = new Map<string, number>();
  for (const entrance of entrances) counts.set(entranceLabel(entrance), (counts.get(entranceLabel(entrance)) ?? 0) + 1);
  return [...counts].map(([label, count]) => (count === 1 ? label : `${label} (${count} entrances)`));
}

/** "4 entrances", "1 entrance". */
export function entranceCount(entrances: readonly StationEntrance[]): string {
  return `${entrances.length} ${entrances.length === 1 ? 'entrance' : 'entrances'}`;
}

function meters(entrance: StationEntrance, point: LatLng): number {
  const x = (entrance.lon - point.lng) * Math.cos((point.lat * Math.PI) / 180);
  return Math.hypot(x, entrance.lat - point.lat) * 111_320;
}

/**
 * The way in (or out) nearest `toward`: where the rider is coming from, or going next. Entrances
 * closed to that use are passed over; undefined when there's none, or nothing to measure from.
 */
export function nearestEntrance(entrances: readonly StationEntrance[] | undefined, toward: LatLng | undefined, use: 'enter' | 'exit'): StationEntrance | undefined {
  if (!entrances || !toward) return undefined;
  const open = entrances.filter((entrance) => entrance.access === 'both' || (use === 'enter' ? entrance.access === 'entry' : entrance.access === 'exit'));
  let best: StationEntrance | undefined;
  for (const entrance of open) if (!best || meters(entrance, toward) < meters(best, toward)) best = entrance;
  return best;
}

/** The entrances in a backend payload that are well formed; undefined when none are. */
export function parseEntrances(value: unknown): StationEntrance[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entrances = value.filter((item): item is StationEntrance => typeof item === 'object' && item !== null
    && Number.isFinite(item.lat) && Number.isFinite(item.lon) && KINDS.has(item.kind) && ACCESS.has(item.access)
    && (item.corner === undefined || CORNERS.has(item.corner)))
    .map(({ lat, lon, kind, access, corner, street }) => ({
      lat, lon, kind, access,
      ...(corner ? { corner } : {}),
      ...(typeof street === 'string' && street.length > 0 && street.length <= 100 ? { street } : {}),
    }));
  return entrances.length > 0 ? entrances : undefined;
}

/** Two legs' stops closer than this (or joined by a walk this short) are one station: the rider changes inside. */
const SAME_STATION_METERS = 150;

const metersBetween = (a: LatLng, b: LatLng) => Math.hypot((a.lng - b.lng) * Math.cos((a.lat * Math.PI) / 180), a.lat - b.lat) * 111_320;

/**
 * Where the ride at `steps[index]` is entered and left: the way in nearest where the rider comes
 * from (the walk's start, or the last ride's stop), and the way out nearest where they go next (the
 * next walk's destination, or the next ride's stop). Neither when the rider changes inside the
 * station, nor at a stop with no entrances (buses, commuter rail, ferries).
 */
export function legEntrances(steps: readonly TripStep[], index: number): { enter?: StationEntrance; exit?: StationEntrance } {
  const step = steps[index];
  if (step?.kind !== 'transit') return {};
  const before = steps[index - 1];
  const after = steps[index + 1];
  const rideBefore = before?.kind === 'walk' ? steps[index - 2] : before;
  const rideAfter = after?.kind === 'walk' ? steps[index + 2] : after;
  const changesAt = (ride: TripStep | undefined, walk: TripStep | undefined, here: LatLng, there: (ride: TransitStep) => LatLng) => ride?.kind === 'transit'
    && (walk?.kind === 'walk' ? walk.distanceMeters <= SAME_STATION_METERS : metersBetween(there(ride), here) <= SAME_STATION_METERS);
  const from = before?.kind === 'walk' ? before.path[0] : before?.kind === 'transit' ? before.to.location : undefined;
  const to = after?.kind === 'walk' ? after.path.at(-1) : after?.kind === 'transit' ? after.from.location : undefined;
  const enter = changesAt(rideBefore, before, step.from.location, (ride) => ride.to.location) ? undefined : nearestEntrance(step.boardEntrances, from, 'enter');
  const exit = changesAt(rideAfter, after, step.to.location, (ride) => ride.from.location) ? undefined : nearestEntrance(step.alightEntrances, to, 'exit');
  return { ...(enter ? { enter } : {}), ...(exit ? { exit } : {}) };
}
