import { haversineMeters } from './geo';
import { metroNorthFare } from './metroNorthFares';
import { NJT_BUS_ONE_ZONE_CENTS, NJT_BUS_ONE_ZONE_REDUCED_CENTS, njtLightRail, njtRailAreaFinder, njtRailFare, type NjtRailStop } from './njTransitFares';
import { isMetroNorth, isNjTransit, isNycFerry, isPath, isStatenIslandFerry, isSuffolk, LIRR_AGENCY } from './tripAgencies';
import type { GtfsStop } from './gtfsFeed';
import type { FareEstimator, FareLine, TransitStep, TripFare, TripStop } from './tripPlanning';

/**
 * Fares for every itinerary Pathly plans, from the agencies' published fare rules.
 *
 * Sources, all effective January 4, 2026:
 *   - LIRR: MTA/Long Island Rail Road Station Fares fare chart (https://www.mta.info/document/194866):
 *     each station's zone, and zone-to-zone one-way peak and off-peak fares.
 *   - NYC Transit subway and local bus, NICE: $3.00 base fare, one free transfer within 2 hours
 *     (OMNY, including between NICE and NYC Transit); express bus $7.25.
 *   - Suffolk County Transit: $2.25, plus $0.25 once for a transfer ticket covering up to 2 more
 *     buses within 2 hours (Suffolk's GTFS fare_products.txt / fare_transfer_rules.txt), also
 *     onto NICE; NICE transfers are accepted on Suffolk buses.
 *   - NYC Ferry: $4.50 one way, $5.00 from October 19, 2026 (NYCEDC board vote, September 2026),
 *     its own ticket with no transfers to or from other systems.
 *   - Staten Island Ferry: free (NYC DOT).
 *   - Metro-North: the MTA's fare charts (metroNorthFares.ts).
 *   - NJ Transit: rail station-to-station, light rail and one-zone bus fares (njTransitFares.ts).
 *   - PATH: $3.25 from May 3, 2026, and $0.25 more on the first Sunday of January 2027, 2028 and 2029
 *     (Port Authority, Approved_Fare_Changes_PATH.pdf), its own fare with no transfers to or from others.
 *
 * Reduced fares (65+, disability, Medicare):
 *   - LIRR: the same chart's "One-Way Sr.Cit/Disabled/M'care" rows.
 *   - NYC Transit: $1.50 (MTA board, effective January 4, 2026). NICE: $1.50, half its base fare
 *     like the MTA's; NICE's own page wasn't current when this was written.
 *   - Suffolk: $0.75, plus the same $0.25 transfer ticket (GTFS fare_products.txt, WZ_RC_3).
 *   - NYC Ferry: $1.50 from October 19, 2026, for its discount program's members.
 *   - Metro-North: the same charts' "Senior/Disabled/Medicare" rows. PATH: $1.60 from May 4, 2026 (amNY),
 *     kept at half its single-ride fare; later years' aren't published yet, so they're worked out the
 *     same way (half, rounded down to a dime).
 *   - NYC express bus: sources disagree, so a trip using one has no reduced estimate.
 *
 * Student and low-income fares. A system with no published discount for the rider stays at its full fare:
 *   - K-12 student: free on NYC Transit subway, local bus and SIR with a Student OMNY card, up to 4 trips
 *     a day (MTA fare policy). NICE: $2.25 with a student pass, weekdays 6 AM to 7 PM (nicebus.com).
 *   - Student, K-12 or college: Suffolk $1.25, ages 14-22 with a student ID (sctbus.org).
 *   - Fair Fares (NYC low-income program): half the NYC Transit subway and local bus fare. Its express
 *     bus fare wasn't confirmed, so a trip using one has no estimate.
 */

const OMNY_AGENCIES = new Set(['MTA New York City Transit', 'Mta Bus Company', 'MTA Bus Company', 'MTA', 'Nassau Inter-County Express']);

export type FareRider = 'full' | 'reduced' | 'student' | 'college' | 'fairFares';

