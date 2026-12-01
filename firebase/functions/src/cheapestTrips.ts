import { isExpressBus, lirrZoneOf } from './tripFares';
import type { TransitNetwork } from './transitNetwork';
import type { Journey } from './transitRouter';

/**
 * What the Cheapest search looks for. The router finds the fastest trips, which mostly aren't the
 * cheapest, so it's asked again without the systems that charge their own fare on top, and over
 * cheaper stretches of the LIRR, and the trips found are chosen by fare rather than time.
 */

/** Systems charging a fare of their own, with no transfers to or from the $3 ones. */
export type PremiumSystem = 'lirr' | 'metronorth' | 'path' | 'nycferry' | 'express';
export const PREMIUM_SYSTEMS: readonly PremiumSystem[] = ['lirr', 'metronorth', 'path', 'nycferry', 'express'];

/** Each premium system's lines in the network. */
export function premiumRoutes(network: TransitNetwork): Record<PremiumSystem, number[]> {
  const found: Record<PremiumSystem, number[]> = { lirr: [], metronorth: [], path: [], nycferry: [], express: [] };
  network.routes.forEach((route, index) => {
    const { agencyId } = route;
    if (agencyId === 'lirr' || agencyId === 'metronorth' || agencyId === 'path' || agencyId === 'nycferry') found[agencyId].push(index);
    else if (route.mode === 'bus' && isExpressBus(route.shortName)) found.express.push(index);
  });
  return found;
}

/** The LIRR's stations in these fare zones, as network stops. */
function lirrStopsIn(network: TransitNetwork, inZone: (zone: number) => boolean): Set<number> {
  const stops = new Set<number>();
  for (let stop = 0; stop < network.stopCount; stop += 1) {
    if (network.agencyOfStop(stop) !== 'lirr') continue;
    const zone = lirrZoneOf(network.stopName(stop));
    if (zone !== undefined && inZone(zone)) stops.add(stop);
  }
  return stops;
}

const lirrCutsCache = new WeakMap<TransitNetwork, Set<number>[]>();
/**
 * Stations to stay off so an LIRR ride crosses fewer fare zones, the rest of the trip going by bus
 * or subway: the city's (off at Jamaica, or before the city), the far ones (a bus to a nearer
 * zone first), and both.
 */
export function lirrZoneCuts(network: TransitNetwork): Set<number>[] {
  let cuts = lirrCutsCache.get(network);
  if (!cuts) {
    cuts = [(zone: number) => zone === 1, (zone: number) => zone <= 3, (zone: number) => zone >= 9, (zone: number) => zone <= 3 || zone >= 9]
      .map((inZone) => lirrStopsIn(network, inZone)).filter((stops) => stops.size > 0);
    lirrCutsCache.set(network, cuts);
  }
  return cuts;
}

/** A dearer trip must be at least this much sooner than a cheaper one to be offered beside it. */
const MIN_SOONER_SECONDS = 3 * 60;
/** Trips offered at the lowest fare, and at each higher one. */
const MAX_LOWEST = 4;
const MAX_HIGHER = 2;

/**
 * The trips worth offering to a rider looking for the lowest fare, cheapest first: the best at the
 * lowest fare, then at each higher fare only those that get there sooner than any cheaper trip.
 * `choose` picks the trips worth offering at one fare. Trips with no known fare are left out.
 */
export function chooseCheapest(
  journeys: readonly Journey[],
  arriveBy: boolean,
  centsOf: (journey: Journey) => number | null,
  choose: (journeys: readonly Journey[]) => Journey[],
  max: number,
): Journey[] {
  const byFare = new Map<number, Journey[]>();
  for (const journey of journeys) {
    const cents = centsOf(journey);
    if (cents === null) continue;
    byFare.set(cents, [...(byFare.get(cents) ?? []), journey]);
  }
  // Seconds in the direction that's better: arriving earlier, or leaving later.
  const better = (journey: Journey) => (arriveBy ? journey.departs : -journey.arrives);
  const offered: Journey[] = [];
  let best = -Infinity;
  for (const cents of [...byFare.keys()].sort((a, b) => a - b)) {
    if (offered.length >= max) break;
    const sooner = choose(byFare.get(cents)!).filter((journey) => better(journey) >= best + MIN_SOONER_SECONDS);
    if (sooner.length === 0) continue;
    offered.push(...sooner.slice(0, Math.min(offered.length === 0 ? MAX_LOWEST : MAX_HIGHER, max - offered.length)));
    best = Math.max(best, ...sooner.map(better));
  }
  return offered;
}
