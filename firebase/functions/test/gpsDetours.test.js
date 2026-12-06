const assert = require('node:assert/strict');
const test = require('node:test');

const { EMPTY_DETOUR_STATE, detectGpsDetours, mergeDetours, skippedStopDetours, stepDetourState } = require('../lib/gpsDetours');

// A bus line along one east-west street at 40.7 N, from -74.00 to -73.96 (about 3.4 km), a stop
// every 0.005 degrees (about 420 m). Direction 0 runs east, 1 west.
const LAT = 40.7;
const lons = [-74.0, -73.995, -73.99, -73.985, -73.98, -73.975, -73.97, -73.965, -73.96];
const east = lons.map((lon, index) => ({ stopId: `E${index}`, name: `Stop ${index}`, lat: LAT, lon, offsetMinutes: index * 2 }));
const west = [...lons].reverse().map((lon, index) => ({ stopId: `W${index}`, name: `Stop ${lons.length - 1 - index}`, lat: LAT, lon, offsetMinutes: index * 2 }));
const ways = [
  { directionId: 0, stops: east, path: east.map(({ lat, lon }) => ({ lat, lon })) },
  { directionId: 1, stops: west, path: west.map(({ lat, lon }) => ({ lat, lon })) },
];
const waysOf = (routeId) => (routeId === 'B1' ? ways : []);
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 5, 15, 0);

const reading = (vehicleId, minute, lon, latOffset = 0) => ({ vehicleId, routeId: 'B1', t: T0 + minute * MIN, lat: LAT + latOffset, lon });

/** Steps the state one minute at a time, as the tracker does. */
function run(readings) {
  let state = EMPTY_DETOUR_STATE;
  const minutes = [...new Set(readings.map((each) => each.t))].sort((a, b) => a - b);
  for (const t of minutes) state = stepDetourState(state, readings.filter((each) => each.t === t), waysOf, 'bus', t);
  return state;
}

// Eastbound around the block between Stop 3 (-73.985) and Stop 5 (-73.975): about 330 m north.
const AROUND = 0.003;
const aroundTheBlock = (vehicleId, start) => [
  reading(vehicleId, start, -73.992),
  reading(vehicleId, start + 1, -73.986),
  reading(vehicleId, start + 2, -73.983, AROUND),
  reading(vehicleId, start + 3, -73.98, AROUND),
  reading(vehicleId, start + 4, -73.977, AROUND),
  reading(vehicleId, start + 5, -73.972),
];

test('GPS jitter beside the line is not a detour', () => {
  const state = run([0, 1, 2, 3, 4].map((minute) => reading('bus-1', minute, -73.99 + minute * 0.002, 0.0008)));
  assert.equal(state.runs.length, 0);
  assert.equal(state.open.length, 0);
  assert.equal(detectGpsDetours(state, waysOf, 'bus').size, 0);
});

test('a bus laying over around the corner from the last stop is not a detour', () => {
  const layover = [0, 1, 2, 3, 4, 5].map((minute) => reading('bus-1', minute, -73.9605, 0.003));
  const second = [0, 1, 2, 3, 4, 5].map((minute) => reading('bus-2', minute, -73.9605, 0.0031));
  assert.equal(detectGpsDetours(run([...layover, ...second]), waysOf, 'bus').size, 0);
});

test('two buses around the same blocked stretch are a detour: the stops between are skipped', () => {
  const state = run([...aroundTheBlock('bus-1', 0), ...aroundTheBlock('bus-2', 8)]);
  const [detour, ...others] = detectGpsDetours(state, waysOf, 'bus').get('B1');
  assert.equal(others.length, 0);
  assert.equal(detour.kind, 'gps');
  assert.equal(detour.directionId, 0);
  assert.equal(detour.from, 'E3');
  assert.equal(detour.to, 'E5');
  assert.deepEqual(detour.skipped.map((stop) => stop.stopId), ['E4']);
  assert.deepEqual(detour.stops.map((stop) => stop.stopId), ['E3', 'E5']);
  // Along the street where buses left it to where they came back, and the way they went instead.
  assert.ok(detour.skippedPath.every((point) => point.lat === LAT && point.lon >= -73.9861 && point.lon <= -73.9719));
  assert.ok(detour.path.some((point) => point.lat > LAT + 0.002));
});

