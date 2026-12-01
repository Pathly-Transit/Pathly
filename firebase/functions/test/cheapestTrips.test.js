const assert = require('node:assert/strict');
const test = require('node:test');

const { chooseCheapest } = require('../lib/cheapestTrips');

const trip = (id, arrives, cents) => ({ id, arrives, departs: 0, cents });
const pick = (trips, arriveBy = false, max = 7) => chooseCheapest(trips, arriveBy, (journey) => journey.cents, (all) => [...all].sort((a, b) => a.arrives - b.arrives), max).map((journey) => journey.id);

test('the lowest fare leads, then dearer trips only when they get there sooner', () => {
  assert.deepEqual(pick([
    trip('train', 3000, 1125),
    trip('bus', 9000, 300),
    trip('dearer and no sooner', 9000, 600),
    trip('bus and train', 6000, 600),
    trip('barely sooner than that', 5990, 800),
  ]), ['bus', 'bus and train', 'train']);
});

test('trips with no known fare are left out, and no more are offered than there is room for', () => {
  assert.deepEqual(pick([trip('unknown', 1000, null), trip('a', 2000, 300)]), ['a']);
  assert.deepEqual(pick([1, 2, 3, 4, 5, 6].map((n) => trip(n, n * 1000, 300))), [1, 2, 3, 4]);
});
