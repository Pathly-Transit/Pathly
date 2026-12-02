import AsyncStorage from '@react-native-async-storage/async-storage';

import { fetchAgencyLines, resetAgencyLinesForTests } from '../src/data/lineLayers';

const mockCall = jest.fn();
jest.mock('../src/lib/firebase', () => ({ callable: () => (...args: unknown[]) => mockCall(...args) }));

const DAY = 24 * 60 * 60_000;
const START = Date.parse('2026-11-01T12:00:00Z');
const line = (routeId: string) => ({ routeId, shortName: routeId, longName: routeId, color: '#00985F', textColor: '#FFFFFF', paths: [], path: [], stops: [['First St', 40.7, -73.9]] });
const ids = async () => (await fetchAgencyLines('lirr' as never)).length;

beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'setTimeout', 'nextTick', 'queueMicrotask'] });
  jest.setSystemTime(START);
  await AsyncStorage.clear();
  resetAgencyLinesForTests();
  mockCall.mockReset();
  mockCall.mockResolvedValue({ data: { lines: [line('1')] } });
});
afterEach(() => jest.useRealTimers());
const reopen = (days: number) => {
  resetAgencyLinesForTests();
  jest.setSystemTime(START + days * DAY);
};
const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });

it('draws lines from the device once downloaded, refreshing them when old', async () => {
  expect(await ids()).toBe(1);
  await settle();
  reopen(6);
  expect(await ids()).toBe(1);
  expect(mockCall).toHaveBeenCalledTimes(1);

  // Over a week old: still drawn at once, with a new copy for next time.
  mockCall.mockResolvedValue({ data: { lines: [line('1'), line('2')] } });
  reopen(8);
  expect(await ids()).toBe(1);
  await settle();
  expect(mockCall).toHaveBeenCalledTimes(2);
  reopen(9);
  expect(await ids()).toBe(2);
  expect(mockCall).toHaveBeenCalledTimes(2);
});

it('replaces a copy saved before lines came with their stops', async () => {
  const { stops: _stops, ...without } = line('1');
  mockCall.mockResolvedValue({ data: { lines: [without] } });
  await ids();
  await settle();
  mockCall.mockResolvedValue({ data: { lines: [line('1')] } });
  reopen(1);
  expect((await fetchAgencyLines('lirr' as never))[0]?.stops).toEqual([{ name: 'First St', latitude: 40.7, longitude: -73.9 }]);
});

it('shows old lines offline', async () => {
  await ids();
  await settle();
  mockCall.mockRejectedValue(new Error('offline'));
  reopen(60);
  expect(await ids()).toBe(1);
});
