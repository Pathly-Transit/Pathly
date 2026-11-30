/**
 * Metro-North Railroad one-way fares, in cents, from the MTA's published charts:
 *   - Hudson and Harlem lines, to and from Manhattan (https://www.mta.info/document/194931) and between
 *     other stations (https://www.mta.info/document/194936), effective January 4, 2026.
 *   - New Haven Line and its branches, to and from Manhattan (https://www.mta.info/document/210536) and
 *     between other stations (https://www.mta.info/document/210531), effective July 1, 2026 (New York
 *     stations to and from Manhattan: January 4, 2026).
 * Stations are named as in Metro-North's stops.txt. Fares between two lines by way of Harlem-125 St
 * aren't in these charts, so those have no fare here.
 */

type Line = 'hudson' | 'harlem' | 'newHaven';
type Place = { line: Line | null; zone: number };

const MANHATTAN = 1;
const ZONES: readonly (readonly [Line, number, readonly string[]])[] = [
  ['hudson', 2, ['Yankees-E 153 St', 'Morris Heights', 'University Heights', 'Marble Hill', 'Spuyten Duyvil', 'Riverdale']],
  ['hudson', 3, ['Ludlow', 'Yonkers', 'Glenwood', 'Greystone']],
  ['hudson', 4, ['Hastings-on-Hudson', 'Dobbs Ferry', 'Ardsley-on-Hudson', 'Irvington']],
  ['hudson', 5, ['Tarrytown', 'Philipse Manor', 'Scarborough', 'Ossining', 'Croton-Harmon']],
  ['hudson', 6, ['Cortlandt', 'Peekskill']],
  ['hudson', 7, ['Manitou', 'Garrison', 'Cold Spring', 'Breakneck Ridge']],
  ['hudson', 8, ['Beacon', 'New Hamburg']],
  ['hudson', 9, ['Poughkeepsie']],
  ['harlem', 2, ['Melrose', 'Tremont', 'Fordham', 'Botanical Garden', 'Williams Bridge', 'Woodlawn', 'Wakefield']],
  ['harlem', 3, ['Mt Vernon West', 'Fleetwood', 'Bronxville', 'Tuckahoe', 'Crestwood']],
  ['harlem', 4, ['Scarsdale', 'Hartsdale', 'White Plains', 'North White Plains']],
  ['harlem', 5, ['Valhalla', 'Mt Pleasant', 'Hawthorne', 'Pleasantville', 'Chappaqua']],
  ['harlem', 6, ['Mt Kisco', 'Bedford Hills', 'Katonah', 'Goldens Bridge']],
  ['harlem', 7, ["Purdy's", 'Croton Falls', 'Brewster', 'Southeast']],
  ['harlem', 8, ['Patterson', 'Pawling', 'Appalachian Trail']],
  ['harlem', 9, ['Harlem Valley-Wingdale', 'Dover Plains']],
  ['harlem', 10, ['Tenmile River', 'Wassaic']],
  ['newHaven', 11, ['Fordham']],
  ['newHaven', 12, ['Mt Vernon East', 'Pelham', 'New Rochelle']],
  ['newHaven', 13, ['Larchmont', 'Mamaroneck', 'Harrison']],
  ['newHaven', 14, ['Rye', 'Port Chester']],
  ['newHaven', 15, ['Greenwich', 'Cos Cob', 'Riverside', 'Old Greenwich']],
  ['newHaven', 16, ['Stamford', 'Noroton Heights', 'Darien', 'Rowayton']],
  ['newHaven', 17, ['South Norwalk', 'East Norwalk']],
  ['newHaven', 18, ['Westport', "Green's Farms", 'Southport', 'Fairfield', 'Fairfield-Black Rock']],
  ['newHaven', 19, ['Bridgeport']],
  ['newHaven', 20, ['Stratford', 'Milford']],
  ['newHaven', 21, ['West Haven', 'New Haven', 'New Haven-State St']],
  ['newHaven', 31, ['Glenbrook', 'Springdale', 'Talmadge Hill', 'New Canaan']],
  ['newHaven', 41, ['Merritt 7', 'Wilton', 'Cannondale']],
  ['newHaven', 42, ['Branchville', 'Redding', 'Bethel', 'Danbury']],
  ['newHaven', 51, ['Derby-Shelton', 'Ansonia', 'Seymour', 'Beacon Falls', 'Naugatuck', 'Waterbury']],
];

