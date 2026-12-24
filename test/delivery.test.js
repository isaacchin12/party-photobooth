import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const context = vm.createContext({ structuredClone, setTimeout, clearTimeout, Date, console });
const deliverySource = await fs.readFile(new URL('../public/js/delivery.js', import.meta.url), 'utf8');
vm.runInContext(deliverySource, context);
const { Outbox, httpError } = context.BoothDelivery;
const until = async (check) => {
  for (let n = 0; n < 200; n++) { if (check()) return; await new Promise((r) => setTimeout(r, 5)); }
  assert.fail('Delivery did not reach the expected state');
};
const blob = (text) => new Blob([text]);
const input = (key, gifExpected = false) => ({ key, eventSlug: 'example', strip: blob(key), thumb: blob('thumb'), gifExpected });

function fixture(t, options = {}) {
  const saved = new Map();
  const calls = [];
  let online = options.online ?? false;
  let time = 1000;
  const store = {
    list: async () => [...saved.values()].map((job) => structuredClone(job)),
    put: async (job) => { saved.set(job.key, structuredClone(job)); },
    remove: async (key) => { saved.delete(key); },
    ...options.store,
  };
  const network = {
    create: async (job) => { calls.push(['create', job.key]); return { id: job.key, writeToken: `token-for-${job.key}` }; },
    upload: async (job, name) => { calls.push([name, job.key]); },
    unavailable: async (job) => { calls.push(['unavailable', job.key]); },
    ...options.network,
  };
  const outbox = new Outbox({ eventSlug: 'example', store, network, online: () => online, now: () => time });
  t.after(() => outbox.close());
  return { outbox, saved, calls, store, network, connect: () => { online = true; outbox.wake(); }, tick: (ms) => { time += ms; outbox.wake(); } };
}

test('two offline guests persist independently and both deliver after reconnecting', async (t) => {
  const h = fixture(t);
  await h.outbox.init();
  const a = await h.outbox.add(input('first-guest'));
  const b = await h.outbox.add(input('second-guest'));
  assert.equal(a.durableStrip, true);
  assert.equal(b.durableStrip, true);
  assert.equal(h.saved.size, 2);
  assert.equal(h.calls.length, 0);
  h.connect();
  await until(() => h.outbox.jobs.size === 0);
  assert.equal(h.saved.size, 0);
  assert.equal(h.calls.filter(([name]) => name === 'strip.jpg').length, 2);
});

test('reload recovers finished GIFs and marks interrupted encodes unavailable', async (t) => {
  const h = fixture(t);
  const interrupted = await h.outbox.add(input('interrupted', true));
  const finished = await h.outbox.add(input('finished', true));
  await h.outbox.setGif(finished, blob('GIF89a'));
  h.outbox.close();
  const recovered = new Outbox({ store: h.store, network: h.network, eventSlug: 'example', online: () => true });
  t.after(() => recovered.close());
  await recovered.init();
  assert.equal(recovered.storageError, '');
  await until(() => recovered.jobs.size === 0);
  assert.ok(h.calls.some(([name, key]) => name === 'unavailable' && key === interrupted.key));
  assert.ok(h.calls.some(([name, key]) => name === 'replay.gif' && key === finished.key));
  assert.ok(!h.calls.some(([name, key]) => name === 'replay.gif' && key === interrupted.key));
});

test('the outbox recovers the host print alongside the guest strip after reload', async (t) => {
  const h = fixture(t);
  const job = await h.outbox.add({ ...input('print-session', true), print: blob('paper layout') });
  await h.outbox.setGif(job, blob('GIF89a'));
  h.outbox.close();

  const uploads = new Map();
  let rejectPrint = true;
  h.network.upload = async (_job, filename, file) => {
    if (filename === 'print.jpg' && rejectPrint) throw httpError(413);
    uploads.set(filename, await file.text());
  };
  const recovered = new Outbox({ store: h.store, network: h.network, eventSlug: 'example', online: () => true });
  t.after(() => recovered.close());
  await recovered.init();
  await until(() => h.saved.get(job.key)?.errors.extras?.permanent);
  assert.equal(uploads.get('replay.gif'), 'GIF89a');
  assert.equal(await h.saved.get(job.key).blobs.print.text(), 'paper layout');
  rejectPrint = false;
  await recovered.retry();
  await until(() => recovered.jobs.size === 0);
  assert.equal(uploads.get('strip.jpg'), 'print-session');
  assert.equal(uploads.get('print.jpg'), 'paper layout');
  assert.equal(uploads.get('thumb.jpg'), 'thumb');
});

