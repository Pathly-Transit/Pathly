const assert = require('node:assert/strict');
const test = require('node:test');

const { getRouteTransfers, LINE_INDEX_FORMAT, listLines, searchRoutes } = require('../lib/gtfsDiscovery');

// Bowling Green, Lower Manhattan.
const MANHATTAN = [40.7046, -74.0139];

test('searching "1" puts the 1 train first', async () => {
  const routes = await searchRoutes('1', ...MANHATTAN);
  assert.ok(routes.length > 0);
  assert.equal(routes[0].agencyId, 'subway');
  assert.equal(routes[0].shortName, '1');
  assert.ok(routes[0].direction1 || routes[0].direction0, 'it carries a stop to open at');
});

test('a branch name finds the LIRR line', async () => {
  const routes = await searchRoutes('port jeff', 40.9203, -73.1285);
  assert.ok(routes.some((route) => route.agencyId === 'lirr' && route.routeId === '10'));
});

test('Metro-North branch names and agency terms find discoverable lines', async () => {
  const hudson = await searchRoutes('Hudson', 41.6, -73.9);
  assert.ok(hudson.some((route) => route.agencyId === 'metronorth' && route.routeId === '1'));
  const mnr = await searchRoutes('MNR', 41.6, -73.9);
  assert.ok(mnr.length > 0);
  assert.ok(mnr.every((route) => route.agencyId === 'metronorth'));
});

test("the app's line list names every Metro-North line, so the app can find it by name", async () => {
  await searchRoutes('Hudson', 41.6, -73.9);
  const names = listLines().filter((line) => line.agencyId === 'metronorth').map((line) => line.routeName);
  for (const name of ['Hudson', 'Harlem', 'New Haven', 'New Canaan', 'Danbury', 'Waterbury']) assert.ok(names.includes(name), name);
  // The list saved before Metro-North was format 1; a deploy must not keep serving it.
  assert.ok(LINE_INDEX_FORMAT >= 2);
});

test('a query matching nothing finds nothing', async () => {
  assert.deepEqual(await searchRoutes('zzzz', ...MANHATTAN), []);
});

test('Times Sq on the 1 lists other subway lines as transfers', async () => {
  const transfers = await getRouteTransfers('subway', '1', 0);
  const entries = Object.entries(transfers);
  assert.ok(entries.length > 0);
  const timesSq = entries.find(([stopId]) => stopId.startsWith('127'));
  assert.ok(timesSq, 'Times Sq-42 St has transfers');
  const names = timesSq[1].map((transfer) => transfer.shortName);
  for (const line of ['2', '3', '7', 'N', 'Q']) assert.ok(names.includes(line), `${line} at Times Sq (${names.join(' ')})`);
  assert.ok(!timesSq[1].some((transfer) => transfer.agencyId === 'subway' && transfer.routeId === '1'), 'not the line itself');
});

test('a line is a transfer only at the stop nearest to where it calls', async () => {
  const stops = async (agencyId, routeId, name) => Object.entries(await getRouteTransfers(agencyId, routeId, 0)).filter(([, transfers]) => transfers.some(({ shortName }) => shortName === name)).map(([stopId]) => stopId);
  // The 50 St stations on Broadway and 8 Av are a block apart, with no passage between them.
  assert.ok(!(await stops('subway', '1', 'E')).some((stopId) => stopId.startsWith('126')));
  // A bus stopping on both sides of Stony Brook's station only transfers at the nearest stop.
  const { loadAgencyStaticData } = require('../lib/gtfsStaticData');
  const suffolk51 = [...loadAgencyStaticData('suffolk').routesById.values()].find(({ shortName }) => shortName === '51').routeId;
  const byStop = await getRouteTransfers('suffolk', suffolk51, 0);
  const nearStation = Object.values(byStop).filter((transfers) => transfers.some(({ shortName }) => shortName === 'Ronkonkoma Branch'));
  assert.equal(nearStation.length, 1);
});

test('a mode or agency word lists that kind of line ("subway", "lirr")', async () => {
  const subway = await searchRoutes('subway', ...MANHATTAN);
  assert.ok(subway.length > 6, 'more than the old cap of six');
  assert.ok(subway.every((route) => route.agencyId === 'subway'));
  assert.deepEqual(subway.slice(0, 3).map((route) => route.shortName), ['1', '2', '3']);
  const lirr = await searchRoutes('lirr', 40.9203, -73.1285);
  assert.ok(lirr.some((route) => route.routeId === '10'), 'Port Jefferson Branch');
});
