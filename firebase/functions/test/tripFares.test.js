const assert = require('node:assert/strict');
const test = require('node:test');

const withoutLines = ({ lines: _lines, ...fare }) => fare;

const { createFareEstimator, isLirrPeak, lirrFareCents } = require('../lib/tripFares');
const { loadAgencyStaticData } = require('../lib/gtfsStaticData');
const { itineraryFare } = require('../lib/tripPlanning');

const lirrStops = loadAgencyStaticData('lirr').stopsById;
const estimate = createFareEstimator(lirrStops.values());
const station = (name) => {
  const stop = [...lirrStops.values()].find((candidate) => candidate.name === name);
  assert.ok(stop, `LIRR station ${name}`);
  return { lat: stop.lat, lng: stop.lon };
};
const SOMEWHERE = { lat: 40.86, lng: -73.2 };

/** A transit leg as the trip planner produces it (only what fares read). */
function leg(agency, { from = SOMEWHERE, to = SOMEWHERE, at, mode = 'bus', shortName = '1' }) {
  return { kind: 'transit', mode, agency: { name: agency }, line: { name: shortName, shortName }, from: { name: 'A', location: from, time: at }, to: { name: 'B', location: to, time: at }, stopCount: 1, durationSeconds: 600, path: [] };
}
const LIRR = 'Long Island Rail Road';
const SUFFOLK = 'Suffolk County Transit';
// Wednesday Oct 14, 2026 (EDT): 8:00 AM is peak, 11:00 AM off-peak.
const PEAK = '2026-10-14T12:00:00Z';
const OFF_PEAK = '2026-10-14T15:00:00Z';
const later = (iso, minutes) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();

test('Stony Brook to Penn Station costs the chart\'s Zone 10 to Zone 1 fare', () => {
  const trip = (at) => [leg(LIRR, { from: station('Stony Brook'), to: station('Penn Station'), at, mode: 'rail' })];
  assert.deepEqual(withoutLines(estimate(trip(PEAK))), { text: '$21.50', cents: 2150, currency: 'USD', estimated: true });
  assert.equal(estimate(trip(OFF_PEAK)).cents, 1600);
});

test('a change of trains is one station-to-station ticket', () => {
  const steps = [
    leg(LIRR, { from: station('Stony Brook'), to: station('Hicksville'), at: OFF_PEAK, mode: 'rail' }),
    leg(LIRR, { from: station('Hicksville'), to: station('Penn Station'), at: later(OFF_PEAK, 60), mode: 'rail' }),
  ];
  assert.equal(estimate(steps).cents, 1600);
});

test('Suffolk bus 51 to the LIRR from Ronkonkoma adds the bus fare to the rail fare', () => {
  const steps = [
    leg(SUFFOLK, { at: OFF_PEAK, shortName: '51' }),
    leg(LIRR, { from: station('Ronkonkoma'), to: station('Penn Station'), at: later(OFF_PEAK, 50), mode: 'rail' }),
  ];
  assert.equal(estimate(steps).cents, 225 + 1600);
});

test('Suffolk transfers: one $0.25 ticket covers two more buses within two hours', () => {
  assert.equal(estimate([leg(SUFFOLK, { at: OFF_PEAK }), leg('Suffolk County Transit - West', { at: later(OFF_PEAK, 40) })]).cents, 250);
  const three = [leg(SUFFOLK, { at: OFF_PEAK }), leg(SUFFOLK, { at: later(OFF_PEAK, 40) }), leg(SUFFOLK, { at: later(OFF_PEAK, 80) })];
  assert.equal(estimate(three).cents, 250);
  assert.equal(estimate([leg(SUFFOLK, { at: OFF_PEAK }), leg(SUFFOLK, { at: later(OFF_PEAK, 150) })]).cents, 450, 'the transfer expired');
});

test('subway plus local bus is one $3.00 fare; express buses cost $7.25', () => {
  const subwayBus = [leg('MTA New York City Transit', { at: OFF_PEAK, mode: 'subway', shortName: 'E' }), leg('MTA', { at: later(OFF_PEAK, 30), shortName: 'Bx21' })];
  assert.equal(estimate(subwayBus).cents, 300);
  assert.equal(estimate([leg('Mta Bus Company', { at: OFF_PEAK, shortName: 'BxM10' })]).cents, 725);
  assert.equal(estimate([leg('Nassau Inter-County Express', { at: OFF_PEAK, shortName: 'n40' }), leg('MTA New York City Transit', { at: later(OFF_PEAK, 20), mode: 'subway' })]).cents, 300);
});

test('an unknown agency or an unmatched LIRR stop leaves the fare unknown', () => {
  assert.equal(estimate([leg('Hampton Jitney', { at: OFF_PEAK })]), undefined);
  assert.equal(estimate([leg('Metro-North Railroad', { at: OFF_PEAK, mode: 'rail' })]), undefined);
  assert.equal(estimate([leg(LIRR, { from: { lat: 40.5, lng: -73 }, to: station('Penn Station'), at: OFF_PEAK, mode: 'rail' })]), undefined);
});

