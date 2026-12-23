import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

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
  if (!child || child.exitCode !== null) return;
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
  const { slug } = await response.json();
  const page = await adminPage(headers);
  return { slug, code: page.match(/class="booth-code"><code>([0-9A-F-]+)<\/code>/)[1] };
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
  assert.match(page, /Storage: <strong>0 B of 1024\.0 MB<\/strong> used/);
  assert.match(page, /Photos are deleted automatically 30 days after they’re taken/);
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
  assert.equal(await config({}), 'Example Event');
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
  assert.deepEqual(await gallery({}), []);
  assert.equal((await fetch(`${origin}/api/gallery/${aliceSession.id}/thumbnail`, { headers: bobBooth })).status, 404);

  // Each organiser's admin routes cover only their own event.
  const manifest = async (headers) => (await (await fetch(`${origin}/admin/manifest.json`, { headers })).json()).sessions.map((s) => s.id);
  assert.deepEqual(await manifest(alice), [aliceSession.id]);
  assert.deepEqual(await manifest(bob), [bobSession.id]);
  assert.deepEqual(await manifest({ Authorization: 'Bearer fixture-admin-token' }), []);
  const archive = await (await fetch(`${origin}/admin/archive.tar`, { headers: bob })).text();
  assert.ok(archive.includes('bob strip') && !archive.includes('alice strip'));
  assert.doesNotMatch(await adminPage(bob), /Alice Party|alice strip|alice@example/);
  assert.equal((await setup(bob, { action: 'switch', current: b.slug, target: a.slug })).status, 400);
  assert.equal((await setup(bob, { ...settings, action: 'edit', current: a.slug, name: 'Taken' })).status, 409);
  assert.equal((await setup(bob, { ...settings, action: 'edit', current: b.slug, name: 'Bob Renamed' })).status, 200);
  assert.equal(await config(aliceBooth), 'Alice Party');
  assert.equal(await config(bobBooth), 'Bob Renamed');

  // Guest pages use the session's own event and say when photos are deleted.
  const guest = await (await fetch(`${origin}/s/${aliceSession.id}`)).text();
  assert.match(guest, /Alice Party/);
  assert.doesNotMatch(guest, /Back to booth/);
  assert.match(guest, /These photos are deleted from the booth server on \d{1,2} \w+ \d{4}, 30 days after they were taken\./);
  assert.equal(await (await fetch(`${origin}/s/${bobSession.id}/strip.jpg`)).text(), 'bob strip');
  const expired = await (await fetch(`${origin}/s/missing1`)).text();
  assert.match(expired, /Photos unavailable\./);
  assert.doesNotMatch(expired, /Example Event|Back to booth/);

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
  assert.match(page, /Photos are deleted automatically 1 day after they’re taken/);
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
  const { items: [wallItem] } = await (await fetch(`${origin}/api/wall`)).json();

  const routes = ['/event/config.json', '/event/icon.png', '/api/gallery', '/api/wall',
    `/api/gallery/${session.id}/thumbnail`, `/wall/${wallItem.key}.jpg`];
  for (const route of routes) {
    assert.equal((await fetch(origin + route)).status, 200, route);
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
  await start('write-slots');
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
