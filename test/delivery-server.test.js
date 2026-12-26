import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import vm from 'node:vm';
import { eventConfig } from '../server-events.js';

const project = fileURLToPath(new URL('../', import.meta.url));
let root, storage, child, origin;
const slug = 'example';
const boothAuth = { Authorization: 'Bearer fixture-booth-token' };
const adminAuth = { Authorization: 'Bearer fixture-admin-token' };
const writes = new Map();
async function start(env = {}) {
  child = spawn(process.execPath, ['server.js'], {
    cwd: project,
    env: {
      PATH: process.env.PATH, PORT: '0', EVENT: slug, DATA_DIR: storage, RETENTION_DAYS: '0',
      BOOTH_TOKEN: 'fixture-booth-token', ADMIN_TOKEN: 'fixture-admin-token', ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  origin = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(output || 'Server startup timed out')), 10000);
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.once('error', reject);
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
before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'booth-delivery-test-'));
  storage = path.join(root, 'delivery');
  await start();
});
after(async () => { await stop(); await fs.rm(root, { recursive: true, force: true }); });
async function restart(name, env) {
  await stop();
  storage = path.join(root, name);
  await start(env);
}

async function create(key, extra = {}, headers = boothAuth) {
  const response = await fetch(`${origin}/api/session`, {
    method: 'POST', headers, body: JSON.stringify({ clientSessionId: key, eventSlug: slug, gifExpected: true, ...extra }),
  });
  if (response.ok) {
    const { id, writeToken } = await response.clone().json();
    assert.ok(writeToken);
    writes.set(id, writeToken);
  }
  return response;
}
const writeHeaders = (id) => ({ Authorization: `Bearer ${writes.get(id)}` });
const put = (id, file, data, headers = writeHeaders(id), extra) => fetch(`${origin}/api/session/${id}/${file}`, {
  method: 'PUT', body: data, headers, ...extra,
});
const patch = (id, headers = writeHeaders(id)) => fetch(`${origin}/api/session/${id}/status`, {
  method: 'PATCH', body: JSON.stringify({ gif: 'unavailable' }), headers,
});
const status = (id) => fetch(`${origin}/api/session/${id}/status`);

test('party mode serves both shared pack layers as SVG images', async () => {
  for (const layer of ['background', 'stickers']) {
    const response = await fetch(`${origin}/art-packs/birthday/${layer}.svg`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/svg+xml');
    assert.match(await response.text(), /^<svg /);
  }
});

test('concurrent creates and a server restart keep the same session ID', async () => {
  const requests = await Promise.all(Array.from({ length: 8 }, () => create('stable-client-key-0001')));
  const credentials = await Promise.all(requests.map(async (r) => { assert.equal(r.status, 200); return r.json(); }));
  const ids = credentials.map((session) => session.id);
  assert.equal(new Set(ids).size, 1);
  await stop(); await start();
  assert.deepEqual(await (await create('stable-client-key-0001', { remoteId: ids[0] })).json(), credentials[0]);
  assert.equal((await fs.readdir(path.join(storage, slug))).length, 1);
});

test('strip is usable while GIF is pending, and later GIF publication updates status', async () => {
  const { id } = await (await create('progressive-client-0002')).json();
  assert.equal((await (await status(id)).json()).gif, 'pending');
  assert.equal((await put(id, 'strip.jpg', 'complete photo')).status, 200);
  const response = await status(id);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { strip: 'ready', gif: 'pending', stripUrl: `/s/${id}/strip.jpg`, gifUrl: null });
  const page = await (await fetch(`${origin}/s/${id}`)).text();
  assert.ok(page.includes('data-theme="dark"'));
  assert.ok(page.includes('<h1 id="deliveryTitle" aria-live="polite">Your photo strip is ready.</h1>'));
  assert.ok(!page.includes('Your night, to keep.'));
  assert.ok(page.indexOf('id="saveStrip"') < page.indexOf('id="stripImage"'));
  assert.ok(page.includes('/js/guest.js'));
  assert.equal((await put(id, 'replay.gif', 'GIF89a completed')).status, 200);
  assert.equal((await (await status(id)).json()).gif, 'ready');
});

test('identical upload retries preserve strip mtime and gallery order', async () => {
  const { id } = await (await create('idempotent-upload-0003')).json();
  await put(id, 'strip.jpg', 'unchanged');
  const file = path.join(storage, slug, id, 'strip.jpg');
  const before = (await fs.stat(file)).mtimeMs;
  await put(id, 'strip.jpg', 'unchanged');
  assert.equal((await fs.stat(file)).mtimeMs, before);
  assert.equal((await put(id, 'strip.jpg', '')).status, 400);
  assert.equal(await fs.readFile(file, 'utf8'), 'unchanged');
});