test('peak follows New York weekday rush hours', () => {
  assert.equal(isLirrPeak(PEAK), true);
  assert.equal(isLirrPeak(OFF_PEAK), false);
  assert.equal(isLirrPeak('2026-10-14T21:00:00Z'), true, '5 PM');
  assert.equal(isLirrPeak('2026-10-17T12:00:00Z'), false, 'Saturday');
});

test('the fare chart is symmetric, and peak equals off-peak within Zones 4 to 14', () => {
  const zones = [1, 3, 4, 7, 9, 10, 12, 14];
  for (const a of zones) {
    for (const b of zones) {
      for (const peak of [true, false]) assert.equal(lirrFareCents(a, b, peak), lirrFareCents(b, a, peak));
      if (a >= 4 && b >= 4) assert.equal(lirrFareCents(a, b, true), lirrFareCents(a, b, false));
      assert.ok(lirrFareCents(a, b, true) >= lirrFareCents(a, b, false));
    }
  }
});

test('every LIRR passenger station has a fare zone', () => {
  const unmatched = [...lirrStops.values()].filter((stop) => estimate([leg(LIRR, { from: { lat: stop.lat, lng: stop.lon }, to: station('Penn Station'), at: OFF_PEAK, mode: 'rail' })]) === undefined);
  assert.deepEqual(unmatched.map((stop) => stop.name), ['Hillside Facility'], 'only the employee-only facility has no fare');
});

test('a planned trip on the subway, a bus, and the LIRR gets one fare with its discounts', () => {
  const trip = [
    leg('Suffolk County Transit - Central', { at: OFF_PEAK, shortName: '51' }),
    leg(LIRR, { from: station('Ronkonkoma'), to: station('Penn Station'), at: later(OFF_PEAK, 50), mode: 'rail' }),
    leg('MTA New York City Transit', { at: later(OFF_PEAK, 140), mode: 'subway', shortName: 'A' }),
  ];
  const fare = itineraryFare(trip, OFF_PEAK, estimate);
  assert.equal(fare.cents, 225 + 1600 + 300);
  assert.equal(fare.estimated, true);
  assert.ok(fare.reduced.cents < fare.cents);
  assert.equal(fare.lines.length, 3);
});

test('MTA buses: SBS is a local fare, SIM express buses cost $7.25', () => {
  assert.equal(estimate([leg('MTA New York City Transit', { at: OFF_PEAK, shortName: 'M15-SBS' })]).cents, 300);
  assert.equal(estimate([leg('MTA Bus Company', { at: OFF_PEAK, shortName: 'SIM3C' })]).cents, 725);
  // A subway ride then a local bus within two hours is one fare.
  assert.equal(estimate([leg('MTA New York City Transit', { at: OFF_PEAK, mode: 'subway', shortName: '4' }), leg('MTA New York City Transit', { at: later(OFF_PEAK, 40), shortName: 'Bx12' })]).cents, 300);
});

test('the Staten Island Ferry is free and leaves the OMNY transfer untouched', () => {
  const at = '2026-10-28T15:00:00Z';
  const siFerry = (when) => ({ ...leg('New York City Department of Transportation', { at: when, mode: 'ferry', shortName: '' }), line: { name: 'Staten Island Ferry' } });
  assert.deepEqual(withoutLines(estimate([siFerry(at)])), { text: '$0.00', cents: 0, currency: 'USD', estimated: true });
  // Subway, ferry, then the SIR within two hours: one $3.00 fare and its free transfer.
  const trip = [leg('MTA New York City Transit', { at, mode: 'subway', shortName: '1' }), siFerry(later(at, 25)), leg('MTA New York City Transit', { at: later(at, 60), mode: 'rail', shortName: 'SIR' })];
  assert.equal(estimate(trip).cents, 300);
  // Google may add NYC Ferry's operator to its name.
  assert.equal(estimate([leg('NYC Ferry by Hornblower', { at, mode: 'ferry', shortName: 'SG' })]).cents, 500);
});

test('NYC Ferry costs $4.50, then $5.00 from October 19, 2026, with no transfers', () => {
  const ferry = (at) => leg('NYC Ferry', { at, mode: 'ferry', shortName: 'ER' });
  assert.equal(estimate([ferry('2026-10-18T15:00:00Z')]).cents, 450);
  assert.equal(estimate([ferry('2026-10-19T15:00:00Z')]).cents, 500);
  // The ferry doesn't take or give an OMNY transfer: subway + ferry is both fares.
  assert.equal(estimate([leg('MTA New York City Transit', { at: '2026-10-19T15:00:00Z', mode: 'subway', shortName: 'F' }), ferry(later('2026-10-19T15:00:00Z', 20))]).cents, 800);
});

test('explains each part of a fare, ride by ride', () => {
  const estimate = createFareEstimator(lirrStops.values());
  const at = '2026-10-28T15:00:00Z';
  const lines = estimate([leg('MTA New York City Transit', { at, mode: 'subway', shortName: '7' }), leg('MTA New York City Transit', { at, mode: 'bus', shortName: 'Q44' })]).lines;
  assert.deepEqual(lines, [
    { label: 'MTA 7 train', text: '$3.00', note: 'Includes one free transfer within 2 hours' },
    { label: 'MTA Q44 bus', text: '$0.00', note: 'Free transfer within 2 hours' },
  ]);
});

