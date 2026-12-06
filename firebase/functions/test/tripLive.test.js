const assert = require('node:assert/strict');
const test = require('node:test');

const { addConnections, addLiveStatus, alertAffectsLeg, detourAffectingLeg, disruptedLines, legSkips, isSameTrip, legDisruption, legLiveFrom, plannedLegLive, liveTripStatus } = require('../lib/tripLive');

const at = (minutes) => new Date(Date.UTC(2026, 9, 26, 16, 0) + minutes * 60_000).toISOString();
const seconds = (minutes) => Math.round(Date.parse(at(minutes)) / 1000);
const transit = (fromMinutes, toMinutes, extra = {}) => ({
  kind: 'transit',
  from: { name: 'A', location: { lat: 0, lng: 0 }, time: at(fromMinutes) },
  to: { name: 'B', location: { lat: 0, lng: 0 }, time: at(toMinutes) },
  ...extra,
});
const walk = (minutes) => ({ kind: 'walk', durationSeconds: minutes * 60, distanceMeters: 0, toName: 'B', path: [] });
const REF = { agencyId: 'lirr', routeId: '1', tripId: 'GO202_26_2', boardStopId: 'board', alightStopId: 'alight' };
const entity = (tripUpdate) => ({ id: 'e', tripUpdate });

test('legacy preview receives only fresh selected-run facts and legacy references stay untracked', async () => {
  const observation = { state: 'fresh', status: 'predicted', departs: at(4), arrives: at(34), departureDelaySeconds: 240, arrivalDelaySeconds: 240 };
  assert.deepEqual(plannedLegLive(observation), { status: 'tracked', departs: at(4), arrives: at(34), delaySeconds: 240 });
  assert.equal(plannedLegLive({ ...observation, state: 'stale' }), undefined);
  assert.equal(plannedLegLive({ ...observation, state: 'unknown' }), undefined);
  assert.equal(plannedLegLive({ ...observation, arrivalInferred: true }), undefined);
  assert.equal(plannedLegLive({ state: 'fresh', status: 'no-data' }), undefined);
  assert.deepEqual(plannedLegLive({ state: 'fresh', status: 'cancelled' }), { status: 'cancelled' });
  assert.equal(await liveTripStatus(REF, transit(0, 30)), undefined);
});

test('a live trip_id names its timetable trip, including the subway feed\'s shortened ids', () => {
  assert.equal(isSameTrip('GO202_26_2', 'GO202_26_2'), true);
  assert.equal(isSameTrip('ASP26GEN-1038-Sunday-00_000600_1..S03R', '000600_1..S03R'), true);
  assert.equal(isSameTrip('ASP26GEN-1038-Sunday-00_000600_1..S03R', '0600_1..S03R'), false);
  assert.equal(isSameTrip('GO202_26_2', ''), false);
  // The live feed often leaves off the routing at the end of the timetable's id.
  assert.equal(isSameTrip('AFA26GEN-L-2024-S300_096400_L..S16R', '096400_L..S'), true);
  assert.equal(isSameTrip('AFA26GEN-L-2024-S300_096400_L..S16R', '096400_L..N'), false);
  assert.equal(isSameTrip('AFA26GEN-L-2024-S300_096400_L..S16R', '096400_L'), false);
});

test('a leg takes its live departure and arrival from its own trip\'s stops', () => {
  const live = legLiveFrom([
    entity({ trip: { tripId: 'other' }, stopTimeUpdate: [{ stopId: 'board', departure: { time: seconds(0) } }] }),
    entity({ trip: { tripId: 'GO202_26_2' }, stopTimeUpdate: [{ stopId: 'board', departure: { time: seconds(4) } }, { stopId: 'alight', arrival: { time: seconds(34) } }] }),
  ], REF, transit(0, 30));
  assert.deepEqual(live, { status: 'tracked', departs: at(4), arrives: at(34), delaySeconds: 240 });
});

test('a delay alone moves the planned time, and another platform of the same station counts', () => {
  const live = legLiveFrom(
    [entity({ trip: { tripId: 'GO202_26_2' }, stopTimeUpdate: [{ stopId: 'board-2', departure: { delay: -60 } }] })],
    REF,
    transit(0, 30),
    { stationOf: (stopId) => stopId.replace(/-\d$/, '') },
  );
  assert.deepEqual(live, { status: 'tracked', departs: at(-1), delaySeconds: -60 });
});

