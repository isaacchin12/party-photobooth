import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { eventConfig } from '../public/js/event-config.js';

// Google sign-in against a mock Google: discovery, token endpoint and keys.
const project = fileURLToPath(new URL('../', import.meta.url));
const CLIENT_ID = 'fixture-client.apps.googleusercontent.com';
const BASE_URL = 'https://booth.example.test';
const signer = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const codes = new Map();
const tokenRequests = [];
let googleServer, googleOrigin, root, storage, child, origin;

function idToken(claims, { key = signer.privateKey, header = {} } = {}) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = part({ alg: 'RS256', kid: 'fixture-key', typ: 'JWT', ...header });
  const body = part({ iss: googleOrigin, aud: CLIENT_ID, iat: now, exp: now + 300, ...claims });
  return `${head}.${body}.${crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
}

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'booth-organisers-test-'));
  googleServer = http.createServer(async (req, res) => {
    const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const { pathname } = new URL(req.url, googleOrigin);
    if (pathname === '/.well-known/openid-configuration') {
      return json(200, {
        issuer: googleOrigin, authorization_endpoint: `${googleOrigin}/o/oauth2/v2/auth`,
        token_endpoint: `${googleOrigin}/token`, jwks_uri: `${googleOrigin}/certs`,
      });
    }
    if (pathname === '/certs') {
      return json(200, { keys: [{ ...signer.publicKey.export({ format: 'jwk' }), kid: 'fixture-key', alg: 'RS256', use: 'sig' }] });
    }
    if (pathname === '/token' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const params = new URLSearchParams(body);
      tokenRequests.push(Object.fromEntries(params));
      const token = codes.get(params.get('code'));
      codes.delete(params.get('code'));
      return token ? json(200, { id_token: token, access_token: 'fixture', token_type: 'Bearer' }) : json(400, { error: 'invalid_grant' });
    }
    json(404, {});
  });
  googleServer.listen(0, '127.0.0.1');
  await once(googleServer, 'listening');
  googleOrigin = `http://127.0.0.1:${googleServer.address().port}`;
});
afterEach(stop);
after(async () => {
  googleServer.close();
  await fs.rm(root, { recursive: true, force: true });
});

async function start(name, env = {}, preload = '') {
  storage = path.join(root, name);
  const args = preload ? ['--import', `data:text/javascript,${encodeURIComponent(preload)}`] : [];
  child = spawn(process.execPath, [...args, 'server.js'], {
    cwd: project,
    env: {
      PATH: process.env.PATH, PORT: '0', EVENT: 'example', DATA_DIR: storage,
      ADMIN_TOKEN: 'fixture-admin-token', BOOTH_TOKEN: 'fixture-booth-token',
      GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: 'fixture-client-secret', BASE_URL,
      NODE_ENV: 'test', GOOGLE_DISCOVERY_URL: `${googleOrigin}/.well-known/openid-configuration`, ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  origin = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(output || 'Server startup timed out')), 10000);
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.once('exit', () => { clearTimeout(timer); reject(new Error(output)); });
    child.stdout.on('data', (chunk) => {
      output += chunk;
      const match = output.match(/listening on :(\d+)/);
      if (match) { clearTimeout(timer); resolve(`http://127.0.0.1:${match[1]}`); }
    });
  });
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const stopped = once(child, 'exit'); child.kill(); await stopped;
}

const cookies = (response) => response.headers.getSetCookie();
const cookieOf = (response, name) => cookies(response).find((c) => c.startsWith(`${name}=`))?.split(';', 1)[0];

// Runs the browser's side of the flow; `claims` and `options` tamper with the ID token.
async function signIn(sub, claims = {}, options) {
  const begin = await fetch(`${origin}/auth/google`, { redirect: 'manual' });
  const location = new URL(begin.headers.get('location'));
  const code = crypto.randomUUID();
  codes.set(code, idToken({ sub, email: `${sub}@example.com`, nonce: location.searchParams.get('nonce'), ...claims }, options));
  const callback = new URL(`${origin}/auth/google/callback`);
  callback.searchParams.set('code', code);
  callback.searchParams.set('state', location.searchParams.get('state'));
  return fetch(callback, { headers: { Cookie: cookieOf(begin, 'booth_oauth') }, redirect: 'manual' });
}
async function organiser(sub) {
  const response = await signIn(sub);
  assert.equal(response.headers.get('location'), '/admin');
  return { Cookie: cookieOf(response, 'booth_admin') };
}

