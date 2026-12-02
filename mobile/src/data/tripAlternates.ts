import { rideLineKey, stopsApart } from './tripDepartures';
import { nearestSpotOnPath } from './tripMap';
import { badgeMode, formatTripClock, lineBadge, type Itinerary, type LatLng, type TransitStep } from './tripPlanning';
import type { TransitMode } from '../components/RouteBadge';

/** A line that goes a ride's way but isn't the one taken: faded on the map, with the stops only it makes. */
export type TripAlternateLine = {
  key: string;
  /** Which ride it stands in for, and the line (rideLineKey). */
  legIndex: number;
  lineKey: string;
  agency: string;
  color?: string;
  textColor?: string;
  mode: TransitMode;
  shortName: string;
  path: LatLng[];
  stops: { point: LatLng; label: string }[];
  /** Where it's farthest from the line taken, for its badge; none when the two run together. */
  badgeAt?: LatLng;
};

/** Closer than this all along, two lines run together. */
const APART_METERS = 120;

/** The point of `path` farthest from `other`, when that's far enough to tell them apart. */
function farthestApart(path: readonly LatLng[], other: readonly LatLng[]): LatLng | undefined {
  let best: { point: LatLng; off: number } | undefined;
  for (const point of path) {
    const off = nearestSpotOnPath(other, point)?.off ?? 0;
    if (off > (best?.off ?? APART_METERS)) best = { point, off };
  }
  return best?.point;
}

/** The lines `itinerary` could take instead, for its rides from `fromLeg` on. */
export function tripAlternateLines(itinerary: Itinerary | null | undefined, fromLeg = 0): TripAlternateLine[] {
  const rides = itinerary?.steps.filter((step): step is TransitStep => step.kind === 'transit') ?? [];
  return rides.flatMap((ride, legIndex) => (legIndex < fromLeg ? [] : (ride.alternatives ?? []).flatMap((line): TripAlternateLine[] => {
    if (line.path.length < 2) return [];
    const lineKey = rideLineKey(line);
    const badgeAt = farthestApart(line.path, ride.path);
    const own = new Set(stopsApart(line, [ride]).map((stop) => stop.index));
    return [{
      key: `${legIndex}-${lineKey}`,
      legIndex,
      lineKey,
      agency: line.agency.name,
      ...(line.line.color ? { color: line.line.color } : {}),
      ...(line.line.textColor ? { textColor: line.line.textColor } : {}),
      mode: badgeMode(line),
      shortName: lineBadge(line),
      path: line.path,
      stops: (line.stops ?? []).flatMap((stop, index) => (own.has(index) ? [{ point: stop.location, label: `${stop.name}, ${formatTripClock(stop.time)}` }] : [])),
      ...(badgeAt ? { badgeAt } : {}),
    }];
  })));
}
