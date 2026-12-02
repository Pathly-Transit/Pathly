import type { LiveSource } from './transit';
import SIGNS from './subwaySigns.json';

/**
 * What the signs over a subway platform call its direction ("Downtown & Brooklyn"), from the MTA's
 * own Stations.csv (April 2024, the last edition before its names became a generic "Outbound"):
 * each station's [north, south]. Empty where no trains leave that way. Other agencies publish no
 * such names, so their directions go by the last stop alone.
 */
const signs = SIGNS as unknown as Readonly<Record<string, readonly [string, string]>>;

/**
 * From Essex St to Marcy Av and on to Myrtle Av, the M runs against the J's platforms: its trains to
 * Forest Hills (N) leave from the ones signed for Manhattan.
 */
const M_REVERSED = new Set(['M11', 'M12', 'M13', 'M14', 'M16', 'M18']);
/** Stations whose sign names each line's way, as that line's own part of it. */
const LINE_SIGNS: Readonly<Record<string, readonly [string, string]>> = {
  'M:M18': ['Uptown', 'Brooklyn'],
  'J:M18': ['Brooklyn', 'Broad St'],
  'Z:M18': ['Brooklyn', 'Broad St'],
  'A:A42': ['Manhattan', 'Euclid Av'],
  'C:A42': ['Manhattan', 'Euclid Av'],
  'G:A42': ['Queens - Court Sq', 'Church Av'],
};

/** The platform sign for a subway direction, by the platform it leaves from ("127S"); null when there's none to show. */
export function directionSign(source: Pick<LiveSource, 'agencyId' | 'routeId'> | undefined, stopId: string | undefined): string | null {
  if (source?.agencyId !== 'subway' || !stopId) return null;
  const platform = /^(.+)([NS])$/.exec(stopId);
  if (!platform) return null;
  const station = platform[1]!;
  const side = platform[2] === 'N' ? 0 : 1;
  const own = LINE_SIGNS[`${source.routeId}:${station}`];
  if (own) return own[side];
  const sign = signs[station];
  if (!sign) return null;
  const reversed = source.routeId === 'M' && M_REVERSED.has(station);
  return sign[reversed ? 1 - side : side] || null;
}
