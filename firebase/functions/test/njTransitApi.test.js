const assert = require('node:assert/strict');
const test = require('node:test');

const { fetchUpstream, njtConfigured, njtUrl, resetNjtTokensForTests } = require('../lib/njTransitApi');
const { AGENCY_CONFIGS } = require('../lib/gtfsAgencies');
const { agencyIdsForStep } = require('../lib/tripAgencies');

test.beforeEach(() => {
  resetNjtTokensForTests();
  process.env.NJ_TRANSIT_USERNAME = 'rider';
  process.env.NJ_TRANSIT_PASSWORD = 'secret';
});
test.afterEach(() => {
  delete process.env.NJ_TRANSIT_USERNAME;
  delete process.env.NJ_TRANSIT_PASSWORD;
});

/** A fake NJ Transit API: answers tokens, then feed calls that carry the right one. */
function fakeApi({ rejectFirstFeed = false } = {}) {
  const calls = [];
  let issued = 0;
  let rejected = !rejectFirstFeed;
  const fetchImpl = async (url, init) => {
    const fields = Object.fromEntries(init.body.entries());
    calls.push({ url, method: init.method, fields });
    if (url.endsWith('/getToken') || url.endsWith('/authenticateUser')) {
      issued += 1;
      return new Response(JSON.stringify({ Authenticated: 'True', UserToken: `token-${issued}` }), { status: 200 });
    }
    if (!rejected) {
      rejected = true;
      return new Response('expired', { status: 401 });
    }
    return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  };
  return { calls, fetchImpl };
}

test('an njt:// URL is a token-authenticated POST, and the token is kept', async () => {
  const { calls, fetchImpl } = fakeApi();
  const first = await fetchUpstream(njtUrl('rail', 'getTripUpdates'), {}, fetchImpl);
  assert.equal(first.status, 200);
  await fetchUpstream(njtUrl('rail', 'getVehiclePositions'), {}, fetchImpl);
  assert.deepEqual(calls.map((call) => call.url), [
    'https://raildata.njtransit.com/api/GTFSRT/getToken',
    'https://raildata.njtransit.com/api/GTFSRT/getTripUpdates',
    'https://raildata.njtransit.com/api/GTFSRT/getVehiclePositions',
  ]);
  assert.deepEqual(calls[0].fields, { username: 'rider', password: 'secret' });
  assert.deepEqual(calls[1].fields, { token: 'token-1' });
  assert.ok(calls.every((call) => call.method === 'POST'));
});

test('a token the API refuses is traded for a fresh one once', async () => {
  const { calls, fetchImpl } = fakeApi({ rejectFirstFeed: true });
  const response = await fetchUpstream(njtUrl('bus', 'getGTFS'), {}, fetchImpl);
  assert.equal(response.status, 200);
  assert.deepEqual(calls.map((call) => call.url.replace('https://pcsdata.njtransit.com/api/GTFSG2/', '')), ['authenticateUser', 'getGTFS', 'authenticateUser', 'getGTFS']);
  assert.deepEqual(calls[3].fields, { token: 'token-2' });
});

test('plain URLs pass straight through, and no account means not configured', async () => {
  const seen = [];
  await fetchUpstream('https://example.test/feed', {}, async (url) => {
    seen.push(url);
    return new Response('');
  });
  assert.deepEqual(seen, ['https://example.test/feed']);
  delete process.env.NJ_TRANSIT_PASSWORD;
  assert.equal(njtConfigured('rail'), false);
  await assert.rejects(fetchUpstream(njtUrl('rail', 'getAlerts'), {}, async () => new Response('')), /not configured/);
});

test('NJ Transit rail and bus are agencies of their own, and Google steps find them', () => {
  assert.equal(AGENCY_CONFIGS.njtrail.staticFeedUrl, 'njt://rail/getGTFS');
  assert.equal(AGENCY_CONFIGS.njtbus.liveFeedSecret, 'NJ_TRANSIT_PASSWORD');
  assert.deepEqual(agencyIdsForStep({ agency: { name: 'NJ TRANSIT' }, mode: 'rail' }), ['njtrail', 'njtbus']);
  assert.deepEqual(agencyIdsForStep({ agency: { name: 'NJ Transit' }, mode: 'bus' }), ['njtbus', 'njtrail']);
});