const settings = { name: 'Garden Party', date: '2027-06-12', theme: 'light', accent: '#1b7a52', art: 'paper', paperColor: '#fbf9f4', frame: 'minimal' };
const adminPage = async (headers) => (await fetch(`${origin}/admin`, { headers })).text();
const setup = (headers, body) => fetch(`${origin}/admin/event`, {
  method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
async function createEvent(headers, name) {
  const current = (await adminPage(headers)).match(/data-current="([^"]*)"/)[1];
  const response = await setup(headers, { ...settings, action: 'create', current, name });
  assert.equal(response.status, 200);
  const { slug, link, code } = await response.json();
  const page = await adminPage(headers);
  assert.equal(page.match(/data-current="([^"]+)"/)[1], slug);
  assert.equal(page.match(/id="eventLink"[^>]*value="([^"]+)"/)[1], link);
  assert.equal(page.match(/id="boothCode">([0-9A-F-]+)<\/code>/)[1], code);
  return { slug, code };
}
const signInBooth = (code) => fetch(`${origin}/booth/login`, {
  method: 'POST', body: new URLSearchParams({ token: code }), redirect: 'manual',
});
async function booth(code) {
  const response = await signInBooth(code);
  assert.equal(response.status, 303);
  return { Cookie: cookieOf(response, 'booth_writer') };
}
const createSession = (headers, eventSlug, key = crypto.randomUUID()) => fetch(`${origin}/api/session`, {
  method: 'POST', headers, body: JSON.stringify({ clientSessionId: key, eventSlug, gifExpected: false }),
});
const upload = (session, file, body, eventSlug) => fetch(`${origin}/api/session/${session.id}/${file}`, {
  method: 'PUT', body, headers: { Authorization: `Bearer ${session.writeToken}`, 'X-Event-Slug': eventSlug },
});

test('Google sign-in runs the authorization code flow and starts an organiser session', async () => {
  await start('flow', { ADMIN_TOKEN: '', BOOTH_TOKEN: '' });
  const login = await (await fetch(`${origin}/admin/login`)).text();
  assert.match(login, /action="\/auth\/google"/);
  assert.doesNotMatch(login, /Admin token/);

  const begin = await fetch(`${origin}/auth/google`, { redirect: 'manual' });
  assert.equal(begin.status, 303);
  const location = new URL(begin.headers.get('location'));
  assert.equal(`${location.origin}${location.pathname}`, `${googleOrigin}/o/oauth2/v2/auth`);
  const params = Object.fromEntries(location.searchParams);
  assert.equal(params.client_id, CLIENT_ID);
  assert.equal(params.response_type, 'code');
  assert.equal(params.scope, 'openid email');
  assert.equal(params.redirect_uri, `${BASE_URL}/auth/google/callback`);
  assert.match(params.state, /^[\w-]{43}$/);
  assert.match(params.nonce, /^[\w-]{43}$/);
  assert.notEqual(params.state, params.nonce);
  assert.match(cookies(begin)[0], /^booth_oauth=[\w-]{43}\.[\w-]{43}; HttpOnly; SameSite=Lax; Path=\/auth\/google; Max-Age=600; Secure$/);

  const response = await signIn('alice');
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/admin');
  assert.ok(cookies(response).some((c) => /^booth_oauth=; .*Max-Age=0/.test(c)));
  assert.match(cookies(response).find((c) => c.startsWith('booth_admin=')),
    /^booth_admin=[\w-]{43}; HttpOnly; SameSite=Lax; Path=\/admin; Max-Age=43200; Secure$/);
  assert.deepEqual(tokenRequests.at(-1), {
    code: tokenRequests.at(-1).code, client_id: CLIENT_ID, client_secret: 'fixture-client-secret',
    redirect_uri: `${BASE_URL}/auth/google/callback`, grant_type: 'authorization_code',
  });

  const headers = { Cookie: cookieOf(response, 'booth_admin') };
  const page = await adminPage(headers);
  assert.match(page, /Signed in as alice@example\.com/);
  assert.match(page, /Photos: <strong>0 of 300<\/strong> used/);
  assert.match(page, /Storage: <strong>0 B of 1 GB<\/strong> used/);
  assert.match(page, /Photos are deleted automatically 30 days after the last upload/);
  assert.match(page, /data-current=""/);
  assert.equal((await fetch(`${origin}/admin/manifest.json`, { headers })).status, 404);

  await organiser('alice');
  const files = await fs.readdir(path.join(storage, '.organisers'));
  assert.equal(files.length, 1);
  const saved = JSON.parse(await fs.readFile(path.join(storage, '.organisers', files[0]), 'utf8'));
  assert.deepEqual(saved, { active: null, events: [], email: 'alice@example.com' });
  assert.doesNotMatch(files[0], /alice/);

  const event = await createEvent(headers, 'Google-only event');
  assert.equal((await createSession(await booth(event.code), event.slug)).status, 200);

  const logout = await fetch(`${origin}/admin/logout`, { method: 'POST', headers, redirect: 'manual' });
  assert.equal(logout.status, 303);
  assert.equal((await fetch(`${origin}/admin/manifest.json`, { headers })).status, 401);
});

test('production uses Google discovery even when a test endpoint is configured', async () => {
  await start('production-discovery', { NODE_ENV: 'production' }, `
    const fetchFromNetwork = globalThis.fetch;
    globalThis.fetch = (url, options) => url === 'https://accounts.google.com/.well-known/openid-configuration'
      ? Promise.resolve(Response.json({ authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth' }))
      : fetchFromNetwork(url, options);
  `);
  const response = await fetch(`${origin}/auth/google`, { redirect: 'manual' });
  assert.equal(response.status, 303);
  assert.equal(new URL(response.headers.get('location')).origin, 'https://accounts.google.com');
});

test('Google sign-in rejects a mismatched state and invalid ID tokens', async () => {
  await start('rejections');
  const rejected = async (response, label) => {
    assert.equal(response.status, 303, label);
    assert.equal(response.headers.get('location'), '/admin/login?error=google', label);
    assert.equal(cookieOf(response, 'booth_admin'), undefined, label);
  };
  const begin = await fetch(`${origin}/auth/google`, { redirect: 'manual' });
  const state = new URL(begin.headers.get('location')).searchParams.get('state');
  const callback = (query, headers) => fetch(`${origin}/auth/google/callback?${query}`, { headers, redirect: 'manual' });
  await rejected(await callback(`code=x&state=${state}`), 'missing state cookie');
  await rejected(await callback(`code=x&state=${'a'.repeat(43)}`, { Cookie: cookieOf(begin, 'booth_oauth') }), 'wrong state');
  await rejected(await callback(`error=access_denied&state=${state}`, { Cookie: cookieOf(begin, 'booth_oauth') }), 'no code');
  const past = Math.floor(Date.now() / 1000) - 60;
  for (const [label, claims, options] of [
    ['wrong nonce', { nonce: 'replayed' }],
    ['wrong audience', { aud: 'another-client' }],
    ['wrong issuer', { iss: 'https://accounts.example.test' }],
    ['expired', { exp: past }],
    ['foreign signature', {}, { key: stranger.privateKey }],
    ['symmetric algorithm', {}, { header: { alg: 'HS256' } }],
    ['unknown key', {}, { header: { kid: 'other-key' } }],
  ]) await rejected(await signIn('mallory', claims, options), label);
  assert.equal(await fs.readdir(path.join(storage, '.organisers')).catch(() => []).then((f) => f.length), 0);
  assert.match(await (await fetch(`${origin}/admin/login?error=google`)).text(), /Google sign-in didn’t finish/);
  // Cancelled or broken callbacks don't lock out the next person's sign-in.
  await rejected(await callback('error=access_denied'), 'eleventh failure');
  assert.equal((await signIn('alice')).headers.get('location'), '/admin');
  const token = await fetch(`${origin}/admin/login`, { method: 'POST', body: new URLSearchParams({ token: 'fixture-admin-token' }), redirect: 'manual' });
  assert.equal(token.headers.get('location'), '/admin');
});

test('organisers see and change only their own events, photos and booths', async () => {
  await start('isolation');
  const alice = await organiser('alice');
  const bob = await organiser('bob');
  const a = await createEvent(alice, 'Alice Party');
  const b = await createEvent(bob, 'Bob Party');
  assert.notEqual(a.code, b.code);
  const aliceBooth = await booth(a.code);
  const bobBooth = await booth(b.code.toLowerCase().replace(/-/g, ' '));
  assert.equal((await fetch(`${origin}/booth/login`, { method: 'POST', body: new URLSearchParams({ token: 'AAAA-BBBB-CCCC' }) })).status, 401);

  // Both booths are live at once, each on its own event.
  const config = async (headers) => (await (await fetch(`${origin}/event/config.json`, { headers })).json()).name;
  assert.equal(await config(aliceBooth), 'Alice Party');
  assert.equal(await config(bobBooth), 'Bob Party');
  assert.equal((await fetch(`${origin}/event/config.json`)).status, 401);
  const aliceSession = await (await createSession(aliceBooth, a.slug)).json();
  const bobSession = await (await createSession(bobBooth, b.slug)).json();
  assert.equal((await upload(aliceSession, 'strip.jpg', 'alice strip', a.slug)).status, 200);
  assert.equal((await upload(bobSession, 'strip.jpg', 'bob strip', b.slug)).status, 200);

  // A booth or write token from one organiser can't reach the other's event.
  assert.equal((await createSession(bobBooth, a.slug)).status, 409);
  assert.equal((await upload({ ...aliceSession, writeToken: bobSession.writeToken }, 'replay.gif', 'x', a.slug)).status, 401);
  assert.equal((await upload(bobSession, 'replay.gif', 'x', a.slug)).status, 409);
  const gallery = async (headers) => (await (await fetch(`${origin}/api/gallery`, { headers })).json()).items.map((i) => i.id);
  assert.deepEqual(await gallery(aliceBooth), [aliceSession.id]);
  assert.equal((await (await fetch(`${origin}/api/gallery`, { headers: aliceBooth })).json()).retentionDays, 30);
  assert.deepEqual(await gallery(bobBooth), [bobSession.id]);
  assert.equal((await fetch(`${origin}/api/gallery`)).status, 401);
  assert.equal((await fetch(`${origin}/api/gallery/${aliceSession.id}/thumbnail`, { headers: bobBooth })).status, 404);

  // Each organiser's admin routes cover only their own event.
  const manifest = async (headers) => (await (await fetch(`${origin}/admin/manifest.json`, { headers })).json()).sessions.map((s) => s.id);
  assert.deepEqual(await manifest(alice), [aliceSession.id]);
  assert.deepEqual(await manifest(bob), [bobSession.id]);
  assert.deepEqual(await manifest({ Authorization: 'Bearer fixture-admin-token' }), []);
  const archive = await (await fetch(`${origin}/admin/archive.tar`, { headers: bob })).text();
  assert.ok(archive.includes('bob strip') && !archive.includes('alice strip'));
  assert.doesNotMatch(await adminPage(bob), /Alice Party|alice strip|alice@example/);
  const setupContext = (headers) => fetch(`${origin}/admin/event`, { headers });
  assert.equal((await setupContext()).status, 401);
  const aliceContext = await (await setupContext(alice)).json();
  const bobContext = await (await setupContext(bob)).json();
  assert.equal(aliceContext.current, a.slug);
  assert.notEqual(aliceContext.account, bobContext.account);
  assert.equal((await setup(bob, { ...settings, action: 'edit', current: b.slug, account: aliceContext.account, name: 'Taken' })).status, 409);
  assert.equal((await setup(bob, { action: 'switch', current: b.slug, target: a.slug })).status, 400);
  assert.equal((await setup(bob, { ...settings, action: 'edit', current: a.slug, name: 'Taken' })).status, 409);
  assert.equal((await setup(bob, { ...settings, action: 'edit', current: b.slug, account: bobContext.account, name: 'Bob Renamed' })).status, 200);
  assert.equal(await config(aliceBooth), 'Alice Party');
  assert.equal(await config(bobBooth), 'Bob Renamed');

  // Guest pages use the session's own event and say when photos are deleted.
  const guest = await (await fetch(`${origin}/s/${aliceSession.id}`)).text();
  assert.match(guest, /Alice Party/);
  assert.doesNotMatch(guest, /Back to booth/);
  const house = await (await createSession(await booth('fixture-booth-token'), 'example')).json();
  assert.doesNotMatch(await (await fetch(`${origin}/s/${house.id}`)).text(), /Back to booth/);
  assert.match(guest, /These photos are deleted from the booth server on \d{1,2} \w+ \d{4}\./);
  assert.equal(await (await fetch(`${origin}/s/${bobSession.id}/strip.jpg`)).text(), 'bob strip');
  for (const route of ['/s/', '/s/abc', '/s/missing1']) {
    const response = await fetch(origin + route);
    assert.equal(response.status, 404);
    const expired = await response.text();
    assert.match(expired, /Photos unavailable\./);
    assert.match(expired, /Scan the photo QR again or ask the host to open your strip in Gallery/);
    assert.doesNotMatch(expired, /Example Event|Back to booth/);
  }

  // Events, booth codes and booth sign-ins survive a restart.
  await stop();
  await start('isolation');
  assert.equal(await config(aliceBooth), 'Alice Party');
  assert.equal((await createSession(aliceBooth, a.slug)).status, 200);
  assert.equal(await config(await booth(a.code)), 'Alice Party');
});

test('organiser limits refuse new photos and storage across their events, and the sweep frees them', async () => {
  await start('photo-limit', { ORGANISER_MAX_PHOTOS: '2', RETENTION_DAYS: '1' });
  const alice = await organiser('alice');
  const bob = await organiser('bob');
  const first = await createEvent(alice, 'First');
  const second = await createEvent(alice, 'Second');
  const firstBooth = await booth(first.code);
  const secondBooth = await booth(second.code);
  const old = await (await createSession(firstBooth, first.slug)).json();
  assert.equal((await createSession(secondBooth, second.slug)).status, 200);
  const refused = await createSession(secondBooth, second.slug);
  assert.equal(refused.status, 507);
  assert.equal(refused.headers.get('retry-after'), '60');
  assert.deepEqual(await refused.json(), { error: 'Photo limit reached: this organiser has used all 2 photos.' });
  assert.equal((await createSession(firstBooth, first.slug)).status, 507);
  const bobEvent = await createEvent(bob, 'Unaffected');
  assert.equal((await createSession(await booth(bobEvent.code), bobEvent.slug)).status, 200);
  const page = await adminPage(alice);
  assert.match(page, /Photos: <strong>2 of 2<\/strong> used/);
  assert.match(page, /You’ve reached your limit/);
  assert.match(page, /Photos are deleted automatically 1 day after the last upload/);
  assert.match(page, /<th scope="row" role="rowheader"><span class="mobile-label" aria-hidden="true">Event<\/span>First<\/th>/);

  await stop();
  await fs.utimes(path.join(storage, first.slug, old.id), 1, 1);
  await start('photo-limit', { ORGANISER_MAX_PHOTOS: '2', RETENTION_DAYS: '1' });
  assert.equal((await createSession(firstBooth, first.slug)).status, 200);

  await stop();
  // One session reserves 4,096 bytes; leave room for 100 more.
  await start('storage-limit', { ORGANISER_MAX_STORAGE_BYTES: String(4096 + 100) });
  const carol = await organiser('carol');
  const event = await createEvent(carol, 'Carol');
  const carolBooth = await booth(event.code);
  const session = await (await createSession(carolBooth, event.slug)).json();
  const tooBig = await upload(session, 'strip.jpg', 'x'.repeat(101), event.slug);
  assert.equal(tooBig.status, 507);
  assert.match((await tooBig.json()).error, /^Storage limit reached: this organiser has used its 4 KB\.$/);
  assert.equal((await upload(session, 'strip.jpg', 'x'.repeat(100), event.slug)).status, 200);
  assert.equal((await createSession(carolBooth, event.slug)).status, 507);
  assert.match(await adminPage(carol), /Storage: <strong>4 KB of 4 KB<\/strong> used/);
});

test('an organiser booth sign-in preserves previous login failures', async () => {
  await start('booth-lockout');
  const event = await createEvent(await organiser('alice'), 'Alice Party');
  for (let attempt = 0; attempt < 9; attempt++) {
    assert.equal((await signInBooth('wrong')).status, 401);
  }
  await booth(event.code);
  assert.equal((await signInBooth('wrong')).status, 401);
  const locked = await signInBooth(event.code);
  assert.equal(locked.status, 429);
  assert.ok(Number(locked.headers.get('retry-after')) > 0);
});

test('an organiser booth cookie outlives its credential and requires sign-in again', async () => {
  const signedAt = Date.now();
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  await start('stale-booth', {}, `Date.now = () => ${signedAt};`);
  const event = await createEvent(await organiser('alice'), 'Alice Party');
  const login = await signInBooth(event.code);
  assert.equal(login.status, 303);
  assert.match(cookies(login)[0], /; Max-Age=34560000; Secure$/);
  const signedIn = { Cookie: cookieOf(login, 'booth_writer') };
  assert.equal((await fetch(`${origin}/api/session`, { headers: signedIn })).status, 200);
  const clientKey = crypto.randomUUID();
  const pending = await (await createSession(signedIn, event.slug, clientKey)).json();

  const operator = await booth('fixture-booth-token');
  const session = await (await createSession(operator, 'example')).json();
  assert.equal((await upload(session, 'strip.jpg', 'operator strip', 'example')).status, 200);
  assert.equal((await upload(session, 'thumb.jpg', 'operator thumbnail', 'example')).status, 200);
  await stop();
  await start('stale-booth', {}, `Date.now = () => ${signedAt + sevenDaysMs};`);
  const operatorAgain = await booth('fixture-booth-token');
  const { items: [wallItem] } = await (await fetch(`${origin}/api/wall`, { headers: operatorAgain })).json();

  const routes = ['/event/config.json', '/event/icon.png', '/api/gallery', '/api/wall',
    `/api/gallery/${session.id}/thumbnail`, `/wall/${wallItem.key}.jpg`];
  for (const route of routes) {
    assert.equal((await fetch(origin + route, { headers: operatorAgain })).status, 200, route);
    assert.equal((await fetch(origin + route)).status, 401, route);
    for (const Cookie of [signedIn.Cookie, `booth_writer=${event.slug}.invalid`]) {
      assert.equal((await fetch(origin + route, { headers: { Cookie } })).status, 401, route);
    }
  }
  assert.equal((await createSession(signedIn, event.slug, clientKey)).status, 401);
  assert.equal((await fetch(`${origin}/booth/login`, { headers: signedIn })).status, 200);
  const renewed = await booth(event.code);
  const config = await (await fetch(`${origin}/event/config.json`, { headers: renewed })).json();
  assert.equal(config.slug, event.slug);
  const recovered = await (await createSession(renewed, event.slug, clientKey)).json();
  assert.deepEqual(recovered, pending);
  assert.equal((await upload(recovered, 'strip.jpg', 'queued strip', event.slug)).status, 200);

  await stop();
  await start('stale-booth', { BOOTH_TOKEN: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' });
  assert.equal((await fetch(`${origin}/api/gallery`, { headers: renewed })).status, 401);
  assert.equal((await fetch(`${origin}/booth/login`, { headers: renewed })).status, 404);
  assert.equal((await fetch(`${origin}/booth/login`)).status, 404);
});

test('retention expires inactive operator and unloaded organiser sessions', async () => {
  await start('inactive-retention', { RETENTION_DAYS: '1' });
  const event = await createEvent(await organiser('alice'), 'Alice Party');
  const device = await booth(event.code);
  const organiserSession = await (await createSession(device, event.slug)).json();
  const kept = await (await createSession(device, event.slug)).json();
  const operatorSession = await (await createSession(await booth('fixture-booth-token'), 'example')).json();
  const operator = { Authorization: 'Bearer fixture-admin-token' };
  assert.equal((await setup(operator, { ...settings, action: 'create', current: 'example' })).status, 200);
  await stop();

  const expiredDirs = [path.join(storage, event.slug, organiserSession.id), path.join(storage, 'example', operatorSession.id)];
  const legacy = path.join(storage, 'legacy01');
  await fs.mkdir(legacy);
  for (const dir of [...expiredDirs, legacy]) await fs.utimes(dir, 1, 1);
  await start('inactive-retention', { RETENTION_DAYS: '1', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' });
  for (const dir of expiredDirs) await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
  assert.ok((await fs.stat(path.join(storage, event.slug, kept.id))).isDirectory());
  assert.ok((await fs.stat(legacy)).isDirectory());
});

test('the disk reserve applies to new organiser sessions and streamed uploads', async () => {
  const name = 'disk-reserve';
  await start(name);
  const event = await createEvent(await organiser('alice'), 'Alice Party');
  const device = await booth(event.code);
  const key = crypto.randomUUID();
  const session = await (await createSession(device, event.slug, key)).json();
  await stop();
  await start(name, { ORGANISER_DISK_RESERVE_BYTES: '8192' }, `
    import fs from 'node:fs';
    fs.statfsSync = () => ({ bsize: 4096, bavail: 2 });
  `);

  const rejected = await createSession(device, event.slug);
  assert.equal(rejected.status, 507);
  assert.equal(rejected.headers.get('retry-after'), '60');
  assert.deepEqual(await rejected.json(), { error: 'Storage limit reached.' });
  assert.equal((await (await createSession(device, event.slug, key)).json()).id, session.id);
  assert.equal((await upload(session, 'strip.jpg', 'organiser strip', event.slug)).status, 507);
  const operator = await booth('fixture-booth-token');
  const operatorSession = await (await createSession(operator, 'example')).json();
  assert.equal((await upload(operatorSession, 'strip.jpg', 'operator strip', 'example')).status, 200);

  await stop();
  await start(name, { ORGANISER_DISK_RESERVE_BYTES: '4096' }, `
    import fs from 'node:fs';
    fs.statfsSync = () => ({ bsize: 4096, bavail: 2 });
  `);
  const chunked = await fetch(`${origin}/api/session/${session.id}/strip.jpg`, {
    method: 'PUT', duplex: 'half',
    headers: { Authorization: `Bearer ${session.writeToken}`, 'X-Event-Slug': event.slug },
    body: (async function* () { yield Buffer.alloc(4097); })(),
  });
  assert.equal(chunked.status, 507);
  assert.equal((await fetch(`${origin}/s/${session.id}/strip.jpg`)).status, 404);
  assert.equal((await upload(session, 'strip.jpg', 'fits', event.slug)).status, 200);
});

test('organiser write slots are shared across events and released on disconnect', async () => {
  await start('write-slots', { MAX_ORGANISER_WRITES: '2' });
  const alice = await organiser('alice');
  const first = await createEvent(alice, 'First');
  const second = await createEvent(alice, 'Second');
  const device = await booth(first.code);
  const operator = await booth('fixture-booth-token');
  const firstSession = await (await createSession(device, first.slug)).json();
  const sessions = [
    [first, firstSession],
    [second, await (await createSession(await booth(second.code), second.slug)).json()],
  ];
  const requests = sessions.map(([event, session]) => {
    const request = http.request(`${origin}/api/session/${session.id}/strip.jpg`, {
      method: 'PUT', headers: { Authorization: `Bearer ${session.writeToken}`, 'X-Event-Slug': event.slug },
    });
    request.on('error', () => {});
    request.write('incomplete');
    return request;
  });
  const waitForUploads = async (expected) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const files = await Promise.all(sessions.map(([event, session]) => fs.readdir(path.join(storage, event.slug, session.id))));
      if (files.every(names => names.some(name => name.endsWith('.upload')) === expected)) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('Uploads did not reach the expected state');
  };
  try {
    await waitForUploads(true);
    assert.equal((await createSession(device, first.slug)).status, 429);
    assert.equal((await upload(firstSession, 'thumb.jpg', 'thumbnail', first.slug)).status, 429);
    const status = await fetch(`${origin}/api/session/${firstSession.id}/status`, {
      method: 'PATCH', body: JSON.stringify({ gif: 'unavailable' }),
      headers: { Authorization: `Bearer ${firstSession.writeToken}`, 'X-Event-Slug': first.slug },
    });
    assert.equal(status.status, 429);
    assert.equal((await createSession(operator, 'example')).status, 200);
  } finally {
    for (const request of requests) request.destroy();
  }
  await waitForUploads(false);
  assert.equal((await createSession(device, first.slug)).status, 200);
});

test('ten guests of one event can upload at once while another organiser still uploads', async () => {
  await start('busy-party');
  const event = await createEvent(await organiser('alice'), 'Big Party');
  const other = await createEvent(await organiser('bob'), 'Quiet Party');
  const device = await booth(event.code);
  const sessions = [];
  for (let i = 0; i < 10; i++) sessions.push(await (await createSession(device, event.slug)).json());
  const requests = sessions.map((session) => {
    const request = http.request(`${origin}/api/session/${session.id}/strip.jpg`, {
      method: 'PUT', headers: { Authorization: `Bearer ${session.writeToken}`, 'X-Event-Slug': event.slug },
    });
    request.on('error', () => {});
    request.write('incomplete');
    return request;
  });
  try {
    let uploading = 0;
    for (let attempt = 0; attempt < 200 && uploading < 10; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 5));
      const files = await Promise.all(sessions.map(session => fs.readdir(path.join(storage, event.slug, session.id))));
      uploading = files.filter(names => names.some(name => name.endsWith('.upload'))).length;
    }
    assert.equal(uploading, 10);
    const session = await (await createSession(await booth(other.code), other.slug)).json();
    assert.equal((await upload(session, 'strip.jpg', 'photo', other.slug)).status, 200);
  } finally {
    for (const request of requests) request.destroy();
  }
});

test('organisers can create more than twenty events and see quota warnings', async () => {
  const env = { ORGANISER_MAX_PHOTOS: '10', ORGANISER_MAX_STORAGE_BYTES: String(40 * 1024 * 1024) };
  await start('usage-warnings', env);
  let alice = await organiser('alice');
  let event;
  for (let n = 1; n <= 21; n++) event = await createEvent(alice, `Party ${n}`);
  const device = await booth(event.code);
  const session = await (await createSession(device, event.slug)).json();
  const usageDir = path.join(storage, event.slug, session.id);
  assert.equal((await upload(session, 'strip.jpg', 'photo', event.slug)).status, 200);
  await stop();

  // Model an organiser at exactly 36 MiB of the configured 40 MiB quota.
  await fs.truncate(path.join(usageDir, 'strip.jpg'), 36 * 1024 * 1024 - 4096);
  await start('usage-warnings', env);
  alice = await organiser('alice');
  let page = await adminPage(alice);
  assert.match(page, /You’re approaching your photo or storage limit/);
  assert.doesNotMatch(page, /You’ve reached your limit/);
  assert.equal((await upload(session, 'thumb.jpg', 'x', event.slug)).status, 200);
  assert.match(await adminPage(alice), /You’ve reached your limit/);

  const bob = await organiser('bob');
  const bobEvent = await createEvent(bob, 'Bob Party');
  const bobDevice = await booth(bobEvent.code);
  for (let n = 0; n < 8; n++) assert.equal((await createSession(bobDevice, bobEvent.slug)).status, 200);
  page = await adminPage(bob);
  assert.doesNotMatch(page, /You’re approaching|You’ve reached/);
  assert.equal((await createSession(bobDevice, bobEvent.slug)).status, 200);
  assert.match(await adminPage(bob), /You’re approaching your photo or storage limit/);
  assert.equal((await createSession(bobDevice, bobEvent.slug)).status, 200);
  assert.match(await adminPage(bob), /You’ve reached your limit/);
});

test('the privacy policy is public and the homepage and sign-in pages link to it', async () => {
  await start('privacy');
  const policy = await fetch(`${origin}/privacy.html`);
  assert.equal(policy.status, 200);
  assert.match(await policy.text(), /<h1>Privacy policy<\/h1>/);
  for (const page of ['/', '/admin/login', '/booth/login']) {
    const html = await (await fetch(`${origin}${page}`)).text();
    const href = html.match(/href="([^"]*privacy\.html)"/)?.[1];
    assert.equal(new URL(href ?? '', `${origin}${page}`).href, `${origin}/privacy.html`, page);
  }
});

// ============ Organiser artwork ============
// Structurally valid headers are enough: the server reads type and size, not pixels.
function png(width, height, extra = 0) {
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', Buffer.alloc(extra)), chunk('IEND', Buffer.alloc(0))]);
}
function jpeg(width, height) {
  const data = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0, 0xff, 0xd9]);
  data.writeUInt16BE(height, 7);
  data.writeUInt16BE(width, 9);
  return data;
}
const artUrl = (slug, rest) => `${origin}/admin/artwork/${slug}/${rest}`;
const putArt = (headers, slug, role, body) => fetch(artUrl(slug, role), { method: 'PUT', headers, body });
const removeArt = (headers, slug, role) => fetch(artUrl(slug, role), { method: 'DELETE', headers });
const artFiles = (slug) => fs.readdir(path.join(storage, slug, '.art')).catch(() => []);
const boothConfig = async (headers) => (await fetch(`${origin}/event/config.json`, { headers })).json();
const pageBytes = async (headers) => (await adminPage(headers)).match(/Storage: <strong>([^<]+) of/)[1];