test('a cancelled trip or a skipped stop says so; a trip the feed doesn\'t carry says nothing', () => {
  assert.deepEqual(legLiveFrom([entity({ trip: { tripId: 'GO202_26_2', scheduleRelationship: 3 } })], REF, transit(0, 30)), { status: 'cancelled' });
  assert.deepEqual(
    legLiveFrom([entity({ trip: { tripId: 'GO202_26_2' }, stopTimeUpdate: [{ stopId: 'alight', scheduleRelationship: 1 }] })], REF, transit(0, 30)),
    { status: 'skips-stop' },
  );
  assert.equal(legLiveFrom([entity({ trip: { tripId: 'other' } })], REF, transit(0, 30)), undefined);
  assert.equal(legLiveFrom([entity({ trip: { tripId: 'GO202_26_2' }, stopTimeUpdate: [{ stopId: 'elsewhere', departure: { time: seconds(1) } }] })], REF, transit(0, 30)), undefined);
});

test('a selected trip missing from the feed never borrows the nearest other run', () => {
  const ref = { ...REF, routeId: '7', tripId: 'not-in-the-feed' };
  const live = legLiveFrom([entity({
    trip: { tripId: 'running', routeId: '7' },
    stopTimeUpdate: [{ stopId: 'board', departure: { time: seconds(2) } }, { stopId: 'alight', arrival: { time: seconds(22) } }],
  })], ref, transit(0, 20));
  assert.equal(live, undefined);
});

test("without a trip id, the line's live trip leaving nearest the planned time is the leg's", () => {
  const ref = { agencyId: 'suffolk', routeId: '62', boardStopId: 'board', alightStopId: 'alight' };
  const trip = (tripId, routeId, boardMinutes, stops = ['board', 'alight']) => entity({
    trip: { tripId, routeId },
    stopTimeUpdate: stops.map((stopId, index) => ({ stopId, departure: { time: seconds(boardMinutes + index * 20) } })),
  });
  const entities = [
    trip('far', '62', 30),
    trip('other-line', '51', 1),
    trip('wrong-way', '62', 1, ['alight', 'board']),
    trip('near', '62', 3),
    trip('next', '62', 9),
  ];
  assert.deepEqual(legLiveFrom(entities, ref, transit(0, 20)), { status: 'tracked', departs: at(3), arrives: at(23), delaySeconds: 180 });
  // Nothing within a few minutes of the plan: no guess.
  assert.equal(legLiveFrom([trip('far', '62', 30)], ref, transit(0, 20)), undefined);
  // A live update that leaves route_id out is placed by the timetable.
  assert.equal(legLiveFrom([entity({ trip: { tripId: 't' }, stopTimeUpdate: [{ stopId: 'board', departure: { time: seconds(1) } }, { stopId: 'alight', arrival: { time: seconds(21) } }] })], ref, transit(0, 20), { routeOf: () => '62' }).departs, at(1));
});

test('connections are judged after the walk between legs, with live times where known', () => {
  // 5 minutes between legs, a 4-minute walk: 1 minute spare is tight.
  const tight = [transit(0, 20), walk(4), transit(25, 40)];
  addConnections(tight);
  assert.deepEqual(tight[2].connection, { status: 'tight', spareSeconds: 60 });

  // The first leg running 3 minutes late now misses the second.
  const missed = [transit(0, 20, { live: { status: 'tracked', arrives: at(23) } }), walk(4), transit(25, 40)];
  addConnections(missed);
  assert.deepEqual(missed[2].connection, { status: 'missed', spareSeconds: -120 });

  // Plenty of time: no connection note.
  const easy = [transit(0, 20), walk(2), transit(30, 40)];
  addConnections(easy);
  assert.equal(easy[2].connection, undefined);

  // A cancelled leg is the problem itself, not its connection.
  const cancelled = [transit(0, 20), transit(20, 40, { live: { status: 'cancelled' } })];
  addConnections(cancelled);
  assert.equal(cancelled[1].connection, undefined);
});

test('rail/platform minimum transfer time is subtracted without charging visible walk slack twice', () => {
  const rail = [transit(0, 20), transit(22, 40, { minimumTransferSeconds: 180 })];
  addConnections(rail);
  assert.deepEqual(rail[1].connection, { status: 'missed', spareSeconds: -60 });
  const boundary = [transit(0, 20), transit(23, 40, { minimumTransferSeconds: 180 })];
  addConnections(boundary);
  assert.deepEqual(boundary[1].connection, { status: 'tight', spareSeconds: 0 });
  const visibleWalk = [transit(0, 20), walk(4), transit(25, 40, { minimumTransferSeconds: 0 })];
  addConnections(visibleWalk);
  assert.deepEqual(visibleWalk[2].connection, { status: 'tight', spareSeconds: 60 });
  const omittedWalk = [transit(0, 20), transit(25, 40, { minimumTransferSeconds: 240 })];
  addConnections(omittedWalk);
  assert.deepEqual(omittedWalk[1].connection, { status: 'tight', spareSeconds: 60 });
});