test('one short trip off the line, or a bus off route from its first reading, is not enough', () => {
  const short = [reading('bus-1', 0, -73.992), reading('bus-1', 1, -73.983, AROUND), reading('bus-1', 2, -73.98, AROUND), reading('bus-1', 3, -73.972)];
  assert.equal(detectGpsDetours(run(short), waysOf, 'bus').size, 0);
  // Coming from the depot: never seen on the line before it was off it.
  const fromDepot = (vehicleId, start) => aroundTheBlock(vehicleId, start).slice(2);
  assert.equal(detectGpsDetours(run([...fromDepot('bus-1', 0), ...fromDepot('bus-2', 8)]), waysOf, 'bus').size, 0);
});

test('one bus that goes a long way around and comes back is a detour on its own', () => {
  const long = [
    reading('bus-1', 0, -73.996),
    reading('bus-1', 1, -73.993),
    ...[-73.99, -73.986, -73.982, -73.978, -73.974].map((lon, index) => reading('bus-1', 2 + index, lon, AROUND)),
    reading('bus-1', 7, -73.969),
  ];
  const detours = detectGpsDetours(run(long), waysOf, 'bus').get('B1');
  assert.equal(detours.length, 1);
  assert.deepEqual(detours[0].skipped.map((stop) => stop.stopId), ['E2', 'E3', 'E4', 'E5']);
});

test('runs are forgotten half an hour after they end', () => {
  const state = run([...aroundTheBlock('bus-1', 0), ...aroundTheBlock('bus-2', 8)]);
  const later = stepDetourState(state, [], waysOf, 'bus', T0 + 60 * MIN);
  assert.equal(detectGpsDetours(later, waysOf, 'bus').size, 0);
});

test('stops two trips mark skipped are a detour on the usual track; one trip skipping is not', () => {
  const trip = (tripId) => ({ routeId: 'B1', tripId, directionId: 0, stops: east.map((stop) => ({ stopId: stop.stopId, skipped: stop.stopId === 'E4' || stop.stopId === 'E5' })) });
  assert.equal(skippedStopDetours([trip('t1')], waysOf).size, 0);
  const [detour] = skippedStopDetours([trip('t1'), trip('t2')], waysOf).get('B1');
  assert.equal(detour.kind, 'skipped');
  assert.equal(detour.from, 'E3');
  assert.equal(detour.to, 'E6');
  assert.deepEqual(detour.skipped.map((stop) => stop.stopId), ['E4', 'E5']);
  assert.deepEqual(detour.skippedPath, []);
  assert.ok(detour.path.length >= 2);
});

test('skipped stops inside a GPS detour are that detour', () => {
  const gps = detectGpsDetours(run([...aroundTheBlock('bus-1', 0), ...aroundTheBlock('bus-2', 8)]), waysOf, 'bus');
  const trip = (tripId) => ({ routeId: 'B1', tripId, directionId: 0, stops: east.map((stop) => ({ stopId: stop.stopId, skipped: stop.stopId === 'E4' })) });
  const merged = mergeDetours(gps, skippedStopDetours([trip('t1'), trip('t2')], waysOf));
  assert.equal(merged.get('B1').length, 1);
  assert.equal(merged.get('B1')[0].kind, 'gps');
});

test('a bus detour is drawn along the streets between readings where a way is found', () => {
  const state = run([...aroundTheBlock('bus-1', 0), ...aroundTheBlock('bus-2', 8)]);
  const corners = [];
  const snap = (from, to) => {
    // Round the corner: north first, then east, as a street grid would.
    const corner = { lat: to.lat, lon: from.lon };
    corners.push(corner);
    return [from, corner, to];
  };
  const [detour] = detectGpsDetours(state, waysOf, 'bus', snap).get('B1');
  const plain = detectGpsDetours(state, waysOf, 'bus').get('B1')[0];
  assert.ok(detour.path.length > plain.path.length);
  assert.ok(corners.every((corner) => detour.path.some((point) => Math.abs(point.lat - corner.lat) < 1e-5 && Math.abs(point.lon - corner.lon) < 1e-5)));
  // No way found: joined straight.
  assert.deepEqual(detectGpsDetours(state, waysOf, 'bus', () => null).get('B1')[0].path, plain.path);
});