const OMNY_FARE_CENTS = 300;
const OMNY_REDUCED_CENTS = 150;
const NYC_FERRY_REDUCED_CENTS = 150;
const SUFFOLK_REDUCED_CENTS = 75;
const SUFFOLK_STUDENT_CENTS = 125;
const NICE_STUDENT_CENTS = 225;
/** NYC Ferry one-way: $4.50, then $5.00 from Sunday, October 19, 2026 (NYCEDC fare change). */
const NYC_FERRY_FARE_CHANGE = Date.parse('2026-10-19T04:00:00Z');
const nycFerryFareCents = (departsMs: number) => (departsMs >= NYC_FERRY_FARE_CHANGE ? 500 : 450);
/** PATH's single ride and reduced fare, latest first. */
const PATH_FARES: readonly { from: number; cents: number; reducedCents: number }[] = [
  { from: Date.parse('2029-01-07T05:00:00Z'), cents: 400, reducedCents: 200 },
  { from: Date.parse('2028-01-02T05:00:00Z'), cents: 375, reducedCents: 180 },
  { from: Date.parse('2027-01-03T05:00:00Z'), cents: 350, reducedCents: 170 },
  { from: 0, cents: 325, reducedCents: 160 },
];
const EXPRESS_BUS_FARE_CENTS = 725;
const SUFFOLK_FARE_CENTS = 225;
const SUFFOLK_TRANSFER_CENTS = 25;
const TRANSFER_WINDOW_MS = 2 * 60 * 60 * 1000;
// NYC express buses: X, BM, BxM, QM, and SIM routes.
const EXPRESS_BUS = /^(X|BM|BxM|QM|SIM)\d/i;
export const isExpressBus = (shortName: string | undefined) => EXPRESS_BUS.test(shortName ?? '');
/** Subway trains boarded this near where the rider got off the last one: a change inside the station. */
const SUBWAY_CHANGE_METERS = 300;

const LIRR_ZONES = [1, 3, 4, 7, 9, 10, 12, 14] as const;
type LirrZone = (typeof LIRR_ZONES)[number];

/** One-way fares in cents, [from zone][to zone], in LIRR_ZONES order (fare chart rows "One-Way Peak"/"Off-Peak"). */
const LIRR_PEAK: Record<LirrZone, number[]> = {
  1: [725, 725, 1350, 1525, 1825, 2150, 2550, 3300],
  3: [725, 600, 900, 1075, 1325, 1650, 2200, 2825],
  4: [1350, 900, 375, 375, 650, 825, 1225, 1950],
  7: [1525, 1075, 375, 375, 375, 650, 1075, 1800],
  9: [1825, 1325, 650, 375, 375, 375, 825, 1475],
  10: [2150, 1650, 825, 650, 375, 375, 375, 1050],
  12: [2550, 2200, 1225, 1075, 825, 375, 375, 725],
  14: [3300, 2825, 1950, 1800, 1475, 1050, 725, 375],
};
const LIRR_OFF_PEAK: Record<LirrZone, number[]> = {
  1: [525, 525, 1000, 1125, 1350, 1600, 1875, 2450],
  3: [525, 450, 675, 800, 975, 1225, 1625, 2100],
  4: [1000, 675, 375, 375, 650, 825, 1225, 1950],
  7: [1125, 800, 375, 375, 375, 650, 1075, 1800],
  9: [1350, 975, 650, 375, 375, 375, 825, 1475],
  10: [1600, 1225, 825, 650, 375, 375, 375, 1050],
  12: [1875, 1625, 1225, 1075, 825, 375, 375, 725],
  14: [2450, 2100, 1950, 1800, 1475, 1050, 725, 375],
};

const LIRR_REDUCED: Record<LirrZone, number[]> = {
  1: [350, 350, 675, 750, 900, 1075, 1275, 1650],
  3: [350, 300, 450, 525, 650, 825, 1100, 1400],
  4: [675, 450, 175, 175, 325, 400, 600, 975],
  7: [750, 525, 175, 175, 175, 325, 525, 900],
  9: [900, 650, 325, 175, 175, 175, 400, 725],
  10: [1075, 825, 400, 325, 175, 175, 175, 525],
  12: [1275, 1100, 600, 525, 400, 175, 175, 350],
  14: [1650, 1400, 975, 900, 725, 525, 350, 175],
};

