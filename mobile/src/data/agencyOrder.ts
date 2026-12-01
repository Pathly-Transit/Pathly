import { transitModeForAgency } from '../components/RouteBadge';
import type { RouteDetail } from './transit';

/**
 * The order Nearby lists agencies in (Settings -> Preferences), by the display name on their
 * routes: MTA's borough bus feeds all read "MTA Bus". Subway leads until the rider says otherwise.
 */
export const DEFAULT_AGENCY_ORDER = [
  'MTA Subway',
  'PATH',
  'MTA Bus',
  'LIRR',
  'Metro-North Railroad',
  'NICE Bus',
  'Suffolk County Transit',
  'NYC Ferry',
  'Staten Island Ferry',
] as const;

export type RankedAgency = (typeof DEFAULT_AGENCY_ORDER)[number];

/**
 * How far a line's stop can be and still be ranked ahead of closer lines: about a ten-minute walk,
 * or two miles to a commuter rail station. Without it a subway miles off would lead the bus outside.
 */
const RANKED_METERS = 800;
const RANKED_RAIL_METERS = 3_200;

/** A saved order with unknown and repeated names dropped, and agencies it doesn't list added in their default place. */
export function normalizeAgencyOrder(saved: unknown): RankedAgency[] {
  const order = Array.isArray(saved)
    ? [...new Set<unknown>(saved)].filter((name): name is RankedAgency => (DEFAULT_AGENCY_ORDER as readonly unknown[]).includes(name))
    : [];
  DEFAULT_AGENCY_ORDER.forEach((name, index) => {
    if (order.includes(name)) return;
    const before = DEFAULT_AGENCY_ORDER.slice(0, index).reverse().find((other) => order.includes(other));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, name);
  });
  return order;
}

/** The order with one agency moved up (-1) or down (1); unchanged at either end. */
export function moveAgency(order: readonly RankedAgency[], agency: RankedAgency, step: -1 | 1): RankedAgency[] {
  const next = [...order];
  const from = next.indexOf(agency);
  const to = from + step;
  if (from < 0 || to < 0 || to >= next.length) return next;
  next.splice(from, 1);
  next.splice(to, 0, agency);
  return next;
}

function closestMeters(route: RouteDetail): number {
  return Math.min(...(route.directions ?? []).map((direction) => direction.distanceMeters ?? Infinity));
}

/**
 * Nearby's lines, which arrive closest first, in the rider's agency order: those within reach by
 * agency (closest first within each), then the farther ones as they were.
 */
export function rankByAgency(routes: readonly RouteDetail[], order: readonly string[]): RouteDetail[] {
  const rank = (route: RouteDetail) => {
    const reach = transitModeForAgency(route.agency) === 'rail' ? RANKED_RAIL_METERS : RANKED_METERS;
    if (closestMeters(route) > reach) return order.length + 1;
    const index = order.indexOf(route.agency);
    return index < 0 ? order.length : index;
  };
  return routes
    .map((route) => ({ route, rank: rank(route) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ route }) => route);
}
