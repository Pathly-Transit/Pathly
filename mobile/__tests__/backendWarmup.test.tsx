import { render } from '@testing-library/react-native';
import { onAuthStateChanged } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import { Text } from 'react-native';

import { AuthProvider } from '../src/auth/AuthContext';
import { SEARCH_REWARM_MS, WARMUP_WAIT_CAP_MS, resetBackendWarmupForTests, warmBackend, warmTripSearch } from '../src/data/backendWarmup';
import { describeTransitLine, fetchNearbyTransit } from '../src/data/nearbyTransit';
import { planTrip } from '../src/data/tripPlanning';

const STONY_BROOK = { latitude: 40.9203, longitude: -73.1285 };

/** The shared mock behind every httpsCallable(functions, name) (jest.setup.js). */
function callableNamed(name: string): jest.Mock {
  return (httpsCallable as jest.Mock)({}, name) as jest.Mock;
}

const warmupCalls = (name: string) => callableNamed(name).mock.calls.filter(([data]) => data?.warmup === true);
const realNearbyCalls = () => callableNamed('findNearbyTransit').mock.calls.filter(([data]) => data?.warmup !== true);

/** Makes the next findNearbyTransit call (the warm-up) wait until the test settles it. */
function holdNextWarmup(): { resolve: () => void; reject: () => void } {
  const settle = { resolve: () => {}, reject: () => {} };
  callableNamed('findNearbyTransit').mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        settle.resolve = () => resolve({ data: { warmed: true } });
        settle.reject = () => reject(new Error('warm-up failed'));
      }),
  );
  return settle;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  callableNamed('findNearbyTransit').mockClear();
  callableNamed('getRouteGeometry').mockClear();
});

describe('search warm-up', () => {
  beforeEach(() => {
    resetBackendWarmupForTests();
    callableNamed('searchTransitStops').mockClear();
    callableNamed('planTrip').mockClear();
  });
  afterEach(() => resetBackendWarmupForTests());

  it('warms stop search and the planner, again only once they may have shut down', async () => {
    warmTripSearch(0);
    warmTripSearch(SEARCH_REWARM_MS - 1);
    expect(warmupCalls('searchTransitStops')).toEqual([[{ warmup: true }]]);
    expect(warmupCalls('planTrip')).toEqual([[{ warmup: true }]]);
    await flush();
    warmTripSearch(SEARCH_REWARM_MS);
    expect(warmupCalls('planTrip')).toHaveLength(2);
    expect(warmupCalls('describeTransitRoute').length).toBeGreaterThan(0);
  });

  it('says where the rider is, to read the streets a trip starts on', () => {
    warmTripSearch(0, STONY_BROOK);
    expect(warmupCalls('planTrip')).toEqual([[{ warmup: true, lat: STONY_BROOK.latitude, lng: STONY_BROOK.longitude }]]);
  });

  it('sends a tapped line to the server being warmed, and keeps the answer', async () => {
    const describe = callableNamed('describeTransitRoute');
    let finish = () => {};
    describe.mockClear();
    describe.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ data: { warmed: true } }); }));
    warmTripSearch();
    const line = describeTransitLine('lirr', '10', STONY_BROOK);
    await flush();
    expect(describe).toHaveBeenCalledTimes(1);
    finish();
    await line;
    await describeTransitLine('lirr', '10', STONY_BROOK);
    expect(describe).toHaveBeenCalledTimes(2);
  });

  it('sends a plan to the server being warmed, not to a second one', async () => {
    let finish = () => {};
    callableNamed('planTrip').mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ data: { warmed: true } }); }));
    warmTripSearch();
    const place = { id: 'stop:lirr:1', title: 'Penn Station', subtitle: '', location: { latitude: 40.7506, longitude: -73.9935 } };
    const plan = planTrip({
      endpoints: { origin: 'Current location', destination: place.title, destinationPlace: place },
      location: STONY_BROOK, time: { mode: 'now' } as never, preference: 'fastest', modes: ['rail'],
    });
    await flush();
    expect(callableNamed('planTrip')).toHaveBeenCalledTimes(1);
    finish();
    await expect(plan).resolves.toMatchObject({ ok: true });
    expect(callableNamed('planTrip')).toHaveBeenCalledTimes(2);
  });
});

describe('backend warm-up', () => {
  it('warms the planner as the app opens, and again once its server may have shut down', async () => {
    resetBackendWarmupForTests();
    callableNamed('planTrip').mockClear();
    warmBackend('test-uid', 0);
    warmBackend('test-uid', SEARCH_REWARM_MS - 1);
    expect(warmupCalls('planTrip')).toEqual([[{ warmup: true, rehearse: true }]]);
    await flush();
    warmBackend('test-uid', SEARCH_REWARM_MS);
    expect(warmupCalls('planTrip')).toHaveLength(2);
    await flush();
    resetBackendWarmupForTests();
    callableNamed('findNearbyTransit').mockClear();
    callableNamed('getRouteGeometry').mockClear();
  });

  it('warms both backends once per signed-in rider per session', () => {
    render(
      <AuthProvider>
        <Text>app</Text>
      </AuthProvider>,
    );
    expect(warmupCalls('findNearbyTransit')).toEqual([[{ warmup: true }]]);
    expect(warmupCalls('getRouteGeometry')).toEqual([[{ warmup: true }]]);

    warmBackend('test-uid');
    expect(warmupCalls('findNearbyTransit')).toHaveLength(1);
    warmBackend('another-rider');
    expect(warmupCalls('findNearbyTransit')).toHaveLength(2);
  });

  it('sends nothing while no rider is signed in', () => {
    (onAuthStateChanged as jest.Mock).mockImplementationOnce((_auth, callback) => {
      callback(null);
      return () => undefined;
    });
    render(
      <AuthProvider>
        <Text>app</Text>
      </AuthProvider>,
    );
    expect(warmupCalls('findNearbyTransit')).toHaveLength(0);
    expect(warmupCalls('getRouteGeometry')).toHaveLength(0);
  });

  it('sends the first nearby search only after the warm-up finishes', async () => {
    const warmup = holdNextWarmup();
    warmBackend('test-uid');
    const search = fetchNearbyTransit(STONY_BROOK);
    await flush();
    expect(realNearbyCalls()).toHaveLength(0);

    warmup.resolve();
    await expect(search).resolves.not.toHaveLength(0);
    expect(realNearbyCalls()).toEqual([[{ lat: STONY_BROOK.latitude, lon: STONY_BROOK.longitude }]]);
  });

  it('does not let a failed warm-up block or fail the search', async () => {
    const warmup = holdNextWarmup();
    warmBackend('test-uid');
    const search = fetchNearbyTransit(STONY_BROOK);
    warmup.reject();
    await expect(search).resolves.not.toHaveLength(0);
    expect(realNearbyCalls()).toHaveLength(1);
  });

  it('stops waiting for a hung warm-up after the cap, and never waits for it again', async () => {
    jest.useFakeTimers();
    try {
      holdNextWarmup();
      warmBackend('test-uid');
      const search = fetchNearbyTransit(STONY_BROOK);
      await jest.advanceTimersByTimeAsync(WARMUP_WAIT_CAP_MS - 1);
      expect(realNearbyCalls()).toHaveLength(0);
      await jest.advanceTimersByTimeAsync(1);
      await expect(search).resolves.not.toHaveLength(0);

      // The warm-up is still hanging, but a later search goes straight out.
      await expect(fetchNearbyTransit(STONY_BROOK)).resolves.not.toHaveLength(0);
      expect(realNearbyCalls()).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });
});
