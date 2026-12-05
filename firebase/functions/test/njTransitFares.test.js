const assert = require('node:assert/strict');
const test = require('node:test');

const { createFareEstimator } = require('../lib/tripFares');

const NJT = 'NJ TRANSIT';
const AT = '2026-12-07T14:00:00Z';
const NY_PENN = { lat: 40.7506, lng: -73.9935 };
// NJ Transit's own stations, as its timetable lists them (stop_id, name, where).
const estimate = createFareEstimator([], [{ stopId: '105', name: 'NEW YORK PENN STATION', lat: NY_PENN.lat, lon: NY_PENN.lng }]);

function leg({ from, to, mode = 'rail', shortName, name = shortName ?? 'Northeast Corridor', fromAt = NY_PENN, toAt = NY_PENN }) {
  return { kind: 'transit', mode, agency: { name: NJT }, line: { name, ...(shortName ? { shortName } : {}) }, from: { name: from, location: fromAt, time: AT }, to: { name: to, location: toAt, time: AT }, stopCount: 3, durationSeconds: 1800, path: [] };
}

test('New York Penn to Trenton is its one-way fare, either way, and half for reduced fares', () => {
  const trip = [leg({ from: 'New York Penn Station', to: 'Trenton Transit Center' })];
  assert.equal(estimate(trip, AT).text, '$20.35');
  assert.equal(estimate([leg({ from: 'Trenton Transit Center', to: 'New York Penn Station' })], AT).cents, 2035);
  assert.equal(estimate(trip, AT, 'reduced').text, '$9.25');
});

test('a change of trains at Secaucus is one ticket through', () => {
  const trip = [
    leg({ from: 'Summit', to: 'Secaucus Upper Level' }),
    leg({ from: 'Secaucus Lower Level', to: 'New York Penn Station' }),
  ];
  const fare = estimate(trip, AT);
  assert.equal(fare.text, '$11.80');
  assert.deepEqual(fare.lines.map((line) => line.label), ['NJ Transit, Summit to New York Penn Station']);
});

test('a station named differently is found by where it is', () => {
  const trip = [leg({ from: 'Penn Station New York', to: 'Newark Penn Station', fromAt: { lat: 40.7507, lng: -73.9936 } })];
  assert.equal(estimate(trip, AT).text, '$6.30');
});

test('light rail is one flat fare a ride', () => {
  assert.equal(estimate([leg({ from: 'Hoboken Terminal', to: 'Liberty State Park', shortName: 'HBLR' })], AT).text, '$2.65');
  assert.equal(estimate([leg({ from: 'Penn Station', to: 'Broad St', name: 'Newark Light Rail' })], AT, 'reduced').text, '$0.85');
});

test('a bus is from its one-zone fare, since zones aren\'t known', () => {
  const fare = estimate([leg({ from: 'A', to: 'B', mode: 'bus', shortName: '126' })], AT);
  assert.equal(fare.text, 'From $1.90');
  assert.equal(fare.lines[0].text, 'From $1.90');
  assert.equal(estimate([leg({ from: 'A', to: 'B', mode: 'bus', shortName: '126' }), leg({ from: 'Hoboken', to: 'Summit' })], AT).text, 'From $13.70');
});

test('a station with no fare leaves the trip without an estimate', () => {
  assert.equal(estimate([leg({ from: 'Nowhere', to: 'New York Penn Station', fromAt: { lat: 40, lng: -75 } })], AT), undefined);
});