/** Each station's fare zone (fare chart "LIRR Stations and Fare Zones"), by GTFS stop name. */
const LIRR_STATION_ZONES: Record<string, LirrZone> = Object.fromEntries(
  ([
    [1, ['Penn Station', 'Grand Central', 'Atlantic Terminal', 'Hunterspoint Avenue', 'Long Island City', 'Nostrand Avenue', 'East New York', 'Woodside', 'Forest Hills', 'Kew Gardens', 'Mets-Willets Point']],
    [3, ['Jamaica', 'Locust Manor', 'Laurelton', 'Rosedale', 'St. Albans', 'Hollis', 'Queens Village', 'Flushing Main Street', 'Murray Hill', 'Broadway', 'Auburndale', 'Bayside', 'Douglaston', 'Little Neck']],
    [4, ['Gibson', 'Hewlett', 'Woodmere', 'Cedarhurst', 'Lawrence', 'Inwood', 'Far Rockaway', 'Lynbrook', 'Valley Stream', 'Westwood', 'Malverne', 'Lakeview', 'Hempstead Gardens', 'West Hempstead', 'Belmont Park', 'Elmont-UBS Arena', 'Bellerose', 'Stewart Manor', 'Floral Park', 'Nassau Boulevard', 'New Hyde Park', 'Garden City', 'Country Life Press', 'Merillon Avenue', 'Hempstead', 'Mineola', 'East Williston', 'Great Neck', 'Manhasset', 'Plandome', 'Port Washington']],
    [7, ['Centre Avenue', 'East Rockaway', 'Oceanside', 'Island Park', 'Long Beach', 'Rockville Centre', 'Baldwin', 'Freeport', 'Merrick', 'Bellmore', 'Wantagh', 'Seaford', 'Massapequa', 'Massapequa Park', 'Carle Place', 'Westbury', 'Hicksville', 'Bethpage', 'Farmingdale', 'Syosset', 'Albertson', 'Roslyn', 'Greenvale', 'Glen Head', 'Sea Cliff', 'Glen Street', 'Glen Cove', 'Locust Valley', 'Oyster Bay']],
    [9, ['Amityville', 'Copiague', 'Lindenhurst', 'Babylon', 'Pinelawn', 'Wyandanch', 'Deer Park', 'Cold Spring Harbor', 'Huntington', 'Greenlawn', 'Northport']],
    [10, ['Bay Shore', 'Islip', 'Great River', 'Oakdale', 'Sayville', 'Patchogue', 'Brentwood', 'Central Islip', 'Ronkonkoma', 'Medford', 'Kings Park', 'Smithtown', 'St. James', 'Stony Brook', 'Port Jefferson']],
    [12, ['Bellport', 'Mastic-Shirley', 'Speonk', 'Yaphank-BNL']],
    [14, ['Westhampton', 'Hampton Bays', 'Southampton', 'Bridgehampton', 'East Hampton', 'Amagansett', 'Montauk', 'Riverhead', 'Mattituck', 'Southold', 'Greenport']],
  ] as [LirrZone, string[]][]).flatMap(([zone, names]) => names.map((name) => [name, zone])),
);

/** An LIRR station's fare zone, by its GTFS name; undefined for any other stop. */
export const lirrZoneOf = (stationName: string): number | undefined => LIRR_STATION_ZONES[stationName];

/** Google's stop for an LIRR leg is matched to the nearest LIRR station; names differ between the two. */
const MAX_STATION_MATCH_METERS = 400;

const nyWeekdayHour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23' });

/**
 * LIRR peak: weekday trains in the morning (6–10 AM) and evening (4–8 PM) rush, by departure
 * time in New York. The same approximation the app's lirrFares.ts uses; the real rule is about
 * trains arriving at or leaving NYC terminals in those windows.
 */