async function ownArtEvent(owner, name) {
  const event = await createEvent(owner, name);
  const response = await setup(owner, { ...settings, art: 'own', action: 'edit', current: event.slug, name });
  assert.equal(response.status, 200);
  return event;
}

test('artwork can be added, replaced and removed, and survives a restart and a settings change', async () => {
  await start('art-lifecycle');
  const owner = await organiser('art-owner');
  const { slug, code } = await ownArtEvent(owner, 'Own art');
  const device = await booth(code);

  const background = jpeg(1080, 1920);
  const first = await putArt(owner, slug, 'bg', background);
  assert.equal(first.status, 200);
  const { name } = await first.json();
  assert.match(name, /^art-bg-[a-f0-9]{24}\.jpg$/);
  assert.equal((await putArt(owner, slug, 'fg', png(1080, 1920))).status, 200);

  let config = await boothConfig(device);
  assert.equal(config.art.bg, name);
  assert.equal(config.art.scrim, false);
  assert.match(config.art.fg, /^art-fg-[a-f0-9]{24}\.png$/);
  const served = await fetch(`${origin}/event/${name}`, { headers: device });
  assert.equal(served.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), background);
  const preview = await fetch(artUrl(slug, name), { headers: owner });
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('cache-control'), 'no-store');
  const folderArt = await fetch(`${origin}/admin/folder-art/strip-bg.png`, { headers: owner });
  assert.equal(folderArt.headers.get('cache-control'), 'private, max-age=300');

  const replaced = (await (await putArt(owner, slug, 'bg', png(900, 900))).json()).name;
  assert.notEqual(replaced, name);
  assert.equal((await fetch(`${origin}/event/${name}`, { headers: device })).status, 404);
  assert.deepEqual((await artFiles(slug)).sort(), [replaced, config.art.fg].sort());

  // A settings save keeps the images, and the form cannot set them.
  const edit = { ...settings, art: 'own', action: 'edit', current: slug, name: 'Renamed' };
  assert.equal((await setup(owner, { ...edit, artwork: { bg: '../secret' } })).status, 400);
  assert.equal((await setup(owner, edit)).status, 200);
  assert.equal((await boothConfig(device)).art.bg, replaced);

  await fs.writeFile(path.join(storage, slug, '.art', 'art-bg-000000000000000000000000.png'), png(1, 1));
  await stop();
  await start('art-lifecycle');
  const again = await booth(code);
  config = await boothConfig(again);
  assert.equal(config.art.bg, replaced);
  assert.equal((await fetch(`${origin}/event/${replaced}`, { headers: again })).status, 200);
  assert.equal((await artFiles(slug)).length, 2, 'the unreferenced file is cleared at startup');

  const signedIn = await organiser('art-owner');
  assert.equal((await removeArt(signedIn, slug, 'bg')).status, 200);
  assert.equal((await removeArt(signedIn, slug, 'fg')).status, 200);
  config = await boothConfig(again);
  assert.equal(config.art.bg, undefined);
  assert.equal(config.art.fg, undefined);
  assert.deepEqual(await artFiles(slug), []);
});

