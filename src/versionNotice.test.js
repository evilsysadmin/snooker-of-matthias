import test from 'node:test';
import assert from 'node:assert/strict';
import { canShowUpdateNotice, createVersionWatcher, readDeployedDetails, readDeployedRelease, trustedRelease } from './versionNotice.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const valid = (sha) => ({
  schema: 1, application: 'snooker-of-matthias', environment: 'staging',
  authentication: { provider: 'shadowops-id', audience: 'snooker', required: true },
  source_sha: sha,
});

test('update banner waits for a fully idle cue, not just stationary balls', () => {
  const resting = { moving: false, charging: false, pointerStroke: false, strokeAnimation: false };
  assert.equal(canShowUpdateNotice(resting), true);
  for (const active of ['moving', 'charging', 'pointerStroke', 'strokeAnimation']) {
    assert.equal(canShowUpdateNotice({ ...resting, [active]: true }), false,
      active + ' must defer an update until the complete stroke finishes');
  }
  assert.equal(canShowUpdateNotice({ ...resting, charging: true, pointerStroke: true }), false);
  assert.equal(canShowUpdateNotice(resting), true, 'cancelled stroke may reveal the waiting notice');
});

test('only audited app and isolated Identity metadata can set a version', () => {
  assert.equal(trustedRelease(valid(A)), true);
  for (const edit of [
    { schema: 2 }, { application: 'other-app' },
    { environment: 'production' }, { source_sha: 'untrusted' },
    { authentication: { ...valid(A).authentication, audience: 'football' } },
    { authentication: { ...valid(A).authentication, required: false } },
  ]) assert.equal(trustedRelease({ ...valid(A), ...edit }), false);
  assert.equal(trustedRelease(null), false);
});

test('fetch stays authenticated, same origin and cache-bypassing', async () => {
  let args;
  const fetched = await readDeployedRelease(async (...value) => {
    args = value;
    return {
      ok: true,
      headers: new Headers({ 'content-type': 'application/json; charset=utf-8' }),
      json: async () => valid(A),
    };
  });
  assert.equal(fetched, A);
  assert.equal(args[0], '/release.json');
  assert.equal(args[1].credentials, 'same-origin');
  assert.equal(args[1].cache, 'no-store');
  assert.equal(args[1].headers.Accept, 'application/json');
});

test('local dev 404, Identity HTML and bad release metadata are ignored', async () => {
  const response = (ok, type, json) => ({
    ok, headers: new Headers({ 'content-type': type }), json: async () => json,
  });
  assert.equal(await readDeployedRelease(async () => response(false, 'application/json', valid(A))), null);
  assert.equal(await readDeployedRelease(async () => response(true, 'text/html', valid(A))), null);
  assert.equal(await readDeployedRelease(async () => response(true, 'application/json', valid('bad'))), null);
});

test('first release is baseline, then notify once per published SHA', async () => {
  let sha = A;
  const notified = [];
  let timer;
  const watcher = createVersionWatcher({
    readRelease: async () => sha,
    onAvailable: () => notified.push(sha),
    repeat: (fn, ms) => { assert.equal(ms, 90_000); timer = fn; return 7; },
    cancel: (id) => assert.equal(id, 7),
  });
  watcher.start();
  await watcher.check(); // start's immediate check may already be in flight
  assert.deepEqual(notified, [], 'loading the current build does not prompt');
  sha = B;
  await timer();
  assert.deepEqual(notified, [B]);
  await timer();
  assert.deepEqual(notified, [B], 'same release does not nag');
  sha = C;
  await timer();
  assert.deepEqual(notified, [B, C], 'newer release can prompt again');
  watcher.stop();
  await timer();
  assert.deepEqual(notified, [B, C], 'stopped watcher is inert');
});

