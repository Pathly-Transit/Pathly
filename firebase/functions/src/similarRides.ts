import { haversineMeters } from './geo';
import type { TransitNetwork } from './transitNetwork';

/**
 * Other lines a rider can take in place of a ride: they board and get off at the same places, make
 * mostly the same stops, and take about as long (the R and W downtown; the S59 and S79 from the
 * Staten Island Mall to Eltingville, which part ways in between). The planner offers these as one
 * trip with a choice of line instead of a trip each.
 */
export type SimilarRide = {
  route: number;
  pattern: number;
  boardPosition: number;
  alightPosition: number;
  /** The walk to its stop, when a bus leaves from one near the other's. */
  walkSeconds: number;
};

/** Buses of different lines often stop a few bays apart. */
const SAME_PLACE_METERS = 100;
/** Platforms of one station are within this of each other. */
const STATION_METERS = 400;
/** Lines share at least this much of the stops of the one that makes fewer. */
const SHARED_STOPS = 0.5;
/** ...and take at most this much longer, plus a few minutes. */
const LONGER_SHARE = 1.4;
const LONGER_SECONDS = 4 * 60;
const WALK_SECONDS_PER_METER = 1.2;
const MAX_KNOWN = 20_000;

const known = new WeakMap<TransitNetwork, Map<string, SimilarRide[]>>();

function samePlace(network: TransitNetwork, a: number, b: number): boolean {
  if (a === b) return true;
  const parent = network.stopParent[a]!;
  if (parent >= 0 && parent === network.stopParent[b]) return true;
  return network.stopMode[a] === 'bus' && network.stopMode[b] === 'bus'
    && haversineMeters(network.stopLat[a]!, network.stopLon[a]!, network.stopLat[b]!, network.stopLon[b]!) <= SAME_PLACE_METERS;
}

/** The stops a rider could take as `stop`: its own, its station's other platforms, or a bus's a few bays away. */
function placesLike(network: TransitNetwork, stop: number): Set<number> {
  const reach = network.stopMode[stop] === 'bus' ? SAME_PLACE_METERS : STATION_METERS;
  return new Set([stop, ...network.stopsNear(network.stopLat[stop]!, network.stopLon[stop]!, reach).map((near) => near.stop).filter((other) => samePlace(network, stop, other))]);
}

const stopsOf = (network: TransitNetwork, pattern: number, from: number, to: number) => {
  const base = network.patternStopStart[pattern]!;
  return Array.from(network.patternStops.subarray(base + from, base + to + 1));
};

function runSeconds(network: TransitNetwork, pattern: number, from: number, to: number): number {
  const trip = network.patternTripStart[pattern]!;
  return network.arrival(trip, to) - network.departure(trip, from);
}

/** Every way of riding another line like this one; each line has at least one, the likeliest first. */
export function similarRides(network: TransitNetwork, pattern: number, boardPosition: number, alightPosition: number): SimilarRide[] {
  let rides = known.get(network);
  if (!rides) known.set(network, rides = new Map());
  const key = `${pattern}:${boardPosition}:${alightPosition}`;
  const cached = rides.get(key);
  if (cached) return cached;
  if (rides.size >= MAX_KNOWN) rides.clear();

  const route = network.patternRoute[pattern]!;
  const mode = network.routes[route]!.mode;
  const own = stopsOf(network, pattern, boardPosition, alightPosition);
  const seconds = runSeconds(network, pattern, boardPosition, alightPosition);
  const boards = placesLike(network, own[0]!);
  const alights = placesLike(network, own.at(-1)!);
  const ownStations = new Set(own.map((stop) => (network.stopParent[stop]! >= 0 ? network.stopParent[stop]! : stop)));
  const shared = (stops: readonly number[]) => stops.filter((stop) => ownStations.has(network.stopParent[stop]! >= 0 ? network.stopParent[stop]! : stop)
    || (mode === 'bus' && own.some((other) => samePlace(network, other, stop)))).length;

  const found: SimilarRide[] = [];
  const seen = new Set<string>();
  for (const board of boards) {
    for (let index = network.stopPatternStart[board]!; index < network.stopPatternStart[board + 1]!; index += 1) {
      const other = network.stopPatternPattern[index]!;
      const otherRoute = network.patternRoute[other]!;
      if (otherRoute === route || network.routes[otherRoute]!.mode !== mode) continue;
      if (network.patternTripStart[other]! === network.patternTripStart[other + 1]!) continue;
      const from = network.stopPatternPosition[index]!;
      if (!network.canBoard(other, from)) continue;
      const base = network.patternStopStart[other]!;
      const count = network.patternStopCount(other);
      for (let to = from + 1; to < count; to += 1) {
        if (!alights.has(network.patternStops[base + to]!) || !network.canAlight(other, to)) continue;
        const took = runSeconds(network, other, from, to);
        const stops = stopsOf(network, other, from, to);
        if (!seen.has(`${other}:${to}`) && took <= seconds * LONGER_SHARE + LONGER_SECONDS && seconds <= took * LONGER_SHARE + LONGER_SECONDS
          && shared(stops) >= Math.min(stops.length, own.length) * SHARED_STOPS) {
          seen.add(`${other}:${to}`);
          const meters = haversineMeters(network.stopLat[own[0]!]!, network.stopLon[own[0]!]!, network.stopLat[board]!, network.stopLon[board]!);
          const apart = board !== own[0] && network.stopMode[board] === 'bus';
          found.push({ route: otherRoute, pattern: other, boardPosition: from, alightPosition: to, walkSeconds: apart ? Math.round(meters * WALK_SECONDS_PER_METER) : 0 });
        }
        break;
      }
    }
  }
  found.sort((a, b) => a.walkSeconds - b.walkSeconds);
  rides.set(key, found);
  return found;
}