test('only the event owner or the operator can change its artwork', async () => {
  await start('art-permissions');
  const owner = await organiser('art-a');
  const other = await organiser('art-b');
  const { slug, code } = await ownArtEvent(owner, 'Mine');
  const { name } = await (await putArt(owner, slug, 'bg', png(1080, 1920))).json();
  const operator = { Authorization: 'Bearer fixture-admin-token' };

  for (const [headers, status] of [[other, 404], [operator, 404], [{}, 401], [await booth(code), 401]]) {
    assert.equal((await putArt(headers, slug, 'bg', png(10, 10))).status, status);
    assert.equal((await removeArt(headers, slug, 'bg')).status, status);
    assert.equal((await fetch(artUrl(slug, name), { headers })).status, status);
  }
  const crossSite = await putArt({ ...owner, 'Sec-Fetch-Site': 'cross-site' }, slug, 'bg', png(10, 10));
  assert.equal(crossSite.status, 403);
  assert.deepEqual(await artFiles(slug), [name]);

  // The operator manages only the active operator event, saved first.
  assert.equal((await putArt(operator, 'example', 'bg', png(10, 10))).status, 409);
  const saved = await setup(operator, { ...settings, art: 'own', action: 'edit', current: 'example' });
  assert.equal(saved.status, 200);
  assert.equal((await putArt(operator, 'example', 'bg', png(10, 10))).status, 200);
  assert.equal((await putArt(owner, 'example', 'bg', png(10, 10))).status, 404);
});