test('the kiosk reports memory-only prints and offers only guest downloads', async () => {
  const list = { children: [], append(row) { this.children.push(row); } };
  const status = {};
  const elements = {
    deliveryQueueDialog: { open: true },
    deliveryQueueList: list,
    deliveryQueueStatus: status,
  };
  const kiosk = vm.createContext({
    EVENT: { slug: 'example' },
    handoffSection: { addEventListener() {} },
    document: {
      getElementById: (id) => elements[id] ??= {},
      createElement(tag) {
        if (tag === 'button') return { dataset: {}, addEventListener() {} };
        const actions = { children: [], append(button) { this.children.push(button); }, querySelector() { return null; } };
        const content = { h3: {}, p: {}, div: actions };
        return { dataset: {}, querySelector: (selector) => content[selector] };
      },
    },
    jobs: new Map([
      ['in-memory', { key: 'in-memory', eventSlug: 'example', sent: { strip: true }, errors: {}, storageError: 'Quota exceeded',
        blobs: { strip: blob('strip'), gif: blob('gif'), print: blob('paper') } }],
      ['saved', { key: 'saved', eventSlug: 'example', sent: {}, errors: {}, durableStrip: true,
        blobs: { strip: blob('strip'), print: blob('paper') } }],
      ['other', { key: 'other', eventSlug: 'other-event', sent: {}, errors: {}, blobs: { strip: blob('private') } }],
    ]),
  });
  vm.runInContext(deliverySource, kiosk);
  vm.runInContext(await fs.readFile(new URL('../public/js/handoff.js', import.meta.url), 'utf8'), kiosk);
  vm.runInContext('deliveryOutbox = { jobs }; renderDeliveryQueue();', kiosk);
  const labels = list.children.map((row) => row.querySelector('div').children.map((button) => button.textContent));
  assert.deepEqual(labels, [['Save strip', 'Save GIF'], ['Save strip']]);
  assert.match(status.textContent, /only in this tab.*retry delivery/i);
  assert.match(status.textContent, /admin page in this browser/i);
});

test('a slow GIF does not block another guest’s strip lane', async (t) => {
  let release;
  const stalled = new Promise((resolve) => { release = resolve; });
  const h = fixture(t, { online: true });
  const upload = h.network.upload;
  h.network.upload = async (job, filename) => { await upload(job, filename); if (filename === 'replay.gif') await stalled; };
  const a = await h.outbox.add(input('first-guest', true));
  await h.outbox.setGif(a, blob('GIF89a'));
  await until(() => h.calls.some(([name]) => name === 'replay.gif'));
  const b = await h.outbox.add(input('second-guest'));
  await until(() => b.sent.strip);
  assert.equal(a.sent.gif, false);
  release();
  await until(() => h.outbox.jobs.size === 0);
});

test('a lost create response retries with the original client key', async (t) => {
  const h = fixture(t, { online: true });
  let attempts = 0;
  const keys = [];
  h.network.create = async (job) => {
    keys.push(job.key);
    if (++attempts === 1) throw new Error('Response lost');
    return { id: 'remote01', writeToken: 'fixture-write-token' };
  };
  const job = await h.outbox.add(input('stable-client-key'));
  await until(() => job.errors.strip);
  assert.equal(h.saved.get(job.key).key, job.key);
  await h.outbox.retry();
  await until(() => h.outbox.jobs.size === 0);
  assert.deepEqual(keys, ['stable-client-key', 'stable-client-key']);
  assert.equal(job.remoteId, 'remote01');
  assert.equal(job.writeToken, 'fixture-write-token');
});

test('a pre-upgrade outbox recovers credentials for a strip already delivered', async (t) => {
  const h = fixture(t, {
    network: {
      async create(job) {
        assert.equal(job.remoteId, 'remote01');
        return { id: job.remoteId, writeToken: 'fixture-write-token' };
      },
      async upload(job, filename) {
        assert.equal(filename, 'thumb.jpg');
        assert.equal(job.writeToken, 'fixture-write-token');
      },
    },
  });
  const job = await h.outbox.add(input('older-outbox'));
  job.remoteId = 'remote01';
  job.sent.strip = true;
  await h.store.put(job);
  h.outbox.close();
  const recovered = new Outbox({ store: h.store, network: h.network, eventSlug: 'example', online: () => true });
  t.after(() => recovered.close());
  await recovered.init();
  await until(() => recovered.jobs.size === 0);
});

test('a 401 leaves a capture queued until the booth signs in again', async (t) => {
  const h = fixture(t, { online: true });
  const create = h.network.create;
  let signedIn = false;
  h.network.create = async (job) => {
    if (!signedIn) throw httpError(401);
    return create(job);
  };
  const job = await h.outbox.add(input('signed-out-capture'));
  await until(() => h.saved.get(job.key)?.errors.strip);
  assert.equal(job.errors.strip.status, 401);
  assert.equal(job.errors.strip.permanent, false);
  assert.equal(await h.saved.get(job.key).blobs.strip.text(), 'signed-out-capture');
  h.outbox.close();

  const saved = await h.store.list();
  saved[0].errors.strip.permanent = true;
  await h.store.put(saved[0]);
  signedIn = true;
  const recovered = new Outbox({ store: h.store, network: h.network, eventSlug: 'example', online: () => true });
  t.after(() => recovered.close());
  await recovered.init();
  await until(() => recovered.jobs.size === 0);
  assert.ok(h.calls.some(([filename, key]) => filename === 'strip.jpg' && key === job.key));
});

