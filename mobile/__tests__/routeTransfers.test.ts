import { clearRouteTransfersCache, fetchRouteTransfers } from '../src/data/routeGeometry';
import type { LiveSource } from '../src/data/transit';

const mockCall = jest.fn();
jest.mock('../src/lib/firebase', () => ({ callable: (name: string) => (data: unknown) => mockCall(name, data) as unknown }));
jest.mock('../src/data/backendWarmup', () => ({ resetBackendWarmupForTests: () => undefined, whenWarm: () => Promise.resolve() }));

const transfer = { agencyId: 'suffolk', agencyDisplayName: 'Suffolk County Transit', routeId: '51', shortName: '51', color: '#0454A2' };
const source = (routeId: string) => ({ agencyId: 'lirr', routeId }) as LiveSource;
const called = () => mockCall.mock.calls.map(([name]) => name as string);

beforeEach(() => {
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
