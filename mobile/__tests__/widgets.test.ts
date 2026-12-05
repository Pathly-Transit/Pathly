import type { SavedRoute } from '../src/data/savedRoutes';
import { DEFAULT_WIDGET_CONFIG, effectiveWidgetRows, widgetDepartures, widgetRowKey, widgetRowsFromSaved, widgetRowView, widgetSmallView, type WidgetSnapshot } from '../src/widgets/widgetModel';
import { normalizeWidgetConfig } from '../src/widgets/widgetStore';

const saved = (overrides: Partial<SavedRoute>): SavedRoute => ({
  id: 'bus:Q44',
  agencyId: 'qn',
  routeId: 'Q44',
  agencyName: 'MTA Bus',
  routeName: 'Q44 Select Bus Service',
  shortName: 'Q44',
  color: '0039A6',
  favorite: true,
  alerts: 'off',
  direction1: { stopId: 'S1', name: 'Main St / Roosevelt Av', headsign: 'Bronx Zoo' },
  direction0: { stopId: 'S0', name: 'Main St / 39 Av', headsign: 'Jamaica' },
  ...overrides,
});

const q44 = saved({});
const seven = saved({ id: 'subway:7', agencyId: 'subway', routeId: '7', agencyName: 'MTA Subway', shortName: '7', color: 'B933AD', direction1: { stopId: '701N', name: 'Flushing–Main St', headsign: '34 St–Hudson Yds' }, direction0: null });
const yellowN = saved({ id: 'subway:N', agencyId: 'subway', routeId: 'N', agencyName: 'MTA Subway', shortName: 'N', color: 'FCCC0A', favorite: false });

// 2:10 PM local time.
const NOW = new Date(2026, 11, 4, 14, 10).getTime();
const MIN = 60_000;

describe('widget rows', () => {
  it('turns each saved stop into a row, starred lines first, with their signs', () => {
    const rows = widgetRowsFromSaved([yellowN, q44, seven]);
    expect(rows.map((row) => `${row.badge} ${row.toward}`)).toEqual(['Q44 to Bronx Zoo', 'Q44 to Jamaica', '7 to 34 St–Hudson Yds', 'N to Bronx Zoo', 'N to Jamaica']);
    expect(rows[2]).toMatchObject({ badgeShape: 'circle', color: '#B933AD', textColor: '#FFFFFF', direction1StopId: '701N', direction0StopId: '701N' });
    expect(rows[0]).toMatchObject({ badgeShape: 'rect' });
    // The MTA letters its yellow lines in black.
    expect(rows[3]).toMatchObject({ textColor: '#000000' });
  });

  it('shows one row per starred line until the rider picks their own', () => {
    expect(effectiveWidgetRows(DEFAULT_WIDGET_CONFIG, [q44, seven, yellowN]).map((row) => row.badge)).toEqual(['Q44', '7']);
    const own = widgetRowsFromSaved([yellowN]).slice(1);
    expect(effectiveWidgetRows({ rows: own, times: 2 }, [q44])).toEqual(own);
  });

  it('keeps only valid saved settings', () => {
    expect(normalizeWidgetConfig(null)).toEqual(DEFAULT_WIDGET_CONFIG);
    expect(normalizeWidgetConfig({ rows: [{ nope: true }], times: 7 })).toEqual({ rows: [], times: 2 });
    expect(normalizeWidgetConfig({ rows: widgetRowsFromSaved([q44, seven]), times: 3 }).rows).toHaveLength(3);
  });
});

describe('widget times', () => {
  const [row] = widgetRowsFromSaved([q44]);
  const departures = widgetDepartures(row!, {
    towardDirection1: [{ minutes: 13, live: true, peakOffpeak: null }, { minutes: 4, live: true, peakOffpeak: null }, { minutes: 25, live: false, peakOffpeak: null }],
    towardDirection0: [{ minutes: 2, live: true, peakOffpeak: null }],
  }, NOW);
  const snapshot: WidgetSnapshot = { updatedAt: NOW, rows: [{ key: widgetRowKey(row!), departures }] };

  it('reads the direction the row is for, soonest first', () => {
    expect(departures.map((departure) => (departure.at - NOW) / MIN)).toEqual([4, 13, 25]);
  });

  it('counts down in minutes right after a refresh, live ones green', () => {
    const view = widgetRowView(row!, snapshot, NOW + MIN, 3);
    expect(view.times).toEqual([{ text: '3,', tone: 'live' }, { text: '12,', tone: 'live' }, { text: '24 min', tone: 'scheduled' }]);
    expect(widgetRowView(row!, snapshot, NOW, 2).times.map((time) => time.text)).toEqual(['4,', '13 min']);
  });

  it('turns old times into gray clock times, dropping ones that have gone', () => {
    const view = widgetRowView(row!, snapshot, NOW + 6 * MIN, 2);
    expect(view.times).toEqual([{ text: '2:23,', tone: 'scheduled' }, { text: '2:35 PM', tone: 'scheduled' }]);
    expect(widgetRowView(row!, snapshot, NOW + 40 * MIN, 2)).toMatchObject({ times: [], empty: 'None soon' });
    expect(widgetRowView(row!, null, NOW, 2).empty).toBe('Open Pathly');
  });

  it('shows the small widget big: live minutes when fresh, a clock time with the next two after', () => {
    expect(widgetSmallView(row, snapshot, NOW)).toMatchObject({ big: '4 min', tone: 'live', detail: 'Updated at 2:10 PM' });
    expect(widgetSmallView(row, snapshot, NOW + 5 * MIN)).toMatchObject({ big: '2:23', period: 'PM', tone: 'scheduled', detail: 'then 2:35' });
    expect(widgetSmallView(undefined, snapshot, NOW).big).toBeNull();
  });
});