test('print delivery keeps the paper JPEG in the host exports', async () => {
  const { id } = await (await create('print-delivery-client', { gifExpected: false })).json();
  assert.equal((await put(id, 'strip.jpg', 'phone copy')).status, 200);
  assert.equal((await put(id, 'thumb.jpg', 'design preview')).status, 200);
  assert.equal((await put(id, 'print.jpg', 'paper copy')).status, 200);
  assert.equal((await fetch(`${origin}/s/${id}/print.jpg`)).status, 404);
  const gallery = await (await fetch(`${origin}/api/gallery`)).json();
  const item = gallery.items.find((item) => item.id === id);
  assert.equal(await (await fetch(`${origin}${item.stripUrl}`)).text(), 'phone copy');
  assert.equal(await (await fetch(`${origin}${item.thumbnailUrl}`)).text(), 'design preview');
  const printUrl = `${origin}/admin/s/${id}/print.jpg`;
  assert.equal((await fetch(printUrl)).status, 401);
  assert.equal(await (await fetch(printUrl, { headers: adminAuth })).text(), 'paper copy');
  const manifest = await (await fetch(`${origin}/admin/manifest.json`, { headers: adminAuth })).json();
  assert.deepEqual(manifest.sessions.find((session) => session.id === id).files, [
    { name: 'strip.jpg', size: 10 }, { name: 'print.jpg', size: 10 },
  ]);
});

test('signed-in organisers recover only the selected event’s pending prints from this browser', async () => {
  const anonymous = await fetch(`${origin}/admin`, { headers: { Accept: 'text/html' }, redirect: 'manual' });
  assert.equal(anonymous.status, 303);
  assert.equal(anonymous.headers.get('location'), '/admin/login');
  assert.equal((await fetch(`${origin}/admin`, { headers: boothAuth })).status, 401);
  const signedIn = await login('admin', 'fixture-admin-token');
  const page = await fetch(`${origin}/admin`, { headers: { Cookie: cookieValue(signedIn) } });
  assert.equal(page.status, 200);

  const jobs = [
    { key: 'failed', eventSlug: 'example', sent: {}, blobs: { print: new Blob(['failed paper']) } },
    { key: 'offline', eventSlug: 'example', sent: {}, blobs: { print: new Blob(['offline paper']) } },
    { key: 'other', eventSlug: 'other-event', sent: {}, blobs: { print: new Blob(['other paper']) } },
    { key: 'uploaded', eventSlug: 'example', sent: { print: true }, blobs: { print: new Blob(['uploaded paper']) } },
    { key: 'guest', eventSlug: 'example', sent: {}, blobs: { strip: new Blob(['guest strip']) } },
  ].map((job, index) => ({ ...job, createdAt: Date.UTC(2026, 11, 20, 12, 0, index) }));
  const objects = new Map();
  const element = () => ({ children: [], append(child) { this.children.push(child); } });
  const html = await page.text();
  const elements = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, element()]));
  elements.get('eventSetup').dataset = { current: html.match(/data-current="([^"]*)"/)[1] };
  const context = vm.createContext({
    document: {
      getElementById: (id) => elements.get(id) ?? null,
      createElement: element,
    },
    URL: { createObjectURL(blob) { const url = `blob:fixture/${objects.size}`; objects.set(url, blob); return url; } },
  });
  for (const [, src] of html.matchAll(/<script src="([^"]+)" defer><\/script>/g)) {
    if (src !== '/js/delivery.js' && src !== '/js/admin-prints.js') continue;
    const script = await fetch(`${origin}${src}`);
    assert.equal(script.status, 200);
    await vm.runInContext(await script.text(), context);
    if (context.BoothDelivery) context.BoothDelivery.IndexedDBStore.prototype.list = async () => jobs;
  }
  const links = (elements.get('localPrintList')?.children ?? []).map((row) => row.children[0]);
  assert.equal(elements.get('localPrints').hidden, false);
  assert.deepEqual(links.map((link) => link.download), ['example-offline-print.jpg', 'example-failed-print.jpg']);
  assert.deepEqual(await Promise.all(links.map((link) => objects.get(link.href).text())), ['offline paper', 'failed paper']);

  const script = await (await fetch(`${origin}/js/admin-prints.js`)).text();
  context.BoothDelivery.IndexedDBStore.prototype.list = async () => jobs.filter((job) => job.eventSlug !== 'example');
  elements.get('localPrints').hidden = true;
  await vm.runInContext(script, context);
  assert.equal(elements.get('localPrints').hidden, false);
  const elsewhere = elements.get('localPrintStatus').textContent;
  assert.match(elsewhere, /for this event.*switch/i);
  assert.doesNotMatch(elsewhere, /other-event|\d/);
  context.BoothDelivery.IndexedDBStore.prototype.list = async () => [];
  elements.get('localPrints').hidden = true;
  await vm.runInContext(script, context);
  assert.equal(elements.get('localPrints').hidden, true);
});

test('unavailable replay state never overrides a completed file', async () => {
  const { id } = await (await create('unavailable-replay-0004')).json();
  assert.equal((await (await patch(id)).json()).gif, 'unavailable');
  await put(id, 'replay.gif', 'GIF89a recovered');
  assert.equal((await (await patch(id)).json()).gif, 'ready');
});

