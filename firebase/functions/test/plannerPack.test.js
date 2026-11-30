const assert = require('node:assert/strict');
const test = require('node:test');
const snapshots = require('../lib/gtfsSnapshots');
const staticData = require('../lib/gtfsStaticData');
const { buildPlannerPack, packedAgency, packedStops, readPackEntries, releasePackedAgency, resetPlannerPackForTests } = require('../lib/plannerPack');
const { decodeRoutingTimetable, encodeRoutingTimetable } = require('../lib/routingTimetable');
const { stationEntrances } = require('../lib/stationEntrances');
const { planTransitTrip, resetTripPlannerForTests } = require('../lib/tripPlanner');
const { resetRunSchedulesForTests, resolveSelectedRun, scheduleVersionForTimetable } = require('../lib/tripRunSchedule');
const { buildTimetable, busFeed, subwayFeed, wednesdayAt } = require('./helpers/routingFeeds');

let files;
let body;
const NOW = wednesdayAt(7, 55);
const reset = () => {
  resetTripPlannerForTests();
  resetPlannerPackForTests();
  resetRunSchedulesForTests();
};
test.before(async () => {
  const [subway, nice] = await Promise.all([buildTimetable('subway', subwayFeed()), buildTimetable('nice', busFeed())]);
  files = { subway: encodeRoutingTimetable(subway), nice: encodeRoutingTimetable(nice) };
});
test.beforeEach(reset);
test.afterEach(reset);

/** The pack of both agencies, as the daily refresh saves it. */
async function savePack(t, versions = { subway: 's1', nice: 'b1' }) {
  const station = decodeRoutingTimetable(files.nice).stopIds[0];
  const version = t.mock.method(staticData, 'agencySnapshotVersion', (id) => versions[id] ?? null);
  const read = t.mock.method(staticData, 'readRoutingTimetableFile', async (id) => files[id] ?? null);
  const load = t.mock.method(staticData, 'loadAgencyStaticData', (id) => ({ entrancesByStation: id === 'nice' ? new Map([[station, [{ lat: 40.8, lon: -73.9 }]]]) : new Map() }));
  ({ body } = await buildPlannerPack(['subway', 'nice', 'lirr']));
  for (const mocked of [version, read, load]) mocked.mock.restore();
  return { station };
}

/** A cold planner: nothing hydrated, and these snapshots published. */
function cold(t, published) {
  const prepared = [];
  t.mock.method(Date, 'now', () => NOW);
  t.mock.method(snapshots, 'currentSnapshotVersion', async (id) => published[id] ?? null);
  const reads = t.mock.method(snapshots, 'readPlannerPackObject', async () => body);
  t.mock.method(staticData, 'prepareAgencyStaticData', async (id) => void prepared.push(id));
  t.mock.method(staticData, 'isAgencyAvailable', () => false);
  return { prepared, reads: () => reads.mock.callCount() };
}

const request = { origin: { lat: 40.7195, lng: -73.903, label: 'Origin' }, destination: { lat: 40.72, lng: -73.8795, label: 'Destination' }, time: { mode: 'now' }, preference: 'fastest', modes: ['bus'], ferry: false };
const plan = () => planTransitTrip({ request, origin: request.origin, destination: request.destination, nowMs: NOW });

test('a cold planner plans from the pack alone, with runs that resolve', async (t) => {
  const { station } = await savePack(t);
  const fixture = cold(t, { subway: 's1', nice: 'b1' });
  const trips = await plan();
  assert.ok(trips.length > 0);
  assert.ok(!fixture.prepared.includes('subway') && !fixture.prepared.includes('nice'));
  assert.equal(fixture.reads(), 1);
  assert.equal(staticData.agencySnapshotVersion('nice'), 'b1');
  const { runRef } = trips[0].steps.find((step) => step.departures).departures[0];
  assert.equal(runRef.scheduleVersion, scheduleVersionForTimetable(decodeRoutingTimetable(files.nice)));
  const run = await resolveSelectedRun(runRef);
  assert.ok(run.stops.every((stop) => stop.stopSequence !== undefined));
  assert.deepEqual(stationEntrances('nice', station).map(({ lat, lon }) => ({ lat, lon })), [{ lat: 40.8, lon: -73.9 }]);
});