test('Más tarde re-offers the same stale release after 30 minutes, not every poll', async () => {
  let tick = 10_000;
  let sha = A;
  let interval;
  const notices = [];
  const watcher = createVersionWatcher({
    sourceSha: A,
    readRelease: async () => sha,
    onAvailable: () => notices.push(sha),
    now: () => tick,
    repeat: (fn, ms) => { assert.equal(ms, 90_000); interval = fn; return 12; },
    cancel: (id) => assert.equal(id, 12),
  });
  watcher.start();
  await watcher.check();
  sha = B;
  await interval();
  assert.deepEqual(notices, [B], 'new SHA is immediately announced');
  tick += 29 * 60_000;
  await interval();
  assert.deepEqual(notices, [B], 'dismissed version is not repeatedly announced during snooze');
  tick += 60_000;
  await interval();
  assert.deepEqual(notices, [B, B], 'same uninstalled version gets another chance after 30 minutes');
  sha = C;
  await interval();
  assert.deepEqual(notices, [B, B, C], 'genuinely newer release overrides previous reminder window');
  tick += 60_000;
  await interval();
  assert.deepEqual(notices, [B, B, C], 'new release does not nag on every 90-second poll');
  watcher.stop();
});

test('expired reminder waits for focus before reappearing', async () => {
  let visible = true, tick = 0, sha = B;
  let interval;
  const notices = [];
  const watcher = createVersionWatcher({
    sourceSha: A, readRelease: async () => sha,
    isVisible: () => visible,
    now: () => tick,
    onAvailable: () => notices.push(sha),
    repeat: (fn) => { interval = fn; return 2; }, cancel: () => {},
  });
  watcher.start();
  await watcher.check();
  assert.deepEqual(notices, [B]);
  visible = false;
  tick = 31 * 60_000;
  await interval();
  assert.deepEqual(notices, [B], 'background tabs never generate reminders');
  visible = true;
  await watcher.check();
  assert.deepEqual(notices, [B, B], 'returning to an outdated foreground tab prompts again');
  watcher.stop();
});

test('no polling while hidden and denied/failed reads never show a banner', async () => {
  let hidden = false;
  let sha = A;
  let requests = 0;
  let notices = 0;
  const watcher = createVersionWatcher({
    readRelease: async () => { requests++; if (sha === null) throw Error('identity unavailable'); return sha; },
    isVisible: () => !hidden,
    onAvailable: () => notices++,
    repeat: () => 9, cancel: () => {},
  });
  watcher.start();
  await watcher.check();
  hidden = true;
  sha = B;
  const before = requests;
  await watcher.check();
  assert.equal(requests, before);
  hidden = false;
  sha = null;
  await watcher.check();
  assert.equal(notices, 0);
  sha = B;
  await watcher.check();
  assert.equal(notices, 1);
  watcher.stop();
});

test('after short cookie expiry, renew through existing signed-in Identity flow once', async () => {
  const calls = [];
  const token = 'header.payload.signature';
  const response = (status, value) => ({
    ok: status >= 200 && status < 300, status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => value,
  });
  const fetcher = async (url, opts) => {
    calls.push({ url, opts });
    if (calls.length === 1) return response(401, { error: 'authentication_required' });
    if (calls.length === 2) return response(200, { token });
    if (calls.length === 3) return response(200, { identity: 'snooker' });
    if (calls.length === 4) return response(200, valid(B));
    throw Error('unexpected extra request');
  };
  assert.equal(await readDeployedRelease(fetcher), B);
  assert.deepEqual(calls.map((c) => c.url), [
    '/release.json',
    'https://id-staging.shadowops.dpdns.org/api/identity/token',
    '/api/snooker/session',
    '/release.json',
  ]);
  assert.equal(calls[1].opts.credentials, 'include');
  assert.equal(calls[1].opts.method, 'POST');
  assert.equal(calls[1].opts.cache, 'no-store');
  assert.equal(calls[2].opts.credentials, 'same-origin');
  assert.equal(calls[2].opts.method, 'POST');
  assert.equal(calls[2].opts.body, JSON.stringify({ token }));
  assert.equal(calls[3].opts.credentials, 'same-origin');
});

test('logged-out or revoked Identity cannot renew, and no manifest is exposed', async () => {
  const calls = [];
  const response = (status, value = {}) => ({
    ok: status >= 200 && status < 300, status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => value,
  });
  assert.equal(await readDeployedRelease(async (url, options) => {
    calls.push([url, options]);
    return calls.length === 1 ? response(401) : response(401);
  }), null);
  assert.equal(calls.length, 2, 'no session POST when IdP rejects');
  assert.equal(calls[1][0], 'https://id-staging.shadowops.dpdns.org/api/identity/token');

  let posted = false;
  assert.equal(await readDeployedRelease(async (url) => {
    if (url === '/api/snooker/session') {
      posted = true;
      throw Error('invalid token must never be posted');
    }
    return url === '/release.json'
      ? response(401) : response(200, { token: 'x'.repeat(8193) });
  }), null);
  assert.equal(posted, false, 'invalid/oversized token rejected in browser');

  let count = 0;
  assert.equal(await readDeployedRelease(async () => {
    count++;
    if (count === 1) return response(401);
    if (count === 2) return response(200, { token: 'test.identity.jwt' });
    if (count === 3) return response(200);
    return response(401);
  }), null, 'edge still denies access even after IdP claims a session');
  assert.equal(count, 4, 'renewal is attempted only once');
});