test('event mismatch, invalid IDs, and private metadata are rejected', async () => {
  assert.equal((await create('different-event-0005', { eventSlug: 'other-event' })).status, 409);
  assert.equal((await create('../invalid')).status, 400);
  assert.equal((await create('invalid-gif-type-0005', { gifExpected: 'yes' })).status, 400);
  const { id } = await (await create('event-guard-client-0005')).json();
  assert.equal((await put(id, 'strip.jpg', 'wrong event', { ...writeHeaders(id), 'X-Event-Slug': 'other-event' })).status, 409);
  assert.equal((await put(id, '.delivery.json', '{}')).status, 404);
  assert.equal((await fetch(`${origin}/s/${id}/.delivery.json`)).status, 404);
  assert.equal((await status('bad')).status, 404);
  assert.equal((await status('missing1')).status, 404);
  const missingPage = await fetch(`${origin}/s/missing1`);
  assert.equal(missingPage.status, 404);
  const missingHtml = await missingPage.text();
  assert.ok(missingHtml.includes('Photos unavailable.'));
  assert.ok(missingHtml.includes('id="photoContent" hidden'));
});

test('old clients and legacy sessions have terminal file-derived statuses', async () => {
  const { id, writeToken } = await (await fetch(`${origin}/api/session`, { method: 'POST', headers: boothAuth })).json();
  writes.set(id, writeToken);
  await stop(); await start();
  assert.equal((await put(id, 'strip.jpg', 'old client')).status, 200);
  assert.equal((await (await status(id)).json()).gif, 'not_requested');
  const dir = path.join(storage, 'legacy01');
  await fs.mkdir(dir); await fs.writeFile(path.join(dir, 'strip.jpg'), 'legacy photo');
  assert.equal((await (await status('legacy01')).json()).strip, 'ready');
  assert.equal((await (await status('legacy01')).json()).gif, 'not_requested');
});

test('guest links stay public and credentials only permit their designated writes', async () => {
  const guest = await create('scoped-write-client');
  assert.equal(guest.status, 200);
  assert.equal((await create('anonymous-client-0001', {}, {})).status, 401);
  assert.equal((await create('admin-not-a-booth', {}, adminAuth)).status, 401);
  const { id, writeToken } = await guest.json();
  const other = await (await create('another-booth-session')).json();
  assert.notEqual(writeToken, other.writeToken);
  assert.equal((await put(id, 'strip.jpg', 'photo', {})).status, 401);
  assert.equal((await put(id, 'strip.jpg', 'photo', writeHeaders(other.id))).status, 401);
  assert.equal((await put(id, 'strip.jpg', 'photo', boothAuth)).status, 401);
  assert.equal((await patch(id, {})).status, 401);
  assert.equal((await patch(id, writeHeaders(other.id))).status, 401);
  assert.equal((await put(id, 'strip.jpg', 'photo')).status, 200);
  assert.equal((await patch(id)).status, 200);
  assert.equal(await (await fetch(`${origin}/s/${id}/strip.jpg`)).text(), 'photo');
  const gallery = await (await fetch(`${origin}/api/gallery`)).text();
  assert.ok(gallery.includes(`/s/${id}`));
  assert.ok(!gallery.includes(writeToken));
  assert.equal((await put('legacy01', 'strip.jpg', 'photo', writeHeaders(id))).status, 401);
});

const login = (role, token, headers = {}) => fetch(`${origin}/${role}/login`, {
  method: 'POST', body: new URLSearchParams({ token }), redirect: 'manual', headers,
});
const cookieValue = (response) => response.headers.get('set-cookie').split(';', 1)[0];

test('booth sign-in survives restart and authorizes creation only', async () => {
  const checkSignIn = (headers) => fetch(`${origin}/api/session`, { headers });
  assert.equal((await checkSignIn()).status, 401);
  const saved = await login('booth', 'fixture-booth-token');
  assert.equal(saved.status, 303);
  const [current] = saved.headers.getSetCookie();
  assert.match(current, /^booth_writer=example\.\d+\.[\w-]+\.[\w-]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=604800$/);
  await stop(); await start();
  const cookie = { Cookie: cookieValue(saved) };
  const signedIn = await checkSignIn(cookie);
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.headers.get('cache-control'), 'no-store');
  assert.equal((await checkSignIn(boothAuth)).status, 401);
  assert.equal((await checkSignIn(adminAuth)).status, 401);
  const response = await create('cookie-authorized-client', {}, cookie);
  assert.equal(response.status, 200);
  const { id } = await response.json();
  assert.equal((await put(id, 'strip.jpg', 'photo', cookie)).status, 401);
  assert.equal((await fetch(`${origin}/admin/manifest.json`, { headers: cookie })).status, 401);
});

test('authorized retries recover existing sessions and do not recreate expired deliveries', async () => {
  await stop();
  storage = path.join(root, 'retention');
  const keptId = 'retained';
  const expiredId = 'expired1';
  const expiredToken = 'e'.repeat(43);
  const fixture = async (id, clientSessionId, date, writeToken) => {
    const dir = path.join(storage, slug, id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, '.delivery.json'), JSON.stringify({ clientSessionId, gifExpected: true, writeToken }));
    await fs.writeFile(path.join(dir, 'strip.jpg'), 'Existing photo');
    await fs.utimes(dir, date, date);
  };
  const old = new Date(Date.now() - 2 * 86400000);
  await fixture(keptId, 'kept-client-session', new Date());
  await fixture(expiredId, 'expired-client-session', old, expiredToken);
  await start({ RETENTION_DAYS: '1' });
  const recovered = await create('kept-client-session', { remoteId: keptId });
  assert.equal((await recovered.json()).id, keptId);
  assert.equal((await put(keptId, 'replay.gif', 'recovered replay')).status, 200);
  assert.equal((await put(expiredId, 'strip.jpg', 'expired photo', { Authorization: `Bearer ${expiredToken}` })).status, 401);
  assert.equal((await create('expired-client-session', { remoteId: expiredId })).status, 410);
  assert.equal((await create('expired-client-session', { createdAt: +old })).status, 410);
  assert.deepEqual(await fs.readdir(path.join(storage, slug)), [keptId]);
});