test('the pack plans the same trips as the snapshots', async (t) => {
  await savePack(t);
  cold(t, { subway: 's1', nice: 'b1' });
  const packed = await plan();
  reset();
  t.mock.restoreAll();
  t.mock.method(Date, 'now', () => NOW);
  t.mock.method(staticData, 'prepareAgencyStaticData', async () => undefined);
  t.mock.method(staticData, 'isAgencyAvailable', (id) => id in files);
  t.mock.method(staticData, 'agencySnapshotVersion', (id) => ({ subway: 's1', nice: 'b1' })[id] ?? null);
  t.mock.method(staticData, 'readRoutingTimetableFile', async (id) => files[id]);
  // The test feeds' made-up entrance is only in the pack.
  const unmarked = JSON.parse(JSON.stringify(packed, (key, value) => (key === 'boardEntrances' || key === 'alightEntrances' ? undefined : value)));
  assert.deepEqual(unmarked, JSON.parse(JSON.stringify(await plan())));
});

test('an agency the pack has an older snapshot of is prepared instead', async (t) => {
  await savePack(t);
  const fixture = cold(t, { subway: 's1', nice: 'b2' });
  await plan();
  assert.ok(fixture.prepared.includes('nice') && !fixture.prepared.includes('subway'));
  assert.equal(staticData.agencySnapshotVersion('nice'), null);
});

test('an agency in use from the pack stays while its published version cannot be read', async (t) => {
  await savePack(t);
  const published = { nice: 'b1' };
  cold(t, published);
  const first = await packedAgency('nice');
  assert.equal([...packedStops(first)].length, first.timetable.stopIds.length);
  delete published.nice;
  assert.equal(await packedAgency('nice'), first);
  releasePackedAgency('nice');
  assert.equal(await packedAgency('nice'), null);
});

test('a missing or unreadable pack means the snapshots', async (t) => {
  for (const bad of [null, Buffer.from([255, 255, 255, 255, 1])]) {
    body = bad;
    reset();
    const fixture = cold(t, { subway: 's1', nice: 'b1' });
    await plan();
    assert.ok(fixture.prepared.includes('subway') && fixture.prepared.includes('nice'));
    t.mock.restoreAll();
  }
});

test('a truncated pack is refused, and one without stop sequences gains them', async (t) => {
  await savePack(t);
  assert.throws(() => readPackEntries(body.subarray(0, body.length - 1)), /truncated/);
  const full = decodeRoutingTimetable(files.nice);
  const { tripSequenceStart: _starts, tripStopSequence: _sequences, ...legacy } = full;
  const saved = files;
  files = { nice: encodeRoutingTimetable(legacy) };
  try {
    // Each trip's rows, as its route file has them.
    const byTrip = new Map();
    let trip = 0;
    let base = 0;
    for (const pattern of full.patterns) {
      for (let index = 0; index < pattern.tripCount; index += 1, trip += 1) {
        byTrip.set(full.tripIds[trip], Array.from({ length: pattern.stopCount }, (_, at) => ({ stopId: full.stopIds[full.patternStops[base + at]], stopSequence: full.tripStopSequence[full.tripSequenceStart[trip] + at] })));
      }
      base += pattern.stopCount;
    }
    t.mock.method(staticData, 'loadRouteStopTimes', async () => ({ byTrip }));
    await savePack(t);
    const { header, file } = readPackEntries(body).get('nice');
    const packed = decodeRoutingTimetable(file);
    assert.deepEqual([...packed.tripStopSequence], [...full.tripStopSequence]);
    assert.equal(header.scheduleVersion, scheduleVersionForTimetable(legacy));
  } finally {
    files = saved;
  }
});