test('artwork is judged by its bytes, and size and storage limits apply', async () => {
  await start('art-limits', { ORGANISER_MAX_STORAGE_BYTES: '6000' });
  const owner = await organiser('art-limits');
  const { slug } = await ownArtEvent(owner, 'Limits');
  const send = (body, role = 'bg', type = 'image/png') =>
    putArt({ ...owner, 'Content-Type': type }, slug, role, body);

  for (const body of ['<svg xmlns="http://www.w3.org/2000/svg"/>', 'GIF89a', Buffer.alloc(0), png(10, 10).subarray(0, 40)]) {
    assert.equal((await send(body)).status, 415);
  }
  assert.equal((await send(jpeg(10, 10), 'fg')).status, 415);
  assert.equal((await send(png(2049, 10))).status, 415);
  assert.equal((await send(png(0, 10))).status, 415);
  // Refused on the declared length, before any of the body is sent.
  const declared = await new Promise((resolve, reject) => {
    const request = http.request(artUrl(slug, 'bg'), { method: 'PUT', headers: { ...owner, 'Content-Length': 20 * 1024 * 1024 + 1 } },
      (response) => { response.resume(); resolve(response.statusCode); request.destroy(); });
    request.on('error', reject);
    request.flushHeaders();
  });
  assert.equal(declared, 413);
  assert.equal((await fetch(artUrl(slug, 'logo'), { method: 'PUT', headers: owner, body: png(1, 1) })).status, 404);
  assert.deepEqual(await artFiles(slug), []);

  assert.equal((await send(png(10, 10, 4000))).status, 200);
  assert.equal(await pageBytes(owner), '4 KB');
  const full = await send(png(10, 10, 4000), 'fg');
  assert.equal(full.status, 507);
  assert.match((await full.json()).error, /Storage limit/);
  // Replacing counts only the difference.
  assert.equal((await send(png(10, 10, 5000))).status, 200);
  assert.equal(await pageBytes(owner), '5 KB');
  assert.equal((await removeArt(owner, slug, 'bg')).status, 200);
  assert.equal(await pageBytes(owner), '0 B');
});

test('an event with its own artwork serves the upload over the documented layouts', async () => {
  await start('art-geometry');
  const owner = await organiser('art-geometry');
  const { slug, code } = await ownArtEvent(owner, 'Geometry');
  const { name } = await (await putArt(owner, slug, 'bg', png(1080, 1920))).json();
  const { art, layout, styles } = await boothConfig(await booth(code));

  assert.equal(art.bg, name);
  assert.equal(layout.footerTextColor, '#000000');
  assert.deepEqual([layout.W, layout.H], [1080, 1920]);
  assert.deepEqual(styles.map((style) => [style.id, style.art, style.layout]), [
    ['2up', undefined, { COUNT: 2, COLS: 1, SIDE_PAD: 148, HEADER_H: 370, PHOTO_H: 588, PHOTO_GAP: 24, FOOTER_H: 350, captionY: 45, dateY: 80 }],
    ['3up', undefined, { COUNT: 3, COLS: 1, SIDE_PAD: 270, HEADER_H: 330, PHOTO_H: 405, PHOTO_GAP: 20, FOOTER_H: 335, captionY: 40, dateY: 72 }],
    ['4up', undefined, { COUNT: 4, COLS: 2, SIDE_PAD: 90, HEADER_H: 370, PHOTO_H: 584, PHOTO_GAP: 24, FOOTER_H: 358, captionY: 50, dateY: 85 }],
  ]);
});

test('an upload replaces the zoom and scrim of the event folder and its styles', () => {
  const art = { bg: 'folder.png', bgZoom: 1.2, scrim: true };
  const base = { name: 'Base', art, layout: { W: 1080, H: 1920 }, styles: [{ id: '3up', art: { ...art } }] };
  const config = eventConfig(base, 'base', { ...settings, art: 'own', slug: 'base', artwork: { bg: 'upload.png' } });
  assert.equal(config.art.bgZoom, 1);
  assert.equal(config.art.scrim, false);
  assert.deepEqual(config.styles[0].art, {});
});

test('artwork may be as large as a tall event layout', async () => {
  await start('art-tall', {}, `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const read = fs.readFile;
    fs.readFile = async (file, ...rest) => {
      const data = await read(file, ...rest);
      if (!String(file).endsWith('events/example/config.json')) return data;
      const config = JSON.parse(data);
      Object.assign(config.layout, { W: 1436, H: 3600 });
      return JSON.stringify(config);
    };
    syncBuiltinESMExports();
  `);
  const owner = await organiser('art-tall');
  const { slug } = await ownArtEvent(owner, 'Tall');
  assert.equal((await putArt(owner, slug, 'bg', png(1436, 3600))).status, 200);
  assert.equal((await putArt(owner, slug, 'bg', png(1436, 3601))).status, 415);
});

test('operator artwork survives a restart while another event is active', async () => {
  await start('art-operator');
  const operator = { Authorization: 'Bearer fixture-admin-token' };
  const own = { ...settings, art: 'own', action: 'edit', current: 'example', name: 'First' };
  assert.equal((await setup(operator, own)).status, 200);
  const { name } = await (await putArt(operator, 'example', 'bg', png(2048, 2048, 17 * 1024 * 1024))).json();
  assert.match(name, /^art-bg-/, 'the largest re-encoded PNG is accepted');
  const second = (await (await setup(operator, { ...settings, action: 'create', current: 'example', name: 'Second' })).json()).slug;
  await stop();
  await start('art-operator');
  assert.equal((await setup(operator, { action: 'switch', current: second, target: 'example' })).status, 200);
  assert.equal((await fetch(artUrl('example', name), { headers: operator })).status, 200);
});