test('admin sessions expire on the server and sign-out revokes the cookie', async () => {
  await restart('admin', { ADMIN_SESSION_SECONDS: '1' });
  const manifest = (headers, query = '') => fetch(`${origin}/admin/manifest.json${query}`, { headers });
  assert.equal((await manifest({}, '?token=fixture-admin-token')).status, 401);
  assert.equal((await manifest({ Cookie: 'booth_admin=fixture-admin-token' })).status, 401);
  assert.equal((await manifest(adminAuth)).status, 200);
  const form = await login('admin', 'fixture-admin-token', { 'X-Forwarded-Proto': 'https' });
  assert.equal(form.status, 303);
  const header = form.headers.get('set-cookie');
  assert.match(header, /HttpOnly; SameSite=Strict; Path=\/admin; Max-Age=1$/);
  assert.doesNotMatch(header, /fixture-admin-token/);
  const headers = { Cookie: cookieValue(form) };
  assert.equal((await manifest(headers)).status, 200);
  const logout = await fetch(`${origin}/admin/logout`, { method: 'POST', headers, redirect: 'manual' });
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await manifest(headers)).status, 401);

  const expiring = { Cookie: cookieValue(await login('admin', 'fixture-admin-token')) };
  assert.equal((await manifest(expiring)).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 1050));
  assert.equal((await manifest(expiring)).status, 401);
});

test('only a configured proxy supplies client IP and HTTPS information', async () => {
  await restart('rate', { IP_WRITE_REQUESTS_PER_MINUTE: '2' });
  for (const client of ['198.51.100.1', '198.51.100.2']) {
    const response = await create('rate-limited-client', {}, { ...boothAuth, 'X-Forwarded-For': client });
    assert.equal(response.status, 200);
  }
  const direct = await create('blocked-client-request', {}, { ...boothAuth, 'X-Forwarded-For': '198.51.100.3' });
  assert.equal(direct.status, 429);
  assert.match(direct.headers.get('retry-after'), /^\d+$/);

  await restart('proxy', { TRUSTED_PROXY_IPS: '127.0.0.1', IP_WRITE_REQUESTS_PER_MINUTE: '1' });
  const headersFor = (ip) => ({ ...boothAuth, 'X-Forwarded-For': ip });
  const firstIp = headersFor('198.51.100.1');
  assert.equal((await create('proxy-client-first', {}, firstIp)).status, 200);
  assert.equal((await create('proxy-client-first', {}, firstIp)).status, 429);
  assert.equal((await create('proxy-client-second', {}, headersFor('198.51.100.2'))).status, 200);
  const https = await login('admin', 'fixture-admin-token', { 'X-Forwarded-Proto': 'https' });
  assert.match(https.headers.get('set-cookie'), /; Secure$/);
});

test('rejected requests leave the authenticated write budget available', async () => {
  const limit = '3';
  await restart('rejected-writes', { IP_WRITE_REQUESTS_PER_MINUTE: limit, WRITE_REQUESTS_PER_MINUTE: limit });
  const session = await create('first-authorized-session');
  assert.equal(session.status, 200);
  const { id } = await session.json();
  const invalidCredential = { Authorization: `Bearer ${'a'.repeat(43)}` };
  const metadataPath = path.join(storage, slug, id, '.delivery.json');
  const metadata = await fs.readFile(metadataPath);
  try {
    await fs.writeFile(metadataPath, '{');
    assert.equal((await create('anonymous-session', {}, {})).status, 401);
    assert.equal((await put(id, 'strip.jpg', 'photo', invalidCredential)).status, 401);
    assert.equal((await patch(id, invalidCredential)).status, 401);
    assert.equal((await put(id, 'strip.jpg', 'photo', invalidCredential)).status, 429);
    assert.equal((await patch(id, invalidCredential)).status, 429);
    assert.equal((await create('anonymous-session', {}, {})).status, 429);
  } finally { await fs.writeFile(metadataPath, metadata); }
  assert.equal((await put(id, 'strip.jpg', 'photo')).status, 200);
  assert.equal((await patch(id)).status, 200);
  assert.equal((await create('second-authorized-session')).status, 429);
});

