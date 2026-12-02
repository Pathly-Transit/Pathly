const assert = require('node:assert/strict');
const test = require('node:test');

const { estimatedPosition, platformDirection } = require('../lib/estimatedPositions');

const geometry = {
  path: [{ lat: 40.70, lon: -74 }, { lat: 40.71, lon: -74 }, { lat: 40.72, lon: -74 }],
  stops: [
    { stopId: '3', lat: 40.70, lon: -74, offsetMinutes: 0 },
    { stopId: '2', lat: 40.71, lon: -74, offsetMinutes: 2 },
    { stopId: '1', lat: 40.72, lon: -74, offsetMinutes: 4 },
  ],
};
const now = Date.parse('2026-12-01T17:00:00Z');
const report = (extra) => ({ stopId: '2N', status: 2, stop: { lat: 40.71, lon: -74 }, arrivesAt: now + 60_000, ...extra });

test('a train without a position is placed by the stop it reports', () => {
  assert.deepEqual(estimatedPosition(report({ status: 1 }), geometry, now), { lat: 40.71, lon: -74 }, 'at its stop');
  const halfway = estimatedPosition(report(), geometry, now);
  assert.ok(Math.abs(halfway.lat - 40.705) < 0.0002, 'a minute from a stop two minutes on, it is halfway');
  const late = estimatedPosition(report({ arrivesAt: now + 600_000 }), geometry, now);
  assert.ok(late.lat > 40.70 && late.lat < 40.702, 'held just out of the last stop, never behind it');
  const overdue = estimatedPosition(report({ arrivesAt: now - 60_000 }), geometry, now);
  assert.ok(overdue.lat > 40.708 && overdue.lat < 40.71, 'short of the stop until the feed says it is there');
  assert.deepEqual(estimatedPosition(report({ stopId: '3N', stop: { lat: 40.70, lon: -74 } }), geometry, now), { lat: 40.70, lon: -74 }, 'waiting to start');
  assert.deepEqual(estimatedPosition(report(), null, now), { lat: 40.71, lon: -74 }, 'without the line, at its stop');
});

test('a platform says which way its trains run', () => {
  assert.equal(platformDirection('127N'), 0);
  assert.equal(platformDirection('127S'), 1);
  assert.equal(platformDirection('127'), null);
});