test('an organiser page carries none of the base event’s name, date, text or artwork', async () => {
  const marks = ['Zanzibar Gala', '1999-09-09', 'hosted by Quillon', '#QuillonNight', 'art-bg-', 'art-fg-'];
  await start('base-privacy', {}, `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const read = fs.readFile;
    fs.readFile = async (file, ...rest) => {
      const data = await read(file, ...rest);
      if (!String(file).endsWith('events/example/config.json')) return data;
      const config = JSON.parse(data);
      Object.assign(config, { name: 'Zanzibar Gala', date: '1999-09-09' });
      config.page.host = 'hosted by Quillon';
      config.strip.text = { hashtag: '#QuillonNight' };
      return JSON.stringify(config);
    };
    syncBuiltinESMExports();
  `);
  const operator = { Authorization: 'Bearer fixture-admin-token' };
  const own = { ...settings, art: 'own', action: 'edit', current: 'example', name: 'Zanzibar Gala', date: '1999-09-09' };
  assert.equal((await setup(operator, own)).status, 200);
  assert.equal((await putArt(operator, 'example', 'bg', png(1080, 1920))).status, 200);
  const operatorPage = await adminPage(operator);
  for (const mark of marks.slice(0, -1)) assert.ok(operatorPage.includes(mark), `the operator still receives ${mark}`);

  const newcomer = await organiser('privacy-organiser');
  const empty = await adminPage(newcomer);
  await createEvent(newcomer, 'Their party');
  for (const page of [empty, await adminPage(newcomer)]) {
    for (const mark of marks) assert.ok(!page.includes(mark), `an organiser page holds ${mark}`);
  }
});

const linkToken = async (admin) => {
  const page = await adminPage(admin);
  const match = page.match(/https:\/\/booth\.example\.test\/e#([\w-]{43})"/);
  assert.ok(match, 'missing event link');
  return match[1];
};
const redeem = (token) => fetch(origin + '/e', { method: 'POST', body: new URLSearchParams({ token }), redirect: 'manual' });
async function guest(token) {
  const response = await redeem(token);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  const Cookie = cookieOf(response, 'booth_writer');
  assert.ok(Cookie && !Cookie.includes(token));
  return { Cookie };
}

test('hosted homepage and login pages reveal no operator event', async () => {
  await start('home');
  for (const route of ['/', '/party.html', '/admin/login', '/booth/login']) {
    const page = await (await fetch(origin + route)).text();
    assert.ok(!page.includes('Example Event') && !page.includes('id="galleryTab"'), route);
    assert.match(page, /privacy\.html/);
    if (route === '/') assert.match(page, /event link/i);
  }
  // The landing page and on-device booth are plain static files beside it.
  assert.match(await (await fetch(origin + '/index.html')).text(), /href="booth\.html\?try"/);
  assert.match(await (await fetch(origin + '/booth.html?try')).text(), /js\/public-mode\.js/);
  const entry = await fetch(origin + '/e');
  assert.equal(entry.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(entry.headers.get('cache-control'), 'no-store');
});

test('event links isolate lists, files, downloads and pending uploads while single-session links stay independent', async () => {
  await start('links');
  const a = await organiser('alice'), b = await organiser('bob');
  const first = await createEvent(a, 'Garden');
  const second = await createEvent(b, 'Orchard');
  const token = await linkToken(a), other = await linkToken(b);
  const one = await guest(token), two = await guest(other);
  const get = (route, headers = one) => fetch(origin + route, { headers });
  const read = async (route, headers) => (await get(route, headers)).json();
  const saved = async (headers, slug, marker) => {
    const session = await (await createSession(headers, slug)).json();
    for (const file of ['strip.jpg', 'thumb.jpg', 'replay.gif', 'print.jpg']) {
      assert.equal((await upload(session, file, marker + file, slug)).status, 200);
    }
    return session;
  };
  const x = await saved(one, first.slug, 'first-'), y = await saved(two, second.slug, 'second-');
  await fs.mkdir(path.join(storage, 'legacy01'));
  await fs.writeFile(path.join(storage, 'legacy01', 'strip.jpg'), 'legacy-strip');
  assert.equal((await createSession(two, first.slug)).status, 409);
  assert.equal((await upload(x, 'strip.jpg', 'wrong', second.slug)).status, 409);
  for (const [headers, own, foreign, name, marker] of [[one, x, y, 'Garden', 'first-'], [two, y, x, 'Orchard', 'second-']]) {
    const config = await read('/event/config.json', headers);
    assert.equal(config.name, name);
    assert.ok(!JSON.stringify(config).includes(token) && !JSON.stringify(config).includes(other));
    assert.equal((await get('/event/icon.png', headers)).status, 200);
    assert.equal((await get('/event/strip.jpg', headers)).status, 404);
    const gallery = await read('/api/gallery', headers);
    assert.deepEqual(gallery.items.map(i => i.id), [own.id]);
    assert.equal(await (await get(gallery.items[0].thumbnailUrl, headers)).text(), marker + 'thumb.jpg');
    for (const id of [foreign.id, 'legacy01']) {
      assert.equal((await get(`/api/gallery/${id}/thumbnail`, headers)).status, 404);
    }
    const wall = await read('/api/wall', headers);
    assert.equal(wall.items.length, 1);
    const thumb = '/wall/' + wall.items[0].key + '.jpg';
    const response = await get(thumb, headers);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(await response.text(), marker + 'thumb.jpg');
    assert.equal((await get(thumb, headers === one ? two : one)).status, 404);
    for (const visitor of [{}, headers === one ? two : one]) {
      const page = await (await get('/s/' + own.id, visitor)).text();
      assert.ok(page.includes(name) && !page.includes(foreign.id));
      assert.equal((await read(`/api/session/${own.id}/status`, visitor)).gif, 'ready');
      for (const file of ['strip.jpg', 'replay.gif']) {
        assert.equal(await (await get(`/s/${own.id}/${file}`, visitor)).text(), marker + file);
      }
      for (const file of ['thumb.jpg', 'print.jpg', '.delivery.json']) {
        assert.equal((await get(`/s/${own.id}/${file}`, visitor)).status, 404);
      }
    }
  }
  assert.equal(await (await get('/s/legacy01/strip.jpg', {})).text(), 'legacy-strip');
  assert.doesNotMatch(await (await get('/s/legacy01')).text(), /Garden|Orchard|Example Event/);
  assert.equal((await read('/api/session/legacy01/status')).strip, 'ready');
  for (const route of ['/api/gallery', '/api/wall']) {
    assert.equal((await get(route, { ...two, 'X-Event-Slug': first.slug })).status, 401);
  }
  for (const route of ['/admin', '/admin/manifest.json', '/admin/archive.tar', '/admin/archive.tar.gz', `/admin/s/${y.id}/print.jpg`]) {
    assert.equal((await get(route)).status, 401);
  }
  assert.deepEqual((await read('/admin/manifest.json', a)).sessions.map(s => s.id), [x.id]);
  const page = await adminPage(a);
  assert.ok(!page.includes(other) && !page.includes(y.id) && !page.includes('Orchard'));
  for (const ext of ['tar', 'tar.gz']) {
    const bytes = Buffer.from(await (await get('/admin/archive.' + ext, a)).arrayBuffer());
    const archive = (ext === 'tar' ? bytes : gunzipSync(bytes)).toString();
    assert.match(archive, /first-print.jpg/);
    assert.doesNotMatch(archive, /second-|legacy-strip/);
  }
  assert.equal(await (await get(`/admin/s/${x.id}/print.jpg`, a)).text(), 'first-print.jpg');
  assert.equal((await get(`/admin/s/${y.id}/print.jpg`, a)).status, 404);
});

test('replacement revokes only link devices and survives edits and restarts', async () => {
  await start('replace');
  const a = await organiser('alice'), b = await organiser('bob');
  const event = await createEvent(a, 'First');
  await createEvent(b, 'Second');
  const old = await linkToken(a);
  const devices = [await guest(old), await guest(old)];
  const another = await createEvent(a, 'Another party');
  const separate = await linkToken(a);
  assert.notEqual(old, separate);
  assert.equal((await createSession(await guest(old), another.slug)).status, 409);
  assert.equal((await setup(a, { action: 'switch', current: another.slug, target: event.slug })).status, 200);
  assert.equal(await linkToken(a), old);
  const unaffected = [await guest(separate), await booth(event.code), await guest(await linkToken(b))];
  const change = { action: 'replaceLink', current: event.slug };
  assert.equal((await setup(devices[0], change)).status, 401);
  const stale = await setup(b, change);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).stale, 'event');
  assert.equal((await setup(a, { ...change, linkVersion: 'chosen' })).status, 400);
  assert.equal((await setup(a, change)).status, 200);
  const fresh = await linkToken(a);
  assert.notEqual(fresh, old);
  assert.equal((await setup(a, { ...settings, action: 'edit', current: event.slug })).status, 200);
  assert.equal(await linkToken(a), fresh);
  await stop();
  await start('replace');
  for (const headers of devices) {
    assert.equal((await createSession(headers, event.slug)).status, 401);
    assert.equal((await fetch(origin + '/api/gallery', { headers })).status, 401);
  }
  for (const headers of [...unaffected, await guest(fresh)]) {
    assert.equal((await fetch(origin + '/api/session', { headers })).status, 200);
    const elsewhere = { ...headers, 'X-Event-Slug': 'example' };
    assert.equal((await fetch(origin + '/api/session', { headers: elsewhere })).status, 401);
  }
  const wrong = await redeem(old);
  assert.equal(wrong.status, 401);
  const near = await redeem(fresh.slice(0, -1) + (fresh.endsWith('a') ? 'b' : 'a'));
  assert.equal(near.status, 401);
  assert.equal(await wrong.text(), await near.text());
  for (let i = 0; i < 12; i++) assert.equal((await redeem(old)).status, 401);
  assert.equal((await redeem(fresh)).status, 204);
  for (let i = 0; i < 10; i++) assert.equal((await signInBooth('wrong')).status, 401);
  assert.equal((await signInBooth(event.code)).status, 429);
  assert.equal((await redeem(fresh)).status, 204);
});