test('storage, pending sessions and per-file limits hold across concurrent writes and restarts', async () => {
  const limits = { MAX_STORAGE_BYTES: '4112', MAX_UPLOAD_BYTES: '16', MAX_PENDING_SESSIONS: '1', MAX_SESSIONS: '1' };
  await restart('quota', limits);
  const created = await Promise.all([create('quota-first-session'), create('quota-second-session')]);
  assert.deepEqual(created.map((response) => response.status).sort(), [200, 507]);
  const { id } = await created.find((response) => response.ok).json();
  assert.equal((await put(id, 'strip.jpg', 'seventeenABCDEFGH')).status, 413);
  const chunks = (...values) => new ReadableStream({
    start(controller) {
      for (const value of values) controller.enqueue(Buffer.from(value));
      controller.close();
    },
  });
  const chunked = (name, ...values) => put(id, name, chunks(...values), writeHeaders(id), { duplex: 'half' });
  assert.equal((await chunked('strip.jpg', '123456789', '123456789')).status, 413);
  assert.equal((await chunked('strip.jpg', '12345678')).status, 200);
  assert.equal((await chunked('replay.gif', '123456789')).status, 507);
  assert.deepEqual((await fs.readdir(path.join(storage, slug, id))).sort(), ['.delivery.json', 'strip.jpg']);
  await stop();
  for (const oldSession of ['legacy01', 'other-party/session1']) {
    const dir = path.join(storage, oldSession);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'strip.jpg'), Buffer.alloc(5000));
  }
  await start(limits);
  assert.equal((await put(id, 'replay.gif', '123456789')).status, 507);
  const competing = await Promise.all([chunked('replay.gif', '12345678'), chunked('thumb.jpg', '12345678')]);
  assert.deepEqual(competing.map((response) => response.status).sort(), [200, 507]);
  assert.equal((await create('quota-after-restart')).status, 507);
});

test('stalled upload uses a bounded slot and abort removes its temporary file', async () => {
  await restart('stream', { MAX_CONCURRENT_WRITES: '1', MAX_PENDING_SESSIONS: '1' });
  const { id } = await (await create('stream-limits-test')).json();
  const dir = path.join(storage, slug, id);
  const request = http.request(`${origin}/api/session/${id}/strip.jpg`, { method: 'PUT', headers: writeHeaders(id) });
  request.on('error', () => {});
  const waitFor = async (predicate) => {
    for (let n = 0; n < 200; n++) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail('Upload temporary file did not reach the expected state');
  };
  const hasTemporary = async () => (await fs.readdir(dir)).some((name) => name.endsWith('.upload'));
  try {
    assert.equal((await create('pending-second-session')).status, 507);
    request.write('first chunk');
    await waitFor(hasTemporary);
    const busy = await saveEvent({ action: 'create' });
    assert.equal(busy.status, 409);
    assert.equal((await busy.json()).stale, undefined);
    assert.equal((await put(id, 'thumb.jpg', 'thumb', {})).status, 401);
    assert.equal((await put(id, 'thumb.jpg', 'thumb')).status, 429);
  } finally { request.destroy(); }
  await waitFor(async () => !await hasTemporary());
  assert.equal((await put(id, 'strip.jpg', 'complete photo')).status, 200);
  assert.equal((await create('pending-second-session')).status, 200);
});

const eventSettings = {
  current: slug, action: 'edit', name: 'Midnight & Co.', date: '2028-02-29',
  theme: 'light', accent: '#1b7a52', art: 'paper', paperColor: '#fbf9f4', frame: 'double',
};
const saveEvent = (changes = {}, headers = adminAuth) => fetch(`${origin}/admin/event`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify({ ...eventSettings, ...changes }),
});
const activate = (current, target) => fetch(`${origin}/admin/event`, {
  method: 'POST', headers: { ...adminAuth, 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'switch', current, target }),
});
const config = async () => (await fetch(`${origin}/event/config.json`)).json();

