import { reordered } from '../src/components/ReorderList';
import { DEFAULT_AGENCY_ORDER, normalizeAgencyOrder, rankByAgency } from '../src/data/agencyOrder';
import type { RouteDetail } from '../src/data/transit';
import { parsePreferences } from '../src/data/userPreferences';

const line = (id: string, agency: string, ...meters: number[]) => ({ id, agency, directions: meters.map((distanceMeters) => ({ distanceMeters })) }) as unknown as RouteDetail;
const ids = (routes: readonly RouteDetail[]) => routes.map((route) => route.id);

// Penn Station, closest first as the search answers.
const penn = [line('PJ', 'LIRR', 60), line('M34', 'MTA Bus', 100, 120), line('A', 'MTA Subway', 150), line('1', 'MTA Subway', 900, 200), line('NWK', 'PATH', 450), line('7', 'MTA Subway', 900)];

it('lists the subway first by default, closest first within each agency, and far lines last', () => {
  expect(ids(rankByAgency(penn, DEFAULT_AGENCY_ORDER))).toEqual(['A', '1', 'NWK', 'M34', 'PJ', '7']);
});

it("follows the rider's order, with unranked agencies after it", () => {
  expect(ids(rankByAgency([...penn, line('X', 'New Agency', 10)], ['LIRR', ...DEFAULT_AGENCY_ORDER.filter((name) => name !== 'LIRR')]))).toEqual(['PJ', 'A', '1', 'NWK', 'M34', 'X', '7']);
});

it('ranks a rail station two miles off, but not a subway that far', () => {
  const suburb = [line('6', 'Suffolk County Transit', 100), line('MK', 'LIRR', 3000), line('E', 'MTA Subway', 3000)];
  expect(ids(rankByAgency(suburb, DEFAULT_AGENCY_ORDER))).toEqual(['MK', '6', 'E']);
});

it('moves agencies and repairs a saved order', () => {
  expect(reordered(DEFAULT_AGENCY_ORDER, DEFAULT_AGENCY_ORDER.indexOf('LIRR'), DEFAULT_AGENCY_ORDER.indexOf('LIRR') - 1).slice(0, 4)).toEqual(['MTA Subway', 'PATH', 'LIRR', 'MTA Bus']);
  expect(reordered(DEFAULT_AGENCY_ORDER, 0, -1)).toEqual(DEFAULT_AGENCY_ORDER);
  expect(normalizeAgencyOrder('bad')).toEqual(DEFAULT_AGENCY_ORDER);
  expect(normalizeAgencyOrder(['LIRR', 'LIRR', 'Amtrak', 'MTA Subway'])).toEqual(['LIRR', 'Metro-North Railroad', 'NJ Transit Rail', 'NJ Transit Bus', 'NICE Bus', 'Suffolk County Transit', 'NYC Ferry', 'Staten Island Ferry', 'MTA Subway', 'PATH', 'MTA Bus']);
  expect(parsePreferences('{"nearby":{"ranked":false,"agencyOrder":7}}').nearby).toEqual({ ranked: false, agencyOrder: [...DEFAULT_AGENCY_ORDER] });
});
