import { DEFAULT_AGENCY_ORDER } from '../src/data/agencyOrder';
import { searchLineIndex, type IndexedLine } from '../src/data/lineIndex';
import { isPickedAgency, normalizeRiderAgencies, orderWithPicks, pickedAgencyIds } from '../src/data/riderAgencies';
import { parsePreferences } from '../src/data/userPreferences';

describe('rider agencies', () => {
  it('keeps only known picks, in the list order', () => {
    expect(normalizeRiderAgencies(['njt', 'bogus', 'mta', 'mta'])).toEqual(['mta', 'njt']);
    expect(normalizeRiderAgencies('mta')).toEqual([]);
    expect(parsePreferences(JSON.stringify({ agencies: ['lirr', 'x'] })).agencies).toEqual(['lirr']);
    expect(parsePreferences(null).agencies).toEqual([]);
  });

  it('treats MTA as its subway and every bus feed', () => {
    expect(isPickedAgency(['mta'], 'subway')).toBe(true);
    expect(isPickedAgency(['mta'], 'busco')).toBe(true);
    expect(isPickedAgency(['mta'], 'lirr')).toBe(false);
    expect([...pickedAgencyIds(['njt'])]).toEqual(['njtrail', 'njtbus']);
  });

  it('moves picked agencies to the front of the ranking, keeping their order there', () => {
    const order = orderWithPicks([...DEFAULT_AGENCY_ORDER], ['nice', 'lirr']);
    expect(order.slice(0, 2)).toEqual(['LIRR', 'NICE Bus']);
    expect(order).toHaveLength(DEFAULT_AGENCY_ORDER.length);
    expect(orderWithPicks([...DEFAULT_AGENCY_ORDER], [])).toEqual([...DEFAULT_AGENCY_ORDER]);
  });

  it('lists a picked agency first among equally good line matches', () => {
    const line = (agencyId: IndexedLine['agencyId'], agencyDisplayName: string): IndexedLine => ({ agencyId, agencyDisplayName, routeId: '10', shortName: '10', routeName: '', color: '000000' });
    const index = [line('bx', 'MTA Bus'), line('njtbus', 'NJ Transit Bus')];
    expect(searchLineIndex(index, '10')[0]?.agencyId).toBe('bx');
    expect(searchLineIndex(index, '10', pickedAgencyIds(['njt']))[0]?.agencyId).toBe('njtbus');
  });
});