test('event setup requires the admin token or session, and accepts only validated settings', async () => {
  await restart('setup-disabled', { ADMIN_TOKEN: '' });
  assert.equal((await saveEvent()).status, 404);
  await restart('setup-auth');
  const original = await config();
  const booth = { Cookie: cookieValue(await login('booth', 'fixture-booth-token')) };
  const admin = { Cookie: cookieValue(await login('admin', 'fixture-admin-token')) };
  for (const headers of [{}, boothAuth, booth, { ...admin, ...boothAuth }]) {
    assert.equal((await saveEvent({}, headers)).status, 401);
  }
  assert.equal((await saveEvent({}, { ...admin, 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await saveEvent({}, { ...admin, 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await saveEvent({ name: 'X'.repeat(5000) })).status, 413);
  for (const change of [
    { name: '  ' }, { name: ['party'] }, { name: 'X'.repeat(100) }, { name: 'line\nbreak' },
    { date: '2027-02-29' }, { date: '1/1/2026' }, { theme: 'violet' }, { accent: '#fff;}' },
    { paperColor: 'red' }, { frame: 'other' }, { art: '../config.json' }, { art: { bg: 'x' } },
    { slug: '../other' }, { layout: {} }, { action: 'delete' },
  ]) assert.equal((await saveEvent(change)).status, 400, JSON.stringify(change));
  assert.deepEqual(await config(), original);
  assert.equal((await saveEvent({ name: 'Tea & "<cake>"' }, admin)).status, 200);
  const page = await (await fetch(`${origin}/admin`, { headers: admin })).text();
  assert.match(page, /Tea &amp; &quot;&lt;cake&gt;&quot;/);
  assert.doesNotMatch(page, /<cake>|fixture-admin-token/);
  assert.match(page, /Event setup/);
});

test('editing persists across restarts, preserves layout and restores only the configured artwork', async () => {
  await restart('setup-edit');
  const original = await config();
  assert.equal(original.filenamePrefix, 'example');
  assert.equal((await saveEvent()).status, 200);
  const edited = await config();
  assert.equal(edited.slug, slug);
  assert.equal(edited.name, eventSettings.name);
  assert.equal(edited.filenamePrefix, 'midnight-co');
  assert.deepEqual(edited.page.headline, [edited.name]);
  assert.equal(edited.strip.title, edited.name);
  assert.equal(edited.date, eventSettings.date);
  assert.equal(edited.theme, 'light');
  assert.equal(edited.accent, eventSettings.accent);
  assert.equal(edited.art.paperColor, eventSettings.paperColor);
  assert.ok(!edited.art.bg && !edited.art.fg);
  assert.deepEqual(edited.styles.map(s => s.layout), original.styles.map(s => s.layout));
  assert.equal((await fetch(`${origin}/event/strip-bg.png`)).status, 404);
  await stop(); await start();
  assert.deepEqual(await config(), edited);
  assert.equal((await saveEvent({ art: 'folder' })).status, 200);
  assert.deepEqual((await config()).art, original.art);
  assert.equal((await fetch(`${origin}/event/strip-bg.png`)).status, 200);
  assert.equal((await fetch(`${origin}/event/.events`)).status, 404);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(project, 'events/example/config.json'))), original);
});

test('event setup retains the saved frame when switching strip artwork', async () => {
  await restart('setup-frame');
  for (const action of ['edit', 'create']) {
    const saved = await saveEvent({ action, frame: 'double' });
    assert.equal(saved.status, 200);
    const { slug: current } = await saved.json();
    assert.equal((await saveEvent({ current, art: 'folder', frame: 'double' })).status, 200);
    const page = await fetch(`${origin}/admin`, { headers: adminAuth });
    assert.equal(page.status, 200);
    const frame = (await page.text()).match(/\bname="frame" value="([^"]*)"/)?.[1];
    assert.equal(frame, 'double', action);
    assert.equal((await saveEvent({ current, frame })).status, 200);
    assert.equal((await config()).strip.frame, 'double');
  }
});

test('the event name switch is saved, reloaded and optional for older events', async () => {
  await restart('setup-show-name');
  assert.equal((await saveEvent()).status, 200);
  assert.equal((await config()).strip.showName, undefined);
  const page = async () => (await fetch(`${origin}/admin`, { headers: adminAuth })).text();
  assert.match(await page(), /name="showName"[^>]* checked/);

  // Restarting on a file saved before the switch existed needs no migration.
  await stop(); await start();
  assert.equal((await config()).strip.showName, undefined);

  assert.equal((await saveEvent({ showName: 'no' })).status, 400);
  assert.equal((await saveEvent({ showName: false })).status, 200);
  await stop(); await start();
  const { strip, name } = await config();
  assert.equal(strip.showName, false);
  assert.equal(strip.title, name);
  assert.equal(name, eventSettings.name);
  assert.doesNotMatch(await page(), /name="showName"[^>]* checked/);
});

test('the setup page has the same look whatever the event saved', async () => {
  await restart('setup-look');
  for (const theme of ['dark', 'light']) {
    assert.equal((await saveEvent({ theme, accent: '#0284c7' })).status, 200);
    const page = await (await fetch(`${origin}/admin`, { headers: adminAuth })).text();
    assert.match(page, /<html lang="en" data-theme="light">/);
    assert.doesNotMatch(page, /--accent:/);
    assert.equal((await config()).theme, theme);
  }
});

test('renaming a base event resets its page text for any folder slug', () => {
  const base = {
    name: 'Example Event',
    filenamePrefix: 'custom-download',
    page: { tag: 'PLACEHOLDER EVENT', host: 'hosted by you', headline: ['Example Event'], background: '#223344' },
  };
  for (const folder of ['copied-example', 'example']) {
    const renamed = eventConfig(base, folder, { ...eventSettings, slug: folder, art: 'folder' });
    assert.deepEqual(renamed.page, { headline: ['Midnight & Co.'], background: '#223344' }, folder);
    assert.equal(renamed.filenamePrefix, 'midnight-co', folder);
    const sameName = eventConfig(base, folder, { ...eventSettings, slug: folder, name: base.name });
    assert.equal(sameName.filenamePrefix, 'custom-download');
    assert.equal(sameName.page.tag, 'PLACEHOLDER EVENT');
    assert.equal(sameName.page.host, 'hosted by you');
  }
});

test('truncated event prefixes end without a separator', () => {
  const base = { name: 'Example Event', filenamePrefix: 'example' };
  for (const eventSlug of [slug, 'party-1234567890abcdef12345678']) {
    const renamed = eventConfig(base, slug, {
      ...eventSettings, slug: eventSlug, name: 'Annual Winter Celebration Party 2026',
    });
    assert.equal(renamed.filenamePrefix, 'annual-winter-celebration-party');
  }
});