/** To or from Grand Central or Harlem-125 St, by zone: [peak, off-peak, reduced]. */
const TO_MANHATTAN: Record<number, readonly [number, number, number]> = {
  1: [725, 525, 350],
  2: [725, 525, 350],
  3: [1250, 925, 625],
  4: [1375, 1025, 675],
  5: [1600, 1175, 800],
  6: [1900, 1400, 950],
  7: [2175, 1600, 1075],
  8: [2500, 1850, 1250],
  9: [2825, 2100, 1400],
  10: [2975, 2200, 1475],
  11: [725, 525, 350],
  12: [1225, 900, 600],
  13: [1375, 1025, 675],
  14: [1500, 1100, 750],
  15: [1600, 1175, 800],
  16: [1775, 1325, 875],
  17: [1900, 1400, 950],
  18: [2075, 1525, 1025],
  19: [2275, 1675, 1125],
  20: [2425, 1800, 1200],
  21: [2725, 2025, 1350],
  31: [1775, 1325, 875],
  41: [1975, 1450, 975],
  42: [2075, 1525, 1025],
  51: [2425, 1800, 1200],
};

/** Between other Hudson Line stations, or other Harlem Line ones. */
const EAST_ZONES = [2, 3, 4, 5, 6, 7, 8, 9, 10];
const EAST: readonly (readonly number[])[] = [
  [350, 350, 450, 625, 875, 1250, 1575, 1825, 1950],
  [350, 350, 350, 550, 800, 975, 1425, 1675, 1725],
  [450, 350, 350, 350, 650, 850, 1250, 1500, 1575],
  [625, 550, 350, 350, 350, 725, 900, 1300, 1400],
  [875, 800, 650, 350, 350, 350, 725, 900, 1075],
  [1250, 975, 850, 725, 350, 350, 450, 700, 800],
  [1575, 1425, 1250, 900, 725, 450, 350, 450, 500],
  [1825, 1675, 1500, 1300, 900, 700, 450, 350, 350],
  [1950, 1725, 1575, 1400, 1075, 800, 500, 350, 350],
];
const EAST_REDUCED: readonly (readonly number[])[] = [
  [175, 175, 225, 300, 425, 625, 775, 900, 975],
  [175, 175, 175, 275, 400, 475, 700, 825, 850],
  [225, 175, 175, 175, 325, 425, 625, 750, 775],
  [300, 275, 175, 175, 175, 350, 450, 650, 700],
  [425, 400, 325, 175, 175, 175, 350, 450, 525],
  [625, 475, 425, 350, 175, 175, 225, 350, 400],
  [775, 700, 625, 450, 350, 225, 175, 225, 250],
  [900, 825, 750, 650, 450, 350, 225, 175, 175],
  [975, 850, 775, 700, 525, 400, 250, 175, 175],
];

/** Between other New Haven Line and branch stations; 0 where the chart has no fare (one-station zones). */
const NEW_HAVEN_ZONES = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 31, 41, 42, 51];
const NEW_HAVEN: readonly (readonly number[])[] = [
  [0, 350, 450, 575, 600, 725, 850, 1025, 1200, 1350, 1650, 725, 900, 1175, 1450],
  [350, 350, 350, 425, 575, 725, 850, 1025, 1200, 1350, 1650, 725, 900, 1025, 1375],
  [450, 350, 350, 425, 450, 600, 725, 875, 1050, 1200, 1500, 600, 750, 900, 1300],
  [575, 425, 425, 350, 425, 575, 700, 850, 1000, 1150, 1450, 575, 725, 850, 1225],
  [600, 575, 450, 425, 350, 350, 425, 550, 725, 875, 1175, 350, 475, 700, 925],
  [725, 725, 600, 575, 350, 350, 350, 350, 550, 700, 950, 350, 425, 575, 775],
  [850, 850, 725, 700, 425, 350, 350, 350, 450, 550, 850, 425, 350, 425, 725],
  [1025, 1025, 875, 850, 550, 350, 350, 350, 350, 425, 650, 550, 425, 600, 600],
  [1200, 1200, 1050, 1000, 725, 550, 450, 350, 0, 350, 450, 700, 550, 725, 350],
  [1350, 1350, 1200, 1150, 875, 700, 550, 425, 350, 350, 425, 750, 600, 750, 350],
  [1650, 1650, 1500, 1450, 1175, 950, 850, 650, 450, 425, 350, 1025, 850, 1050, 725],
  [725, 725, 600, 575, 350, 350, 425, 550, 700, 750, 1025, 350, 550, 700, 925],
  [900, 900, 750, 725, 475, 425, 350, 425, 550, 600, 850, 550, 325, 325, 850],
  [1175, 1025, 900, 850, 700, 575, 425, 600, 725, 750, 1050, 700, 325, 325, 1050],
  [1450, 1375, 1300, 1225, 925, 775, 725, 600, 350, 350, 725, 925, 850, 1050, 325],
];
const NEW_HAVEN_REDUCED: readonly (readonly number[])[] = [
  [0, 175, 225, 275, 300, 350, 425, 500, 600, 675, 825, 350, 450, 575, 725],
  [175, 175, 175, 200, 275, 350, 425, 500, 600, 675, 825, 350, 450, 500, 675],
  [225, 175, 175, 200, 225, 300, 350, 425, 525, 600, 750, 300, 375, 450, 650],
  [275, 200, 200, 175, 200, 275, 350, 425, 500, 575, 725, 275, 350, 425, 600],
  [300, 275, 225, 200, 175, 175, 200, 275, 350, 425, 575, 175, 225, 350, 450],
  [350, 350, 300, 275, 175, 175, 175, 175, 275, 350, 475, 175, 200, 275, 375],
  [425, 425, 350, 350, 200, 175, 175, 175, 225, 275, 425, 200, 175, 200, 350],
  [500, 500, 425, 425, 275, 175, 175, 175, 175, 200, 325, 275, 200, 300, 300],
  [600, 600, 525, 500, 350, 275, 225, 175, 0, 175, 225, 350, 275, 350, 175],
  [675, 675, 600, 575, 425, 350, 275, 200, 175, 175, 200, 375, 300, 375, 175],
  [825, 825, 750, 725, 575, 475, 425, 325, 225, 200, 175, 500, 425, 525, 350],
  [350, 350, 300, 275, 175, 175, 200, 275, 350, 375, 500, 175, 275, 350, 450],
  [450, 450, 375, 350, 225, 200, 175, 200, 275, 300, 425, 275, 150, 150, 425],
  [575, 500, 450, 425, 350, 275, 200, 300, 350, 375, 525, 350, 150, 150, 525],
  [725, 675, 650, 600, 450, 375, 350, 300, 175, 175, 350, 450, 425, 525, 150],
];