test('non-auth failures never trigger the refresh flow', async () => {
  let requests = 0;
  const result = await readDeployedRelease(async () => {
    requests++;
    return { ok: false, status: 503, headers: new Headers(), json: async () => null };
  });
  assert.equal(result, null);
  assert.equal(requests, 1, 'temporary Identity or Pages outage stays fail closed');
});

test('a stale deployed bundle immediately detects a newer release on its first valid poll', async () => {
  let sha = B;
  const notified = [];
  let timer;
  const watcher = createVersionWatcher({
    sourceSha: A,
    readRelease: async () => sha,
    onAvailable: () => notified.push(sha),
    repeat: (fn) => { timer = fn; return 5; },
    cancel: () => {},
  });
  watcher.start();
  // Wait for an in-flight first request or explicitly make a follow-up check.
  await watcher.check();
  assert.deepEqual(notified, [B],
    'a tab running old JS must notify even when the first release read is newer');
  await timer();
  assert.deepEqual(notified, [B], 'same release must not nag on every poll');
  sha = C;
  await timer();
  assert.deepEqual(notified, [B, C], 'later release still prompts');
  watcher.stop();
});

test('a deployed build SHA never triggers a false update on same release', async () => {
  const notified = [];
  let timer;
  const watcher = createVersionWatcher({
    sourceSha: A,
    readRelease: async () => A,
    onAvailable: () => notified.push('wrong'),
    repeat: (fn) => { timer = fn; return 9; },
    cancel: () => {},
  });
  watcher.start();
  await watcher.check();
  await timer();
  assert.deepEqual(notified, []);
  watcher.stop();
});

test('untrusted or malformed build SHAs are rejected without user prompts', () => {
  for (const sourceSha of ['', 'main', 'A'.repeat(40), 'f'.repeat(39), 3]) {
    assert.throws(() => createVersionWatcher({
      sourceSha, onAvailable: () => {}, readRelease: async () => A,
    }), TypeError);
  }
});

test('a signed-in client can recover from a denied first release read with its build baseline', async () => {
  let sha = null;
  const notified = [];
  const watcher = createVersionWatcher({
    sourceSha: A,
    readRelease: async () => sha,
    onAvailable: () => notified.push(sha),
    repeat: () => 9,
    cancel: () => {},
  });
  watcher.start();
  await watcher.check();
  assert.deepEqual(notified, [], 'identity denial is not a release event');
  sha = B;
  await watcher.check();
  assert.deepEqual(notified, [B], 'first authenticated release check can still notify');
  watcher.stop();
});

test('invalid reminder intervals and clocks are rejected', () => {
  for (const opts of [
    { remindMs: 0 },
    { remindMs: 10_000 },
    { remindMs: Infinity },
    { now: null },
  ]) {
    assert.throws(() => createVersionWatcher({
      sourceSha: A, readRelease: async () => A,
      onAvailable: () => {}, ...opts,
    }), TypeError);
  }
});


test('new receipt travels only with the trusted deployed release that produced it', async () => {
  const receipt={sha256:'f'.repeat(64),bytes:111};
  const value={...valid(B),files:{'release-notes.json':receipt}};
  const details=await readDeployedDetails(async()=>({ok:true,status:200,headers:new Headers({'content-type':'application/json'}),json:async()=>value}));
  assert.deepEqual(details,{sourceSha:B,receipt});
  let announced;
  const watcher=createVersionWatcher({sourceSha:A,readRelease:async()=>details,onAvailable:(sha,notes)=>{announced={sha,notes};},repeat:()=>1,cancel:()=>{}});
  watcher.start();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(announced,{sha:B,notes:receipt});
  watcher.stop();
});