test('browser-created events use their names across download formats', async () => {
  await restart('setup-filenames');
  const saved = await saveEvent({ action: 'create' });
  assert.equal(saved.status, 200);
  const { slug: current } = await saved.json();
  assert.match(current, /^party-[a-f0-9]{24}$/);
  assert.equal((await config()).filenamePrefix, 'midnight-co');
  const { id } = await (await create('named-download-session', { eventSlug: current })).json();
  assert.equal((await put(id, 'strip.jpg', 'photo')).status, 200);
  assert.equal((await put(id, 'replay.gif', 'GIF89a replay')).status, 200);
  const guestPage = await (await fetch(`${origin}/s/${id}`)).text();
  assert.match(guestPage, /\bdata-prefix="midnight-co"/);
  for (const file of ['strip.jpg', 'replay.gif']) {
    const response = await fetch(`${origin}/s/${id}/${file}`);
    assert.equal(response.headers.get('content-disposition'), `attachment; filename="midnight-co-${file}"`);
    await response.arrayBuffer();
  }
  for (const ext of ['tar', 'tar.gz']) {
    const response = await fetch(`${origin}/admin/archive.${ext}`, { headers: adminAuth });
    const filename = response.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1];
    assert.equal(filename?.replace(/\d{4}-\d{2}-\d{2}/, 'DATE'), `midnight-co-photos-DATE.${ext}`);
    await response.arrayBuffer();
  }
  assert.equal((await saveEvent({ current, name: 'Late Night' })).status, 200);
  assert.equal((await config()).filenamePrefix, 'late-night');
  assert.equal((await saveEvent({ current, name: '🎉' })).status, 200);
  const fallback = await config();
  assert.equal(fallback.filenamePrefix, current);
  assert.equal(fallback.slug, current);
});

test('new events isolate galleries, delivery keys and archives, and can be switched back', async () => {
  await restart('setup-create');
  const key = 'unique-client-key-001';
  const { id } = await (await create(key)).json();
  await put(id, 'strip.jpg', 'first event');
  await put(id, 'thumb.jpg', 'old thumbnail');
  assert.equal((await put(id, 'print.jpg', 'first event print')).status, 200);
  const adminPrint = () => fetch(`${origin}/admin/s/${id}/print.jpg`, { headers: adminAuth });
  const wall = async () => (await (await fetch(`${origin}/api/wall`)).json()).items;
  assert.equal((await wall()).length, 1);
  assert.equal((await saveEvent({ action: 'create' })).status, 200);
  const created = await config();
  assert.notEqual(created.slug, slug);
  assert.notEqual(created.slug.length, 8);
  assert.equal(created.name, eventSettings.name);
  const stale = await saveEvent();
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).stale, 'event');
  assert.equal((await create(key)).status, 409);
  assert.equal((await put(id, 'replay.gif', 'late')).status, 401);
  assert.deepEqual(await wall(), []);
  assert.deepEqual((await (await fetch(`${origin}/api/gallery`)).json()).items, []);
  const manifest = async () => (await (await fetch(`${origin}/admin/manifest.json`, { headers: adminAuth })).json()).sessions;
  assert.deepEqual(await manifest(), []);
  assert.equal((await adminPrint()).status, 404);
  const archive = async () => (await fetch(`${origin}/admin/archive.tar`, { headers: adminAuth })).text();
  assert.ok(!(await archive()).includes('first event'));
  const other = await (await create(key, { eventSlug: created.slug })).json();
  assert.notEqual(other.id, id);
  assert.equal((await saveEvent({ current: created.slug, name: 'Revised' })).status, 200);
  await stop(); await start();
  assert.equal((await config()).name, 'Revised');
  assert.equal((await config()).slug, created.slug);
  assert.equal((await activate(created.slug, 'other-event')).status, 400);
  assert.equal((await activate(created.slug, slug)).status, 200);
  assert.ok((await archive()).includes('first event'));
  assert.equal((await config()).slug, slug);
  assert.deepEqual((await manifest()).map(s => s.id), [id]);
  const print = await adminPrint();
  assert.equal(print.status, 200);
  assert.equal(print.headers.get('content-disposition'), 'attachment; filename="example-print.jpg"');
  assert.equal(await print.text(), 'first event print');
  assert.equal((await (await create(key)).json()).id, id);
  assert.equal((await put(id, 'replay.gif', 'late')).status, 200);
});

test('switching back does not republish expired photos from an inactive event', async () => {
  await restart('setup-retention', { RETENTION_DAYS: '1' });
  const { id } = await (await create('expire-between-events')).json();
  await put(id, 'strip.jpg', 'expired');
  const created = await (await saveEvent({ action: 'create' })).json();
  await fs.utimes(path.join(storage, slug, id), 1, 1);
  assert.equal((await activate(created.slug, slug)).status, 200);
  assert.deepEqual((await (await fetch(`${origin}/api/gallery`)).json()).items, []);
  assert.equal((await fetch(`${origin}/s/${id}/strip.jpg`)).status, 404);
});

test('failed settings writes leave the live event and session index intact', async () => {
  await restart('setup-failure');
  const original = await config();
  const { id } = await (await create('event-write-failure')).json();
  await fs.writeFile(path.join(storage, '.events'), 'not a directory');
  assert.equal((await saveEvent()).status, 500);
  assert.equal((await saveEvent({ action: 'create' })).status, 500);
  assert.deepEqual(await config(), original);
  assert.equal((await put(id, 'strip.jpg', 'photo')).status, 200);
});