const normal = (name: string) => name.trim().toLowerCase();
const PLACES = new Map<string, Place[]>([
  ['grand central', [{ line: null, zone: MANHATTAN }]],
  ['harlem-125 st', [{ line: null, zone: MANHATTAN }]],
]);
for (const [line, zone, names] of ZONES) for (const name of names) PLACES.set(normal(name), [...(PLACES.get(normal(name)) ?? []), { line, zone }]);

/** Whether a station, named as in stops.txt, is in the fare charts. */
export const hasMetroNorthZone = (station: string): boolean => PLACES.has(normal(station));

const nyWeekdayHour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
function inWeekdayHours(iso: string, from: number, to: number): boolean {
  const parts = Object.fromEntries(nyWeekdayHour.formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  const hour = Number(parts.hour);
  return parts.weekday !== 'Sat' && parts.weekday !== 'Sun' && hour >= from && hour < to;
}

type Ride = { from: string; to: string; departs: string; arrives: string; reduced: boolean };
type Fare = { cents: number; kind: 'peak' | 'off-peak' | 'reduced' | 'intermediate' };

/**
 * One station-to-station ticket. Peak fares are only to and from Manhattan: weekday trains arriving
 * there from 6 to 10 AM, and leaving it from 4 to 8 PM. Undefined when the charts don't price the ride.
 */
export function metroNorthFare({ from, to, departs, arrives, reduced }: Ride): Fare | undefined {
  for (const a of PLACES.get(normal(from)) ?? []) {
    for (const b of PLACES.get(normal(to)) ?? []) {
      if (a.zone === MANHATTAN || b.zone === MANHATTAN) {
        const fare = TO_MANHATTAN[b.zone === MANHATTAN ? a.zone : b.zone]!;
        if (reduced) return { cents: fare[2], kind: 'reduced' };
        // Between its two Manhattan stations, a train toward Grand Central is the one arriving.
        const inbound = a.zone !== MANHATTAN || normal(to) === 'grand central';
        const peak = inbound ? inWeekdayHours(arrives, 6, 10) : inWeekdayHours(departs, 16, 20);
        return peak ? { cents: fare[0], kind: 'peak' } : { cents: fare[1], kind: 'off-peak' };
      }
      if (a.line !== b.line) continue;
      const newHaven = a.line === 'newHaven';
      const zones = newHaven ? NEW_HAVEN_ZONES : EAST_ZONES;
      const table = newHaven ? (reduced ? NEW_HAVEN_REDUCED : NEW_HAVEN) : reduced ? EAST_REDUCED : EAST;
      const cents = table[zones.indexOf(a.zone)]![zones.indexOf(b.zone)]!;
      if (cents > 0) return { cents, kind: reduced ? 'reduced' : 'intermediate' };
    }
  }
  return undefined;
}

/** Unit tests only: the charts read the same both ways. */
export const metroNorthTablesForTests = [EAST, EAST_REDUCED, NEW_HAVEN, NEW_HAVEN_REDUCED];