const { describe, it } = test;

describe('student and low-income fares', () => {
  const at = '2026-11-03T15:00:00Z'; // A Tuesday, 10 AM in New York.
  const place = { name: 'Stop', time: at, location: { lat: 40.7, lng: -73.9 } };
  const ride = (agency, shortName = '7', mode = 'bus') => ({ kind: 'transit', mode, agency: { name: agency }, line: { name: shortName, shortName }, from: place, to: place });
  const estimate = createFareEstimator([]);
  const cents = (rider, ...steps) => estimate(steps, at, rider)?.cents;
  const MTA = 'MTA New York City Transit';
  const NICE = 'Nassau Inter-County Express';
  const SUFFOLK = 'Suffolk County Transit';

  it('rides MTA free for a K-12 student, without a discount for college', () => {
    assert.equal(cents('student', ride(MTA)), 0);
    assert.equal(cents('college', ride(MTA)), 300);
  });

  it('charges a K-12 student NICE\'s pass fare only in its hours', () => {
    assert.equal(cents('student', ride(NICE)), 225);
    const late = { ...ride(NICE), from: { ...place, time: '2026-11-04T03:00:00Z' } };
    assert.equal(cents('student', late), 300);
  });

  it('gives students, K-12 or college, Suffolk\'s student fare', () => {
    assert.equal(cents('student', ride(SUFFOLK)), 125);
    assert.equal(cents('college', ride(SUFFOLK)), 125);
  });

  it('halves MTA for Fair Fares only, and won\'t guess its express fare', () => {
    assert.equal(cents('fairFares', ride(MTA)), 150);
    assert.equal(cents('fairFares', ride(NICE)), 300);
    assert.equal(cents('fairFares', ride(SUFFOLK)), 225);
    assert.equal(estimate([ride(MTA, 'BM1')], at, 'fairFares'), undefined);
  });

  it('says when a line has no discount', () => {
    assert.match(estimate([ride(SUFFOLK)], at, 'fairFares').lines[0].note, /No discount/);
  });
});

const named = (step, from, to) => ({ ...step, from: { ...step.from, name: from }, to: { ...step.to, name: to } });

test('PATH is its own fare, once however many of its trains are taken', () => {
  const path = (at) => leg('Port Authority Trans-Hudson Corporation', { at, mode: 'subway', shortName: 'PATH' });
  assert.equal(estimate([path(OFF_PEAK)]).cents, 325);
  assert.equal(estimate([path(OFF_PEAK), path(later(OFF_PEAK, 20))]).cents, 325);
  assert.equal(estimate([path('2027-02-01T15:00:00Z')]).cents, 350);
  assert.equal(estimate([path(OFF_PEAK), leg('MTA New York City Transit', { at: later(OFF_PEAK, 30), mode: 'subway', shortName: 'E' })]).cents, 625);
});

test('Metro-North costs its zone chart: peak, off-peak, and between stations on one line', () => {
  const { metroNorthFare } = require('../lib/metroNorthFares');
  const ride = (from, to, at, reduced = false) => metroNorthFare({ from, to, departs: at, arrives: later(at, 40), reduced });
  assert.equal(ride('White Plains', 'Grand Central', PEAK).kind, 'peak');
  assert.equal(ride('White Plains', 'Grand Central', OFF_PEAK).kind, 'off-peak');
  assert.ok(ride('White Plains', 'Grand Central', OFF_PEAK).cents < ride('White Plains', 'Grand Central', PEAK).cents);
  assert.ok(ride('White Plains', 'Grand Central', PEAK, true).cents <= ride('White Plains', 'Grand Central', PEAK).cents / 2);
  assert.equal(ride('White Plains', 'Scarsdale', PEAK).kind, 'intermediate');
  // Changing lines in the city has no published fare.
  assert.equal(ride('Scarsdale', 'Yonkers', PEAK), undefined);
  const steps = [named(leg('Metro-North Railroad', { at: OFF_PEAK, mode: 'rail' }), 'White Plains', 'Grand Central')];
  assert.equal(estimate(steps).cents, ride('White Plains', 'Grand Central', OFF_PEAK).cents);
});

test('every Metro-North station has a fare zone, and its tables cover every pair of zones', () => {
  const { hasMetroNorthZone, metroNorthTablesForTests } = require('../lib/metroNorthFares');
  const stops = [...loadAgencyStaticData('metronorth').stopsById.values()].filter(({ name }) => !['Highbridge Yard', 'Springdale MW Facility'].includes(name.trim()));
  assert.deepEqual(stops.filter(({ name }) => !hasMetroNorthZone(name)).map(({ name }) => name), []);
  // The charts read the same both ways.
  for (const table of metroNorthTablesForTests) table.forEach((row, a) => {
    assert.equal(row.length, table.length);
    row.forEach((cents, b) => assert.equal(cents, table[b][a], `row ${a}, column ${b}`));
  });
});
