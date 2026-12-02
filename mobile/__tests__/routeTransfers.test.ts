import AsyncStorage from '@react-native-async-storage/async-storage';

import { resetLineCopiesForTests, saveLineCopy } from '../src/data/lineCopies';
import { clearRouteTransfersCache, fetchRouteGeometry, fetchRouteTransfers } from '../src/data/routeGeometry';
import type { LiveSource } from '../src/data/transit';

const mockCall = jest.fn();
jest.mock('../src/lib/firebase', () => ({ callable: (name: string) => (data: unknown) => mockCall(name, data) as unknown }));
jest.mock('../src/data/backendWarmup', () => ({ resetBackendWarmupForTests: () => undefined, whenWarm: () => Promise.resolve() }));

const transfer = { agencyId: 'suffolk' as const, agencyDisplayName: 'Suffolk County Transit', routeId: '51', shortName: '51', color: '#0454A2' };
const source = (routeId: string) => ({ agencyId: 'lirr', routeId }) as LiveSource;
const called = () => mockCall.mock.calls.map(([name]) => name as string);

beforeEach(async () => {
  resetLineCopiesForTests();
  await AsyncStorage.clear();
  mockCall.mockReset();
  clearRouteTransfersCache();
});

test('badges that come with the stops need no second request', async () => {
  mockCall.mockResolvedValue({ data: { headsign: 'Port Jefferson', stops: [], transfers: { s1: [transfer] } } });
  expect((await fetchRouteTransfers(source('with'), 0)).s1).toEqual([expect.objectContaining({ mode: 'bus', name: '51', routeId: '51' })]);
  expect(called()).toEqual(['getRouteGeometry']);
});

test('badges are asked for when the stops came without them, or failed', async () => {
  mockCall.mockImplementation((name: string) => (name === 'getRouteTransfers'
    ? Promise.resolve({ data: { transfers: { s1: [transfer] } } })
    : Promise.resolve({ data: { headsign: 'Port Jefferson', stops: [] } })));
  expect((await fetchRouteTransfers(source('without'), 0)).s1).toHaveLength(1);
  mockCall.mockImplementation((name: string) => (name === 'getRouteTransfers'
    ? Promise.resolve({ data: { transfers: { s1: [transfer] } } })
    : Promise.reject(new Error('offline'))));
  expect((await fetchRouteTransfers(source('failed'), 0)).s1).toHaveLength(1);
});

test('badges that fail to load are asked for again without reopening the page', async () => {
  jest.useFakeTimers();
  try {
    let asked = 0;
    mockCall.mockImplementation((name: string) => {
      if (name !== 'getRouteTransfers') return Promise.resolve({ data: { headsign: 'Port Jefferson', stops: [] } });
      asked += 1;
      return asked < 3 ? Promise.reject(new Error('deadline')) : Promise.resolve({ data: { transfers: { s1: [transfer] } } });
    });
    const transfers = fetchRouteTransfers(source('flaky'), 0);
    await jest.advanceTimersByTimeAsync(10_000);
    expect((await transfers).s1).toHaveLength(1);
    expect(asked).toBe(3);
  } finally {
    jest.useRealTimers();
  }
});

const stop = { stopId: 's1', name: 'Stony Brook', lat: 40.92, lon: -73.12, offsetMinutes: 0 };
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('a line opened before shows its stops and badges from the device, then from the server', async () => {
  await saveLineCopy('lirr:kept:0', { headsign: 'Old', stops: [stop], transfers: { s1: [transfer] } });
  let answer: (value: unknown) => void = () => undefined;
  mockCall.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  expect((await fetchRouteGeometry(source('kept'), 0))?.headsign).toBe('Old');
  expect((await fetchRouteTransfers(source('kept'), 0)).s1).toHaveLength(1);
  answer({ data: { headsign: 'New', stops: [stop], transfers: {} } });
  await flush();
  expect((await fetchRouteGeometry(source('kept'), 0))?.headsign).toBe('New');
});

test('a line kept on the device still shows when the request fails', async () => {
  await saveLineCopy('lirr:offline:0', { headsign: 'Old', stops: [stop], transfers: {} });
  mockCall.mockRejectedValue(new Error('offline'));
  expect((await fetchRouteGeometry(source('offline'), 0))?.headsign).toBe('Old');
});

test('only the lines opened last are kept', async () => {
  for (let n = 0; n <= 40; n += 1) await saveLineCopy(`lirr:${n}:0`, { headsign: `${n}`, stops: [stop], transfers: {} });
  expect(await AsyncStorage.getItem('pathly.line.v1:lirr:0:0')).toBeNull();
  expect(await AsyncStorage.getItem('pathly.line.v1:lirr:40:0')).not.toBeNull();
});