test('only legs leaving soon are looked up, and a slow feed doesn\'t hold up the trip', async () => {
  const now = Date.parse(at(0));
  const soon = transit(10, 30);
  const later = transit(180, 200);
  const slow = transit(15, 35);
  const refs = new Map([[soon, REF], [later, REF], [slow, { ...REF, tripId: 'slow' }]]);
  const looked = [];
  const lookup = (ref, step) => {
    looked.push(step);
    return ref.tripId === 'slow' ? new Promise(() => undefined) : Promise.resolve({ status: 'tracked', departs: at(12) });
  };
  const started = Date.now();
  const [trip] = await addLiveStatus([{ steps: [soon, later, slow] }], 200, now, lookup, (step) => refs.get(step), async () => []);
  assert.ok(Date.now() - started < 2_000);
  assert.deepEqual(looked, [soon, slow]);
  assert.deepEqual(trip.steps[0].live, { status: 'tracked', departs: at(12) });
  assert.equal(trip.steps[1].live, undefined);
  assert.equal(trip.steps[2].live, undefined);
});

test("every matched leg carries its line's service alerts, looked up once per line", async () => {
  const now = Date.parse(at(0));
  const soon = transit(10, 30);
  const later = transit(180, 200);
  const other = transit(40, 50);
  const unmatched = transit(60, 70);
  const refs = new Map([[soon, REF], [later, { ...REF, tripId: 'later' }], [other, { ...REF, routeId: '2' }]]);
  const asked = [];
  const alert = { id: 'a1', header: 'Delays', description: 'Signal problems', kind: 'delays', label: 'Delays', warning: true, upcoming: false, periods: [], stopIds: [], mtaType: null };
  const alertsFor = async (ref) => {
    asked.push(ref.routeId);
    return ref.routeId === '1' ? [alert] : [];
  };
  const [trip] = await addLiveStatus([{ steps: [soon, later, other, unmatched] }], 200, now, async () => undefined, (step) => refs.get(step), alertsFor);
  assert.deepEqual(asked.sort(), ['1', '2']);
  const legAlert = { id: 'a1', header: 'Delays', description: 'Signal problems', label: 'Delays', warning: true, upcoming: false };
  assert.deepEqual(trip.steps[0].alerts, [legAlert]);
  assert.deepEqual(trip.steps[1].alerts, [legAlert]);
  assert.equal(trip.steps[2].alerts, undefined);
  assert.equal(trip.steps[3].alerts, undefined);
});

test('only alerts that touch the ride itself are kept for it', () => {
  const ride = transit(60, 90);
  const ref = { ...REF, stopIdsBetween: ['mid'] };
  const seconds = (minutes) => Date.parse(at(minutes)) / 1000;
  const alert = (fields) => ({ id: 'a', header: 'h', description: null, kind: 'detour', label: 'Detour in effect', warning: true, upcoming: false, periods: [], stopIds: [], mtaType: null, ...fields });
  assert.equal(alertAffectsLeg(alert({}), ride, ref), true, 'a line-wide disruption');
  assert.equal(alertAffectsLeg(alert({ kind: 'notice' }), ride, ref), false, 'a notice');
  assert.equal(alertAffectsLeg(alert({ kind: 'extra' }), ride, ref), false, 'extra service');
  assert.equal(alertAffectsLeg(alert({ periods: [{ start: seconds(60 * 24 * 3), end: seconds(60 * 24 * 4) }], upcoming: true }), ride, ref), false, 'planned for another day');
  assert.equal(alertAffectsLeg(alert({ periods: [{ start: seconds(0), end: seconds(30) }] }), ride, ref), false, 'over before the ride');
  assert.equal(alertAffectsLeg(alert({ periods: [{ start: seconds(80), end: 0 }], upcoming: true }), ride, ref), true, 'starting during the ride');
  assert.equal(alertAffectsLeg(alert({ stopIds: ['elsewhere'] }), ride, ref), false, 'at a stop the ride skips');
  assert.equal(alertAffectsLeg(alert({ stopIds: ['board'] }), ride, ref), true, 'where the rider boards');
  assert.equal(alertAffectsLeg(alert({ stopIds: ['mid'] }), ride, ref), true, 'a stop on the way');
  assert.equal(alertAffectsLeg(alert({ stopIds: ['A27N'] }), ride, { ...ref, boardStopId: 'A27S' }), true, "a subway platform's station");
});

// The F southbound sent along the A after Jay St, skipping Bergen St and Carroll St.
const detourStop = (stopId, name) => ({ stopId, name, lat: 40.69, lon: -73.99 });
const F_DETOUR = {
  directionId: 1,
  from: 'A41S',
  to: null,
  stops: [detourStop('A41S', 'Jay St'), detourStop('A42S', 'Hoyt-Schermerhorn Sts'), detourStop('A55S', 'Euclid Av')],
  path: [],
  skipped: [detourStop('F20S', 'Bergen St'), detourStop('F21S', 'Carroll St')],
  skippedPath: [],
};
const F_REF = { agencyId: 'subway', routeId: 'F', boardStopId: 'F18S', alightStopId: 'F21S', stopIdsBetween: ['A41S', 'F20S'] };