test('an upload rejected with 401 retries the same session with refreshed credentials', async (t) => {
  const h = fixture(t, { online: true });
  let credentials = 0;
  h.network.create = async () => ({ id: 'remote01', writeToken: `token-${++credentials}` });
  const upload = h.network.upload;
  h.network.upload = async (job, filename) => {
    if (job.writeToken === 'token-1') throw httpError(401);
    return upload(job, filename);
  };
  const job = await h.outbox.add(input('stale-upload-token'));
  await until(() => h.saved.get(job.key)?.errors.strip);
  assert.equal(job.errors.strip.status, 401);
  assert.equal(job.remoteId, 'remote01');
  assert.equal(job.writeToken, undefined);
  h.tick(1000);
  await until(() => h.outbox.jobs.size === 0);
  assert.equal(credentials, 2);
  assert.equal(job.remoteId, 'remote01');
  assert.equal(job.sent.strip, true);
});

test('signing in again resumes event mismatches but not other permanent failures', async (t) => {
  const h = fixture(t);
  const create = h.network.create;
  let signedIn = false;
  h.network.create = async (job) => {
    if (job.key === 'oversized') throw httpError(413);
    if (!signedIn) throw httpError(409);
    return create(job);
  };
  await h.outbox.add(input('switched'));
  await h.outbox.add(input('oversized'));
  h.connect();
  await until(() => h.saved.get('oversized')?.errors.strip);
  assert.equal(h.saved.get('switched').errors.strip.permanent, true);
  signedIn = true;
  await h.outbox.unblock();
  await until(() => !h.saved.has('switched'));
  assert.equal(h.saved.get('oversized').errors.strip.status, 413);
});

test('storage failure never labels an undelivered strip as durable', async (t) => {
  const h = fixture(t, { store: { put: async () => { throw new Error('Quota exceeded'); } } });
  const job = await h.outbox.add(input('quota-failure'));
  assert.equal(job.durableStrip, false);
  assert.equal(h.outbox.hasUnsavedFiles(), true);
  assert.equal(await job.blobs.strip.text(), 'quota-failure');
  h.connect();
  await until(() => job.sent.strip);
  assert.equal(h.outbox.hasUnsavedFiles(), false);
});

test('permanent strip errors retain files and do not retry automatically', async (t) => {
  const h = fixture(t, { online: true });
  let uploads = 0;
  h.network.upload = async () => { uploads++; throw httpError(413); };
  const job = await h.outbox.add(input('oversized'));
  await until(() => job.errors.strip?.permanent);
  h.tick(1000000);
  await h.outbox.retry(false);
  assert.equal(uploads, 1);
  assert.ok(h.saved.has(job.key));
  assert.equal(job.durableStrip, true);
});

test('429 respects Retry-After and event mismatches never use the active event', async (t) => {
  const h = fixture(t, { online: true });
  let attempts = 0;
  h.network.create = async () => { attempts++; throw httpError(429, '120'); };
  const job = await h.outbox.add(input('rate-limited'));
  await until(() => job.errors.strip);
  assert.equal(job.nextAt.strip, 121000);
  h.tick(60000);
  await h.outbox.retry(false);
  assert.equal(attempts, 1);
  assert.equal(job.nextAt.strip, 121000);
  await h.outbox.retry(false);
  assert.equal(job.nextAt.strip, 121000);
  const other = await h.outbox.add({ ...input('other-event'), eventSlug: 'other-event' });
  assert.equal(other.remoteId, null);
  assert.ok(h.saved.has(other.key));
});

test('permanently rejected replay is marked unavailable but retained for local saving', async (t) => {
  const h = fixture(t, { online: true });
  const upload = h.network.upload;
  h.network.upload = async (job, filename) => { if (filename === 'replay.gif') throw httpError(413); return upload(job, filename); };
  const job = await h.outbox.add(input('big-replay', true));
  await h.outbox.setGif(job, blob('big GIF'));
  await until(() => job.failedGif);
  h.tick(2000);
  await until(() => job.sent.status);
  assert.equal(job.gifState, 'unavailable');
  assert.ok(h.saved.has(job.key));
  assert.equal(await h.saved.get(job.key).blobs.gif.text(), 'big GIF');
});

test('switching events leaves queued files untouched and returning retries a mismatched creation', async (t) => {
  const h = fixture(t);
  const create = h.network.create;
  h.network.create = async () => { throw httpError(409); };
  await h.outbox.add(input('first'));
  h.connect();
  await until(() => h.saved.get('first').errors.strip);
  h.outbox.close();
  const before = structuredClone(h.saved.get('first'));
  h.network.create = create;
  const reopen = async (eventSlug) => {
    const box = new Outbox({ eventSlug, store: h.store, network: h.network, online: () => true });
    t.after(() => box.close());
    await box.init();
    return box;
  };
  const second = await reopen('second');
  assert.equal(second.jobs.size, 0);
  assert.deepEqual(h.saved.get('first'), before);
  assert.deepEqual(h.calls, []);
  await reopen('example');
  await until(() => !h.saved.has('first'));
  assert.deepEqual(h.calls, [['create', 'first'], ['strip.jpg', 'first'], ['thumb.jpg', 'first']]);
});
