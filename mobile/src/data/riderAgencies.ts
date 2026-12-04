import type { RankedAgency } from './agencyOrder';
import type { LiveSource } from './transit';

type AgencyId = LiveSource['agencyId'];

/**
 * The agencies a rider picks as the ones they take most (onboarding, then Settings -> Preferences),
 * as riders name them: one "MTA" for its subway and buses. Picked agencies lead Nearby's order, the
 * Layers sheet and line search everywhere in the app.
 */
export const RIDER_AGENCIES = [
  { id: 'mta', label: 'MTA', ranked: ['MTA Subway', 'MTA Bus'], agencyIds: ['subway', 'bx', 'bk', 'mn', 'qn', 'si', 'busco'] },
  { id: 'lirr', label: 'LIRR', ranked: ['LIRR'], agencyIds: ['lirr'] },
  { id: 'metronorth', label: 'Metro-North', ranked: ['Metro-North Railroad'], agencyIds: ['metronorth'] },
  { id: 'path', label: 'PATH', ranked: ['PATH'], agencyIds: ['path'] },
  { id: 'njt', label: 'NJ Transit', ranked: ['NJ Transit Rail', 'NJ Transit Bus'], agencyIds: ['njtrail', 'njtbus'] },
  { id: 'nice', label: 'NICE Bus', ranked: ['NICE Bus'], agencyIds: ['nice'] },
  { id: 'suffolk', label: 'Suffolk Transit', ranked: ['Suffolk County Transit'], agencyIds: ['suffolk'] },
  { id: 'nycferry', label: 'NYC Ferry', ranked: ['NYC Ferry'], agencyIds: ['nycferry'] },
  { id: 'siferry', label: 'Staten Island Ferry', ranked: ['Staten Island Ferry'], agencyIds: ['siferry'] },
] as const satisfies readonly { id: string; label: string; ranked: readonly RankedAgency[]; agencyIds: readonly AgencyId[] }[];

export type RiderAgencyId = (typeof RIDER_AGENCIES)[number]['id'];

/** A saved list with unknown and repeated ids dropped, in the list's own order. */
export function normalizeRiderAgencies(saved: unknown): RiderAgencyId[] {
  if (!Array.isArray(saved)) return [];
  return RIDER_AGENCIES.map((agency) => agency.id).filter((id) => saved.includes(id));
}

/** The feed agency ids of the rider's picks. */
export function pickedAgencyIds(picked: readonly RiderAgencyId[]): Set<AgencyId> {
  return new Set(RIDER_AGENCIES.filter((agency) => picked.includes(agency.id)).flatMap((agency) => agency.agencyIds as readonly AgencyId[]));
}

/** Whether a line of this feed agency is one the rider picked. */
export function isPickedAgency(picked: readonly RiderAgencyId[], agencyId: string): boolean {
  return pickedAgencyIds(picked).has(agencyId as AgencyId);
}

/** An agency order with the rider's picks moved to the front, each keeping its place among the others. */
export function orderWithPicks(order: readonly RankedAgency[], picked: readonly RiderAgencyId[]): RankedAgency[] {
  const names = new Set<RankedAgency>(RIDER_AGENCIES.filter((agency) => picked.includes(agency.id)).flatMap((agency) => agency.ranked));
  return [...order.filter((name) => names.has(name)), ...order.filter((name) => !names.has(name))];
}
