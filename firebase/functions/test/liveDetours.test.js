const assert = require('node:assert/strict');
const test = require('node:test');

const { detourWays, liveDetours, trackFinder } = require('../lib/liveDetours');
const { estimatedPosition } = require('../lib/estimatedPositions');

// A line running due south (York St to Carroll St), and another (the A's) running east from the
// station they share, A41 (Jay St). Offsets from a real spot: a stop at exactly 0, 0 reads as one with no location.
const LAT = 40.69;
const LON = -73.99;
const stop = (stopId, lat, lon) => ({ stopId, stopName: stopId.slice(0, -1), lat: LAT + lat, lon: LON + lon, scheduledTime: null });
const at = (lat, lon) => ({ lat: LAT + lat, lon: LON + lon });
const usualSouth = {
  headsign: 'Coney Island',
  stops: [
    { stopId: 'F18S', name: 'York St', ...at(0.01, 0), offsetMinutes: 0 },
    { stopId: 'A41S', name: 'Jay St', ...at(0, 0), offsetMinutes: 2 },
    { stopId: 'F20S', name: 'Bergen St', ...at(-0.01, 0), offsetMinutes: 4 },
    { stopId: 'F21S', name: 'Carroll St', ...at(-0.02, 0), offsetMinutes: 6 },
  ],
};
const usualNorth = { headsign: 'Jamaica', stops: [...usualSouth.stops].reverse().map((s) => ({ ...s, stopId: s.stopId.replace(/S$/, 'N') })) };
const geometry = [usualNorth, usualSouth];
const straight = () => null;

test('a run of stops off the line is a detour from the stop it leaves at', () => {
  const trips = [{ stops: [stop('F18S', 0.01, 0), stop('A41S', 0, 0), stop('A42S', 0, 0.01), stop('A43S', 0, 0.02), stop('A44S', 0, 0.03)] }];
  const [detour, ...rest] = liveDetours(trips, geometry, straight);
  assert.equal(rest.length, 0);
  assert.equal(detour.directionId, 1);
  assert.equal(detour.from, 'A41S');
  assert.equal(detour.to, null);
  assert.deepEqual(detour.stops.map((s) => s.stopId), ['A41S', 'A42S', 'A43S', 'A44S']);
  assert.equal(detour.path.length, 4);
  assert.deepEqual(detour.skipped.map((s) => s.name), ['Bergen St', 'Carroll St']);
  // Without the line's track, the skipped stretch joins its stops.
  assert.deepEqual(detour.skippedPath, [at(0, 0), at(-0.01, 0), at(-0.02, 0)]);
});

test('a detour skips the usual track between where trains leave the line and where they rejoin it', () => {
  const withPath = { ...usualSouth, path: usualSouth.stops.map(({ lat, lon }) => ({ lat, lon })) };
  const trips = [{ stops: [stop('A41S', 0, 0), stop('A42S', 0, 0.01), stop('A43S', 0, 0.02), stop('F21S', -0.02, 0)] }];
  const [detour] = liveDetours(trips, [usualNorth, withPath], straight);
  assert.equal(detour.to, 'F21S');
  assert.deepEqual(detour.skipped.map((s) => s.name), ['Bergen St']);
  assert.deepEqual(detour.skippedPath, [at(0, 0), at(-0.01, 0), at(-0.02, 0)]);
});

test('a train partway along adds nothing to the detour a train before it shows in full', () => {
  const trips = [
    { stops: [stop('A41S', 0, 0), stop('A42S', 0, 0.01), stop('A43S', 0, 0.02), stop('A44S', 0, 0.03)] },
    { stops: [stop('A43S', 0, 0.02), stop('A44S', 0, 0.03)] },
  ];
  assert.equal(liveDetours(trips, geometry, straight).length, 1);
});

test('trains coming back rejoin the line at the stop after the detour', () => {
  const trips = [{ stops: [stop('A44N', 0, 0.03), stop('A43N', 0, 0.02), stop('A42N', 0, 0.01), stop('A41N', 0, 0), stop('F18N', 0.01, 0)] }];
  const [detour] = liveDetours(trips, geometry, straight);
  assert.equal(detour.directionId, 0);
  assert.equal(detour.from, null);
  assert.equal(detour.to, 'A41N');
});

test('trains keeping to the line, or one stray stop, make no detour', () => {
  const trips = [
    { stops: [stop('F18S', 0.01, 0), stop('A41S', 0, 0), stop('F20S', -0.01, 0)] },
    { stops: [stop('A41S', 0, 0), stop('X99S', 0.5, 0.5), stop('F20S', -0.01, 0)] },
  ];
  assert.deepEqual(liveDetours(trips, geometry, straight), []);
});

test('the detour follows another line\'s shape through its stops', () => {
  const bend = [at(0, 0), at(0.002, 0.005), at(0, 0.01), at(0, 0.02)];
  const track = trackFinder(() => new Map([['A..S', bend]]));
  const piece = track({ stopId: 'A41S', ...at(0, 0) }, { stopId: 'A42S', ...at(0, 0.01) });
  assert.ok(piece.some((point) => point.lat === LAT + 0.002), 'keeps the bend between the stops');
  assert.equal(track({ stopId: 'A42S', ...at(0, 0.01) }, { stopId: 'A41S', ...at(0, 0) }), null, 'not against the shape\'s direction');
});

test('a train between two detour stops is placed along the detour, not at the next station', () => {
  const trips = [{ stops: [stop('A41S', 0, 0), stop('A42S', 0, 0.01), stop('A43S', 0, 0.02)] }];
  const [way] = detourWays(liveDetours(trips, geometry, straight), 1);
  const placed = estimatedPosition({ stopId: 'A43S', status: 2, stop: at(0, 0.02), arrivesAt: null }, way, Date.now());
  assert.ok(placed.lon > LON + 0.01 && placed.lon < LON + 0.02, `between A42 and A43, got ${placed.lon}`);
  assert.ok(Math.abs(placed.lat - LAT) < 1e-9);
});