export function isLirrPeak(iso: string): boolean {
  const parts = Object.fromEntries(nyWeekdayHour.formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun') return false;
  const hour = Number(parts.hour);
  return (hour >= 6 && hour < 10) || (hour >= 16 && hour < 20);
}

/** NICE's student pass hours: weekdays, 6 AM to 7 PM in New York. */
function inNiceStudentHours(iso: string): boolean {
  const parts = Object.fromEntries(nyWeekdayHour.formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  const hour = Number(parts.hour);
  return parts.weekday !== 'Sat' && parts.weekday !== 'Sun' && hour >= 6 && hour < 19;
}

export function lirrFareCents(fromZone: LirrZone, toZone: LirrZone, peak: boolean): number {
  return (peak ? LIRR_PEAK : LIRR_OFF_PEAK)[fromZone][LIRR_ZONES.indexOf(toZone)]!;
}

export function lirrReducedFareCents(fromZone: LirrZone, toZone: LirrZone): number {
  return LIRR_REDUCED[fromZone][LIRR_ZONES.indexOf(toZone)]!;
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** "MTA 7 train", "NICE n6 bus": a paid or transfer ride in a fare's explanation. */
function fareLineLabel(step: TransitStep, system: string): string {
  const name = step.line.shortName ?? step.line.name;
  return step.mode === 'subway' ? `${system} ${name} train` : step.mode === 'bus' ? `${system} ${name} bus` : `${system} ${name}`;
}

/**
 * Builds the estimator over the LIRR stations (GTFS stops), for matching Google's stops to zones, and
 * NJ Transit's rail stops, for matching stations to their fares.
 */
export function createFareEstimator(lirrStops: Iterable<Pick<GtfsStop, 'name' | 'lat' | 'lon'>>, njtRailStops: Iterable<NjtRailStop> = []): FareEstimator {
  const njtAreaOf = njtRailAreaFinder(njtRailStops);
  const stations = [...lirrStops].filter((stop) => LIRR_STATION_ZONES[stop.name] !== undefined);
  const zoneAt = (location: { lat: number; lng: number }): LirrZone | undefined => {
    let best: { zone: LirrZone; meters: number } | undefined;
    for (const station of stations) {
      const meters = haversineMeters(location.lat, location.lng, station.lat, station.lon);
      if (meters <= MAX_STATION_MATCH_METERS && (!best || meters < best.meters)) best = { zone: LIRR_STATION_ZONES[station.name]!, meters };
    }
    return best?.zone;
  };

  return (steps: readonly TransitStep[], _departureTime?: string, rider: FareRider = 'full'): TripFare | undefined => {
    const reduced = rider === 'reduced';
    const k12 = rider === 'student';
    const fairFares = rider === 'fairFares';
    // Said on a line that stays at its full price, so a discount rider doesn't think it was forgotten.
    const noDiscount = (note: string) => (rider === 'full' || reduced ? note : `No discount for this fare type. ${note}`);
    let cents = 0;
    // A ride priced at its least (an NJ Transit bus, by zone): the total is "from" that.
    let atLeast = false;
    const lines: FareLine[] = [];
    const addLine = (label: string, lineCents: number, note?: string) => {
      lines.push({ label, text: dollars(lineCents), ...(note ? { note } : {}) });
    };
    const reducedNote = (note: string) => (reduced ? `Reduced fare. ${note}` : noDiscount(note));
    // The latest paid bus/subway fare's transfer: which system issued it, until when, how many left.
    // Suffolk's $0.25 buys one transfer ticket that covers both of its transfers.
    let transfer: { system: 'omny' | 'suffolk'; expiresMs: number; remaining: number; ticketBought?: boolean } | null = null;
    const useSuffolkTransfer = (label: string) => {
      const first = !transfer!.ticketBought;
      if (first) cents += SUFFOLK_TRANSFER_CENTS;
      addLine(label, first ? SUFFOLK_TRANSFER_CENTS : 0, first ? 'Suffolk transfer ticket' : 'Covered by your transfer ticket');
      transfer!.ticketBought = true;
      transfer!.remaining -= 1;
    };

    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index]!;
      const departsMs = Date.parse(step.from.time);
      const transferValid = transfer && transfer.remaining > 0 && departsMs <= transfer.expiresMs;

      if (step.agency.name === LIRR_AGENCY) {
        // A change of trains (at Jamaica, say) is still one station-to-station ticket.
        let last = index;
        while (steps[last + 1]?.agency.name === LIRR_AGENCY) last += 1;
        const fromZone = zoneAt(step.from.location);
        const toZone = zoneAt(steps[last]!.to.location);
        if (fromZone === undefined || toZone === undefined) return undefined;
        const peak = isLirrPeak(step.from.time);
        const lirrCents = reduced ? lirrReducedFareCents(fromZone, toZone) : lirrFareCents(fromZone, toZone, peak);
        cents += lirrCents;
        addLine(`LIRR, ${step.from.name} to ${steps[last]!.to.name}`, lirrCents, noDiscount(`Zone ${fromZone} to zone ${toZone}, ${reduced ? 'reduced' : peak ? 'peak' : 'off-peak'}`));
        index = last;
        continue;
      }

      if (isMetroNorth(step.agency.name)) {
        // A change of trains (at Stamford, say) is still one station-to-station ticket.
        let last = index;
        while (steps[last + 1] && isMetroNorth(steps[last + 1]!.agency.name)) last += 1;
        const { to } = steps[last]!;
        const fare = metroNorthFare({ from: step.from.name, to: to.name, departs: step.from.time, arrives: to.time, reduced });
        if (!fare) return undefined;
        cents += fare.cents;
        const note = fare.kind === 'peak' ? 'Peak fare' : fare.kind === 'off-peak' ? 'Off-peak fare' : 'One-way fare';
        addLine(`Metro-North, ${step.from.name.trim()} to ${to.name.trim()}`, fare.cents, reduced ? 'Reduced fare' : noDiscount(note));
        index = last;
        continue;
      }

      if (isPath(step.agency.name)) {
        // Changing PATH trains inside its stations is one fare.
        while (steps[index + 1] && isPath(steps[index + 1]!.agency.name)) index += 1;
        const fare = PATH_FARES.find(({ from }) => departsMs >= from)!;
        const pathCents = reduced ? fare.reducedCents : fare.cents;
        cents += pathCents;
        addLine('PATH', pathCents, reducedNote('Its own fare, with no transfers to other systems'));
        continue;
      }

      if (OMNY_AGENCIES.has(step.agency.name)) {
        const express = step.mode === 'bus' && EXPRESS_BUS.test(step.line.shortName ?? '');
        const nice = step.agency.name === 'Nassau Inter-County Express';
        const label = fareLineLabel(step, nice ? 'NICE' : 'MTA');
        // A free ride issues no transfer to pass on.
        if (k12 && !nice && !express) {
          addLine(label, 0, 'With a Student OMNY card, up to 4 free trips a day');
          continue;
        }
        // Changing trains inside the subway is part of the same ride, however often, and keeps its transfer.
        const previous = steps[index - 1];
        if (step.mode === 'subway' && previous?.mode === 'subway' && previous.agency.name === step.agency.name
          && haversineMeters(previous.to.location.lat, previous.to.location.lng, step.from.location.lat, step.from.location.lng) <= SUBWAY_CHANGE_METERS) {
          addLine(label, 0, 'Free transfer between trains');
          continue;
        }
        if (transferValid && transfer!.system === 'omny' && !express) {
          transfer!.remaining -= 1;
          addLine(label, 0, 'Free transfer within 2 hours');
        } else if (transferValid && transfer!.system === 'suffolk' && !express) {
          useSuffolkTransfer(label);
        } else {
          const halfFare = reduced || (fairFares && !nice);
          if (halfFare && express) return undefined;
          const niceStudent = k12 && nice && inNiceStudentHours(step.from.time);
          const omnyCents = halfFare ? OMNY_REDUCED_CENTS : niceStudent ? NICE_STUDENT_CENTS : express ? EXPRESS_BUS_FARE_CENTS : OMNY_FARE_CENTS;
          const transferNote = 'Includes one free transfer within 2 hours';
          cents += omnyCents;
          addLine(label, omnyCents, express ? noDiscount('Express bus fare') : fairFares && !nice ? `Fair Fares. ${transferNote}` : niceStudent ? `With a NICE student pass. ${transferNote}` : reducedNote(transferNote));
          transfer = { system: 'omny', expiresMs: departsMs + TRANSFER_WINDOW_MS, remaining: 1 };
        }
        continue;
      }

      if (isSuffolk(step.agency.name)) {
        const label = fareLineLabel(step, 'Suffolk');
        if (transferValid && transfer!.system === 'suffolk') {
          useSuffolkTransfer(label);
        } else if (transferValid && transfer!.system === 'omny') {
          // NICE (OMNY) transfers are accepted on Suffolk buses.
          transfer!.remaining -= 1;
          addLine(label, 0, 'Free transfer within 2 hours');
        } else {
          const suffolkStudent = k12 || rider === 'college';
          const suffolkCents = reduced ? SUFFOLK_REDUCED_CENTS : suffolkStudent ? SUFFOLK_STUDENT_CENTS : SUFFOLK_FARE_CENTS;
          cents += suffolkCents;
          addLine(label, suffolkCents, suffolkStudent ? 'Ages 14-22 with a student ID. A $0.25 transfer ticket covers up to 2 more buses' : reducedNote('A $0.25 transfer ticket covers up to 2 more buses'));
          transfer = { system: 'suffolk', expiresMs: departsMs + TRANSFER_WINDOW_MS, remaining: 2 };
        }
        continue;
      }

      if (isNjTransit(step.agency.name)) {
        const light = njtLightRail(step);
        if (light) {
          const lightCents = reduced ? light.reducedCents : light.cents;
          cents += lightCents;
          addLine(light.name, lightCents, reducedNote('One fare a ride'));
          continue;
        }
        if (step.mode === 'rail') {
          // A change of trains (at Secaucus, say) is one ticket through, when NJ Transit sells one;
          // else each train's own.
          let last = index;
          while (steps[last + 1]?.mode === 'rail' && isNjTransit(steps[last + 1]!.agency.name) && !njtLightRail(steps[last + 1]!)) last += 1;
          const tickets: { from: TransitStep; to: TransitStep }[] = [];
          const through = njtThrough(step.from, steps[last]!.to);
          if (through) tickets.push({ from: step, to: steps[last]! });
          else for (let leg = index; leg <= last; leg += 1) tickets.push({ from: steps[leg]!, to: steps[leg]! });
          for (const ticket of tickets) {
            const fare = njtThrough(ticket.from.from, ticket.to.to);
            if (!fare) return undefined;
            const railCents = reduced ? fare.reducedCents : fare.cents;
            if (railCents === null) return undefined;
            cents += railCents;
            addLine(`NJ Transit, ${ticket.from.from.name.trim()} to ${ticket.to.to.name.trim()}`, railCents, reduced ? 'Reduced fare' : noDiscount('One-way fare'));
          }
          index = last;
          continue;
        }
        if (step.mode === 'bus') {
          const busCents = reduced ? NJT_BUS_ONE_ZONE_REDUCED_CENTS : NJT_BUS_ONE_ZONE_CENTS;
          cents += busCents;
          atLeast = true;
          lines.push({ label: fareLineLabel(step, 'NJ Transit'), text: `From ${dollars(busCents)}`, note: reducedNote('One zone. Longer rides cost more for each zone') });
          continue;
        }
        return undefined;
      }

      // Free, and it doesn't use up a transfer either.
      if (isStatenIslandFerry(step)) {
        addLine('Staten Island Ferry', 0, 'Always free');
        continue;
      }

      if (isNycFerry(step.agency.name)) {
        // Its own ticket: no OMNY or Suffolk transfer applies in either direction.
        const ferryCents = reduced ? NYC_FERRY_REDUCED_CENTS : nycFerryFareCents(departsMs);
        cents += ferryCents;
        addLine('NYC Ferry', ferryCents, reducedNote('Its own ticket, with no transfers to other systems'));
        continue;
      }

      // An agency without a fare the app knows: no honest estimate.
      return undefined;
    }
    return { text: atLeast ? `From ${dollars(cents)}` : dollars(cents), cents, currency: 'USD', estimated: true, lines };
  };

  /** The one-way NJ Transit rail fare between two stations, or null when either has none or no through ticket. */
  function njtThrough(from: TripStop, to: TripStop) {
    const [fromArea, toArea] = [njtAreaOf(from), njtAreaOf(to)];
    return fromArea === undefined || toArea === undefined ? null : njtRailFare(fromArea, toArea);
  }
}