test('artwork changes keep their own tighter limits and leave photo uploads alone', async () => {
  await start('art-slots');
  const owners = [];
  for (const sub of ['ada', 'bea', 'cal', 'dee', 'eve']) {
    const headers = await organiser(sub);
    owners.push({ headers, ...await ownArtEvent(headers, sub) });
  }
  const requests = [];
  const pending = async ({ headers, slug }) => {
    const request = http.request(artUrl(slug, 'bg'), { method: 'PUT', headers: { ...headers, Expect: '100-continue' } });
    request.on('error', () => {});
    requests.push(request);
    await once(request, 'continue');
  };
  const busy = async ({ headers, slug }) => assert.equal((await removeArt(headers, slug, 'fg')).status, 429);
  const [ada, , , , eve] = owners;
  try {
    await pending(ada);
    await pending(ada);
    await busy(ada);
    assert.equal((await removeArt(eve.headers, eve.slug, 'fg')).status, 200);
    for (const owner of owners.slice(1, 4)) { await pending(owner); await pending(owner); }
    await busy(eve);
    const session = await (await createSession(await booth(ada.code), ada.slug)).json();
    assert.equal((await upload(session, 'strip.jpg', 'photo', ada.slug)).status, 200);
  } finally {
    for (const request of requests) request.destroy();
  }
});

test('uploaded artwork stays with its own event and is never stored by a browser', async () => {
  await start('art-isolation');
  const people = [];
  for (const [sub, width] of [['alice', 1080], ['bob', 900]]) {
    const admin = await organiser(sub);
    const event = await ownArtEvent(admin, sub);
    const bytes = png(width, 1920);
    const { name } = await (await putArt(admin, event.slug, 'bg', bytes)).json();
    const token = await linkToken(admin);
    people.push({ sub, admin, ...event, bytes, name, token, device: await guest(token) });
  }
  const [alice, bob] = people;
  const get = (route, headers = {}) => fetch(origin + route, { headers });
  const served = async (route, headers, bytes) => {
    const response = await get(route, headers);
    assert.equal(response.status, 200, route);
    assert.equal(response.headers.get('cache-control'), 'no-store', route);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes, route);
  };
  const preview = (person) => `/admin/artwork/${person.slug}/${person.name}`;
  const seesOwnArt = async (person, device) => {
    const response = await get('/event/config.json', device);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).art.bg, person.name);
    await served(`/event/${person.name}`, device, person.bytes);
  };
  for (const [own, foreign] of [[alice, bob], [bob, alice]]) {
    await seesOwnArt(own, own.device);
    await served(preview(own), own.admin, own.bytes);
    assert.equal((await get(`/event/${foreign.name}`, own.device)).status, 404);
    assert.equal((await get(preview(foreign), own.admin)).status, 404);
    assert.equal((await get(`/admin/artwork/${own.slug}/${foreign.name}`, own.admin)).status, 404);
    for (const route of ['/event/config.json', `/event/${own.name}`, preview(own)]) {
      assert.equal((await get(route)).status, 401, route);
    }
  }

  const stored = await pageBytes(alice.admin);
  const booted = await booth(alice.code);
  assert.equal((await setup(alice.admin, { action: 'replaceLink', current: alice.slug })).status, 200);
  const fresh = await linkToken(alice.admin);
  const afterReplacement = async (admin) => {
    for (const route of ['/event/config.json', `/event/${alice.name}`]) {
      assert.equal((await get(route, alice.device)).status, 401, route);
    }
    await seesOwnArt(alice, await guest(fresh));
    await seesOwnArt(alice, booted);
    await seesOwnArt(bob, bob.device);
    await served(preview(alice), admin, alice.bytes);
    assert.equal(await pageBytes(admin), stored);
  };
  await afterReplacement(alice.admin);
  await stop();
  await start('art-isolation');
  const admin = await organiser('alice');
  await afterReplacement(admin);

  assert.equal((await fetch(`${origin}/admin/logout`, { method: 'POST', headers: admin, redirect: 'manual' })).status, 303);
  assert.equal((await get(preview(alice), admin)).status, 401);
  assert.equal((await get(preview(alice), await organiser('bob'))).status, 404);
});