test('a ride to a station live trains are skipping is told where they run instead', () => {
  const alert = detourAffectingLeg([F_DETOUR], F_REF);
  assert.equal(alert.header, 'Trains are running via Hoyt-Schermerhorn Sts to Euclid Av');
  assert.equal(alert.description, "Live trains aren't stopping at Carroll St right now, so this ride won't go as planned.");
  assert.equal(alert.warning, true);
  assert.equal(detourAffectingLeg([F_DETOUR], { ...F_REF, alightStopId: 'A41S', stopIdsBetween: [] }), null, 'a ride that gets off before the detour');
  assert.equal(detourAffectingLeg([F_DETOUR], { ...F_REF, boardStopId: 'F21N', alightStopId: 'F18N' }), null, 'the other direction');
});

test('a bus ride only passing a detour that comes back to the line still gets there; one getting off inside it does not', () => {
  const around = {
    directionId: 0, from: 'E3', to: 'E5', kind: 'gps',
    stops: [detourStop('E3', 'Stop 3'), detourStop('E5', 'Stop 5')],
    path: [], skippedPath: [], skipped: [detourStop('E4', 'Stop 4')],
  };
  const ride = { agencyId: 'bk', routeId: 'B1', directionId: 0, boardStopId: 'E1', alightStopId: 'E7', stopIdsBetween: ['E2', 'E3', 'E4', 'E5', 'E6'] };
  assert.equal(detourAffectingLeg([around], ride), null);
  const alert = detourAffectingLeg([around], { ...ride, alightStopId: 'E4', stopIdsBetween: ['E2', 'E3'] });
  assert.equal(alert.header, 'Buses are detouring around Stop 4');
  assert.equal(alert.description, "Live buses aren't stopping at Stop 4 right now, so this ride won't go as planned.");
});

test('a soon ride through a detour is out, so the planner looks around its line; a later one is left to the timetable', async () => {
  const now = Date.parse(at(0));
  const onF = { liveRoute: { agencyId: 'subway', routeId: 'F' } };
  const soon = transit(10, 30, onF);
  const later = transit(240, 260, onF);
  const refs = new Map([[soon, F_REF], [later, F_REF]]);
  const [trip] = await addLiveStatus([{ steps: [soon, later] }], 200, now, async () => undefined, (step) => refs.get(step), async () => [], async () => [F_DETOUR]);
  assert.equal(legDisruption(trip.steps[0]), 'out');
  assert.equal(trip.steps[0].alerts[0].label, 'Detour');
  assert.equal(legDisruption(trip.steps[1]), null);
  assert.equal(trip.steps[1].alerts, undefined);
  assert.deepEqual([...disruptedLines([trip])], ['subway:F']);
});

test("a ride's skipped stops are marked, and one only passing them still goes, told which it misses", async () => {
  const around = {
    directionId: 0, from: 'E3', to: 'E5', kind: 'gps',
    stops: [detourStop('E3', 'Stop 3'), detourStop('E5', 'Stop 5')],
    path: [], skippedPath: [], skipped: [detourStop('E4', 'Stop 4')],
  };
  const ref = { agencyId: 'bk', routeId: 'B1', directionId: 0, boardStopId: 'E1', alightStopId: 'E7', stopIdsBetween: ['E2', 'E3', 'E4', 'E5', 'E6'] };
  assert.deepEqual(legSkips([around], ref, 5), { stops: [2] });
  assert.deepEqual(legSkips([around], { ...ref, alightStopId: 'E4', stopIdsBetween: ['E2', 'E3'] }, 2), { to: true });
  assert.equal(legSkips([around], { ...ref, directionId: 1 }, 5), null);

  const now = Date.parse(at(0));
  const stop = (name) => ({ name, location: { lat: 0, lng: 0 }, time: at(15) });
  const ride = transit(10, 30, { liveRoute: { agencyId: 'bk', routeId: 'B1' }, stops: ['Stop 2', 'Stop 3', 'Stop 4', 'Stop 5', 'Stop 6'].map(stop) });
  const [trip] = await addLiveStatus([{ steps: [ride] }], 200, now, async () => undefined, () => ref, async () => [], async () => [around]);
  assert.deepEqual(trip.steps[0].skipped, { stops: [2] });
  assert.equal(legDisruption(trip.steps[0]), null);
  assert.equal(trip.steps[0].alerts[0].header, "Buses aren't stopping at Stop 4 right now");
  assert.equal(trip.steps[0].alerts[0].label, 'Skipping stops');
});
