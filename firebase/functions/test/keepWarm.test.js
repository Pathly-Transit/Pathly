const assert = require('node:assert/strict');
const test = require('node:test');
const { isKeepWarmCall, keepWarm, setKeepWarmVerifierForTests } = require('../lib/keepWarm');

const ACCOUNT = 'runtime@example.iam.gserviceaccount.com';
test.afterEach(() => setKeepWarmVerifierForTests(undefined));

test('only a token from our own service account is a keep-warm call', async () => {
  setKeepWarmVerifierForTests(async (token) => {
    if (token === 'forged') throw new Error('bad signature');
    return token === 'ours' ? ACCOUNT : 'someone@example.com';
  });
  assert.equal(await isKeepWarmCall({ keepWarm: 'ours' }, ACCOUNT), true);
  for (const data of [null, undefined, {}, { warmup: true }, { keepWarm: true }, { keepWarm: 'forged' }, { keepWarm: 'theirs' }, { keepWarm: 'x'.repeat(5000) }]) {
    assert.equal(await isKeepWarmCall(data, ACCOUNT), false);
  }
});

test('a token that is not one is refused by the real check', async () => {
  assert.equal(await isKeepWarmCall({ keepWarm: 'not-a-token' }, ACCOUNT), false);
});

test('a warm server is warmed again only after a while, and a failed warm-up is tried again', async () => {
  let warmed = 0;
  const warm = async () => { warmed += 1; };
  await assert.rejects(keepWarm(async () => { throw new Error('storage'); }, 0));
  await keepWarm(warm, 0);
  await keepWarm(warm, 29 * 60_000);
  assert.equal(warmed, 1);
  await keepWarm(warm, 30 * 60_000);
  assert.equal(warmed, 2);
});