test('without Google sign-in the operator keeps cached previews and the booth link', async () => {
  await start('art-operator', { GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', RETENTION_DAYS: '1' });
  const operator = { Authorization: 'Bearer fixture-admin-token' };
  const page = await adminPage(operator);
  assert.match(page, /<a [^>]*href="\/booth\/login" target="_blank"/);
  assert.match(page, /Deleted 1 day after the last upload</);
  assert.match(page, /<form id="signOut" method="POST" action="\/admin\/logout">\s*<button [^>]*id="signOutButton"/);
  const other = await setup(operator, { ...settings, action: 'edit', current: 'example', account: 'someone-else' });
  assert.equal((await other.json()).stale, 'account');
  assert.equal((await setup(operator, { ...settings, art: 'own', action: 'edit', current: 'example' })).status, 200);
  const { name } = await (await putArt(operator, 'example', 'bg', png(1080, 1920))).json();
  const preview = await fetch(artUrl('example', name), { headers: operator });
  assert.equal(preview.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  const session = await (await createSession(await booth('fixture-booth-token'), 'example')).json();
  assert.match(await (await fetch(`${origin}/s/${session.id}`)).text(), /Back to booth/);
});

test('events saved before per-size artwork load unchanged with their images as the all-sizes artwork', async () => {
  const dir = path.join(root, 'legacy-own-art');
  const slug = 'party-0123456789abcdef01234567';
  const legacyBg = 'art-bg-111111111111111111111111.jpg';
  const legacyFg = 'art-fg-222222222222222222222222.png';
  const orgId = crypto.createHash('sha256').update('legacy-host').digest('hex').slice(0, 32);
  const orgFile = path.join(dir, '.organisers', `${orgId}.json`);
  const legacyRecord = {
    email: 'legacy-host@example.com',
    active: slug,
    events: [{
      ...settings,
      art: 'own',
      slug,
      name: 'Legacy Gala',
      artwork: { bg: legacyBg, fg: legacyFg },
    }],
  };
  await fs.mkdir(path.join(dir, '.organisers'), { recursive: true });
  await fs.mkdir(path.join(dir, slug, '.art'), { recursive: true });
  await fs.writeFile(orgFile, JSON.stringify(legacyRecord));
  const bgBytes = jpeg(1080, 1920);
  const fgBytes = png(1080, 1920);
  await fs.writeFile(path.join(dir, slug, '.art', legacyBg), bgBytes);
  await fs.writeFile(path.join(dir, slug, '.art', legacyFg), fgBytes);

  await start('legacy-own-art');
  // No manual migration: the stored file is untouched on boot.
  assert.deepEqual(JSON.parse(await fs.readFile(orgFile, 'utf8')), legacyRecord);

  const owner = await organiser('legacy-host');
  const page = await adminPage(owner);
  assert.match(page, /<details class="art-group art-fallback" data-size="all" open>/);
  const setupArtwork = (html) => JSON.parse(html.match(/<script type="application\/json" id="setupData">([^<]*)<\/script>/)[1]).artwork;
  assert.deepEqual(setupArtwork(page), { bg: legacyBg, fg: legacyFg });

  const code = page.match(/id="boothCode">([0-9A-F-]+)<\/code>/)[1];
  const device = await booth(code);
  const loaded = await boothConfig(device);
  assert.equal(loaded.art.bg, legacyBg);
  assert.equal(loaded.art.fg, legacyFg);
  assert.equal(loaded.art.bgZoom, 1);
  assert.equal(loaded.art.scrim, false);
  assert.equal(loaded.art.paperUnderlay, true);
  assert.deepEqual(loaded.styles.map((s) => s.art), [undefined, undefined, undefined]);
  assert.deepEqual(Buffer.from(await (await fetch(`${origin}/event/${legacyBg}`, { headers: device })).arrayBuffer()), bgBytes);
  assert.deepEqual(Buffer.from(await (await fetch(`${origin}/event/${legacyFg}`, { headers: device })).arrayBuffer()), fgBytes);

  // Overriding 4up gives 4up its own background (without inheriting the old overlay),
  // while 2up and 3up keep the all-sizes artwork.
  const custom4 = (await (await putArt(owner, slug, '4up/d1/bg', png(1080, 1920))).json()).name;
  const updated = await boothConfig(device);
  assert.equal(updated.art.bg, legacyBg);
  assert.equal(updated.art.fg, legacyFg);
  assert.equal(updated.styles[0].art, undefined);
  assert.equal(updated.styles[1].art, undefined);
  assert.deepEqual(updated.styles[2].art, { bg: custom4, fg: null });
  assert.deepEqual(setupArtwork(await adminPage(owner)), {
    bg: legacyBg, fg: legacyFg, sizes: { '4up': [{ id: 'd1', bg: custom4 }] },
  });
});

test('per-size artwork validates size IDs, shares the storage allowance and cleans up removed files', async () => {
  await start('per-size-art', { ORGANISER_MAX_STORAGE_BYTES: '9000' });
  const owner = await organiser('size-owner');
  const { slug, code } = await ownArtEvent(owner, 'Per Size');
  const device = await booth(code);

  for (const bad of ['5up/d1/bg', 'default/d1/bg', 'constructor/d1/bg', '__proto__/d1/bg', '2up/d1/logo', 'all/d1/bg', 'logo', '2up/bg', 'all/bg']) {
    assert.equal((await putArt(owner, slug, bad, png(10, 10))).status, 404, bad);
    assert.equal((await removeArt(owner, slug, bad)).status, 404, bad);
  }
  assert.equal((await putArt({}, slug, '2up/d1/bg', png(10, 10))).status, 401);
  assert.equal((await putArt(await organiser('stranger'), slug, '2up/d1/bg', png(10, 10))).status, 404);

  const bg2 = (await (await putArt(owner, slug, '2up/d1/bg', png(10, 10, 3000))).json()).name;
  const fg2 = (await (await putArt(owner, slug, '2up/d1/fg', png(10, 10, 2000))).json()).name;
  const bgAll = (await (await putArt(owner, slug, 'bg', png(10, 10, 2500))).json()).name;

  // Quota spans all sizes plus the all-sizes fallback.
  assert.equal((await putArt(owner, slug, '3up/d1/bg', png(10, 10, 2000))).status, 507);

  let config = await boothConfig(device);
  assert.equal(config.art.bg, bgAll);
  assert.deepEqual(config.styles.find((s) => s.id === '2up').art, { bg: bg2, fg: fg2 });
  assert.equal(config.styles.find((s) => s.id === '3up').art, undefined);
  for (const file of [bg2, fg2, bgAll]) {
    assert.equal((await fetch(`${origin}/event/${file}`, { headers: device })).status, 200);
  }

  // Removing 2up's artwork deletes its files and frees quota so 3up can upload.
  assert.equal((await removeArt(owner, slug, '2up/d1/bg')).status, 200);
  assert.equal((await removeArt(owner, slug, '2up/d1/fg')).status, 200);
  assert.equal((await fetch(`${origin}/event/${bg2}`, { headers: device })).status, 404);
  assert.deepEqual(await artFiles(slug), [bgAll]);

  const bg3 = (await (await putArt(owner, slug, '3up/d1/bg', png(10, 10, 2000))).json()).name;
  config = await boothConfig(device);
  assert.equal(config.styles.find((s) => s.id === '2up').art, undefined);
  assert.deepEqual(config.styles.find((s) => s.id === '3up').art, { bg: bg3, fg: null });
  assert.deepEqual((await artFiles(slug)).sort(), [bgAll, bg3].sort());
});

test('several designs stay private, count toward the same quota and free space when removed', async () => {
  await start('size-designs', { ORGANISER_MAX_STORAGE_BYTES: '9000' });
  let owner = await organiser('design-owner');
  const { slug, code } = await ownArtEvent(owner, 'More designs');
  const device = await booth(code);
  const other = await organiser('design-stranger');
  const { code: otherCode } = await ownArtEvent(other, 'Other event');
  const otherDevice = await booth(otherCode);
  const image = png(10, 10, 1400);

  const saveImage = async (target, body = image) => {
    const response = await putArt(owner, slug, target, body);
    assert.equal(response.status, 200, target);
    return (await response.json()).name;
  };
  const config2up = async () => (await boothConfig(device)).styles.find((s) => s.id === '2up');

  const first = await saveImage('2up/d1/bg');
  assert.equal((await config2up()).designs, undefined);
  assert.equal((await putArt(owner, slug, '2up/d02/bg', image)).status, 404);
  assert.equal((await putArt(owner, slug, '2up/d2/fg', image)).status, 400);
  assert.equal((await putArt(other, slug, '2up/d2/bg', image)).status, 404);

  const second = await saveImage('2up/d2/bg');
  const overlay = await saveImage('2up/d2/fg');
  await saveImage('2up/d3/bg');
  await saveImage('2up/d4/bg');
  assert.equal((await putArt(owner, slug, '2up/d5/bg', image)).status, 400);
  assert.equal((await putArt(owner, slug, '3up/d1/bg', png(10, 10, 2000))).status, 507);
  const style = await config2up();
  assert.equal(style.designs.length, 4);
  assert.deepEqual(style.designs.slice(0, 2), [
    { id: 'd1', bg: first, fg: null },
    { id: 'd2', bg: second, fg: overlay },
  ]);
  for (const file of [second, overlay]) {
    assert.equal((await fetch(`${origin}/event/${file}`, { headers: device })).status, 200);
    assert.equal((await fetch(`${origin}/event/${file}`, { headers: otherDevice })).status, 404);
  }

  await stop();
  await start('size-designs', { ORGANISER_MAX_STORAGE_BYTES: '9000' });
  owner = await organiser('design-owner');
  const reloaded = await config2up();
  assert.deepEqual(reloaded.designs, style.designs);
  assert.equal((await removeArt(owner, slug, '2up/d2/bg')).status, 400);
  assert.equal((await removeArt(owner, slug, '2up/d2')).status, 200);
  assert.deepEqual((await config2up()).designs.map((d) => d.id), ['d1', 'd3', 'd4']);
  const files = await artFiles(slug);
  assert.ok(!files.includes(second) && !files.includes(overlay));
  await saveImage('3up/d1/bg', png(10, 10, 2000));
});

test('the only design left for a size may be an overlay alone, whatever its id', async () => {
  await start('sole-design');
  const owner = await organiser('sole-owner');
  const { slug, code } = await ownArtEvent(owner, 'Sole design');
  const device = await booth(code);
  const put = async (target) => (await putArt(owner, slug, target, png(10, 10))).status;
  assert.equal(await put('2up/d1/bg'), 200);
  assert.equal(await put('2up/d2/bg'), 200);
  assert.equal(await put('2up/d2/fg'), 200);
  assert.equal((await removeArt(owner, slug, '2up/d1')).status, 200);
  assert.equal((await removeArt(owner, slug, '2up/d2/bg')).status, 200);
  const style = async () => (await boothConfig(device)).styles.find((s) => s.id === '2up');
  assert.equal((await style()).art.bg, null);

  assert.equal(await put('2up/d3/fg'), 400);
  assert.equal(await put('2up/d3/bg'), 200);
  assert.equal(await put('2up/d2/fg'), 200);
  assert.deepEqual((await style()).designs.map((d) => d.id), ['d2', 'd3']);
});

test('saved artwork for a size the base event no longer has does not stop startup', async () => {
  const dir = path.join(root, 'renamed-size');
  const slug = 'party-0123456789abcdef01234567';
  const gone = 'Six_Photo_Layout_From_Last_Season';
  const artwork = { sizes: { [gone]: [{ id: 'd1', bg: 'art-bg-111111111111111111111111.jpg' }] } };
  const orgId = crypto.createHash('sha256').update('renamed-host').digest('hex').slice(0, 32);
  await fs.mkdir(path.join(dir, '.organisers'), { recursive: true });
  await fs.mkdir(path.join(dir, '.events'), { recursive: true });
  await fs.writeFile(path.join(dir, '.organisers', `${orgId}.json`), JSON.stringify({
    email: 'renamed-host@example.com', active: slug,
    events: [{ ...settings, art: 'own', slug, name: 'Old sizes', artwork }],
  }));
  await fs.writeFile(path.join(dir, '.events', 'example.json'), JSON.stringify({
    active: 'example', events: [{ ...settings, art: 'own', slug: 'example', artwork }],
  }));

  await start('renamed-size');
  const owner = await organiser('renamed-host');
  const code = (await adminPage(owner)).match(/id="boothCode">([0-9A-F-]+)<\/code>/)[1];
  const config = await boothConfig(await booth(code));
  assert.equal(config.name, 'Old sizes');
  assert.deepEqual(config.styles.map((s) => s.art), [undefined, undefined, undefined]);
});