test('solid paper replaces per-style layers and keeps text readable on matching colours', () => {
  const base = {
    name: 'Original', art: { bg: 'old.png', icon: 'icon.png' },
    styles: [{ art: { fg: 'old-overlay.png', paperColor: '#222222' }, layout: { COUNT: 2, footerTextColor: '#ff0000' } }],
  };
  const paper = eventConfig(base, slug, { ...eventSettings, slug, accent: '#000000', paperColor: '#000000' });
  assert.deepEqual(paper.art, { icon: 'icon.png', paperColor: '#000000' });
  assert.deepEqual(paper.styles, [{ art: {}, layout: { COUNT: 2 } }]);
  assert.equal(paper.layout.headerTextColor, '#ffffff');
  assert.equal(paper.layout.footerTextColor, '#ffffff');
  assert.equal(base.styles[0].art.fg, 'old-overlay.png');
});

test('plain white saves across restarts and keeps the event’s name, date and layout choices', async () => {
  await restart('setup-plain-white');
  const original = await config();
  assert.equal((await saveEvent({ art: 'plain', showName: false })).status, 200);
  await stop();
  await start();
  const plain = await config();
  assert.equal(plain.name, eventSettings.name);
  assert.equal(plain.date, eventSettings.date);
  assert.deepEqual(plain.strip, {
    title: eventSettings.name, frame: 'none', showDate: true, showName: false, text: { placement: 'bottom', plain: true },
  });
  assert.equal(plain.art.paperColor, '#ffffff');
  assert.equal(plain.art.bg, undefined);
  assert.equal(plain.art.fg, undefined);
  assert.deepEqual(plain.styles.map(s => s.layout.COUNT), [2, 3, 4]);
  assert.equal((await saveEvent({ art: 'plain-unknown' })).status, 400);
  assert.deepEqual(await config(), plain);
  assert.equal((await saveEvent({ art: 'folder', name: original.name, date: original.date })).status, 200);
  const folder = await config();
  assert.deepEqual(folder.art, original.art);
  assert.deepEqual(folder.styles, original.styles);
  assert.deepEqual(folder.strip, original.strip);
});

test('plain white preserves print resolution and event icons while using the theme background', () => {
  const base = {
    name: 'Halloween', page: { background: '#181818' },
    strip: { title: 'Halloween', resolution: 'print' },
    art: { icon: 'icon.png', emojiIcon: '🎃', bg: 'halloween.png' },
  };
  for (const event of [
    { slug, name: base.name },
    { slug, name: eventSettings.name },
    { slug: 'party-1234567890abcdef12345678', name: eventSettings.name },
  ]) {
    const plain = eventConfig(base, slug, { ...eventSettings, ...event, art: 'plain' });
    if (event.slug === slug) assert.equal(plain.strip.resolution, 'print');
    assert.equal(plain.art.icon, 'icon.png');
    assert.equal(plain.art.emojiIcon, '🎃');
    assert.equal(plain.art.bg, undefined);
    assert.equal(plain.page.background, undefined);
  }
});

test('solid paper drops inherited artwork packs while folder artwork keeps them', () => {
  const base = {
    name: 'Original', art: { preset: 'birthday', icon: 'icon.png' },
    styles: [{ art: { preset: 'confetti' }, layout: { COUNT: 2 } }],
  };
  const paper = eventConfig(base, slug, { ...eventSettings, slug, art: 'paper' });
  assert.deepEqual(paper.art, { icon: 'icon.png', paperColor: eventSettings.paperColor });
  assert.deepEqual(paper.styles[0].art, {});
  const folder = eventConfig(base, slug, { ...eventSettings, slug, art: 'folder' });
  assert.equal(folder.art.preset, 'birthday');
  assert.equal(folder.styles[0].art.preset, 'confetti');
});

test('new events inherit folder artwork date and page background, Solid colour turns the date on', () => {
  const base = {
    name: 'Halloween', page: { tag: 'HALLOWEEN', background: '#181818' },
    strip: { title: 'Halloween', showDate: false, caption: 'boo' },
  };
  const created = { ...eventSettings, slug: 'party-1234567890abcdef12345678', name: 'Midnight & Co.' };
  const folder = eventConfig(base, slug, { ...created, art: 'folder' });
  assert.deepEqual(folder.page, { headline: ['Midnight & Co.'], background: '#181818' });
  assert.deepEqual(folder.strip, { title: 'Midnight & Co.', showDate: false });
  const paper = eventConfig(base, slug, { ...created, art: 'paper' });
  assert.equal(paper.strip.showDate, true);
  assert.equal(paper.page.background, undefined);
  const basePaper = eventConfig(base, slug, { ...eventSettings, slug, name: base.name, art: 'paper' });
  assert.equal(basePaper.strip.showDate, true);
  assert.equal(basePaper.page.background, undefined);
  assert.equal(eventConfig(base, slug, { ...eventSettings, slug, name: base.name, art: 'folder' }).page.background, '#181818');
  assert.equal(eventConfig({ name: 'Plain' }, slug, { ...created, art: 'folder' }).strip.showDate, true);
});

test('the server root stays the party booth beside the static landing page and on-device booth', async () => {
  const page = async (route) => (await fetch(origin + route)).text();
  assert.match(await page('/'), /id="galleryTab"/);
  assert.match(await page('/index.html'), /href="booth\.html\?try"/);
  assert.match(await page('/booth.html'), /js\/public-mode\.js/);
});
