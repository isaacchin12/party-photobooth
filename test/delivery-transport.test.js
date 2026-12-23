import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source = await fs.readFile(new URL('../public/js/delivery.js', import.meta.url), 'utf8');
function harness() {
  const timers = new Map();
  let id = 0, xhr;
  class XHR {
    constructor() { xhr = this; this.upload = {}; this.headers = {}; }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(name, value) { this.headers[name] = value; }
    send() {}
    abort() { this.aborted = true; this.onabort(); }
    getResponseHeader() { return '120'; }
  }
  const context = vm.createContext({
    XMLHttpRequest: XHR, AbortController, Date,
    setTimeout(fn, ms) { const key = ++id; timers.set(key, { fn, ms }); return key; },
    clearTimeout(key) { timers.delete(key); },
  });
  vm.runInContext(source, context);
  return { context, timers, transport: context.BoothDelivery.transport, xhr: () => xhr };
}

test('upload inactivity aborts a stalled request and progress resets its deadline', async () => {
  const h = harness();
  const request = h.transport.upload({ remoteId: 'abc12345', eventSlug: 'example', writeToken: 'scoped-write-token' }, 'strip.jpg', new Blob(['photo']), () => {});
  const xhr = h.xhr();
  assert.equal(xhr.timeout, 300000);
  assert.equal(xhr.headers['X-Event-Slug'], 'example');
  assert.equal(xhr.headers.Authorization, 'Bearer scoped-write-token');
  const firstTimer = [...h.timers.keys()][0];
  xhr.upload.onprogress({ lengthComputable: true, loaded: 2, total: 5 });
  assert.equal(h.timers.has(firstTimer), false);
  const idle = [...h.timers.values()][0];
  assert.equal(idle.ms, 30000);
  idle.fn();
  await assert.rejects(request, /Connection interrupted/);
  assert.equal(xhr.aborted, true);
  assert.equal(h.timers.size, 0);
});

test('successful uploads clear timers; 429 carries the server retry interval', async () => {
  const h = harness();
  const job = { remoteId: 'abc12345', eventSlug: 'example' };
  const good = h.transport.upload(job, 'strip.jpg', new Blob(['photo']), () => {});
  h.xhr().status = 200; h.xhr().onload();
  await good;
  assert.equal(h.timers.size, 0);
  const limited = h.transport.upload(job, 'strip.jpg', new Blob(['photo']), () => {});
  h.xhr().status = 429; h.xhr().onload();
  await assert.rejects(limited, (err) => !err.permanent && err.retryAfter === 120000);
});

test('metadata requests abort after ten seconds', async () => {
  const h = harness();
  h.context.fetch = (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const pending = h.transport.create({ key: 'stable-client-key', eventSlug: 'example', gifExpected: true });
  const timer = [...h.timers.values()][0];
  assert.equal(timer.ms, 10000);
  timer.fn();
  await assert.rejects(pending, /aborted/);
  assert.equal(h.timers.size, 0);
});

test('a server limit (507) shows the server message; other errors keep the booth wording', async () => {
  const h = harness();
  const job = { key: 'stable-client-key', remoteId: 'abc12345', eventSlug: 'example', gifExpected: false };
  const limit = 'Photo limit reached: this organiser has used all 300 photos.';
  const full = h.transport.upload(job, 'strip.jpg', new Blob(['photo']), () => {});
  Object.assign(h.xhr(), { status: 507, responseText: JSON.stringify({ error: limit }) }).onload();
  await assert.rejects(full, (err) => err.message === limit && !err.permanent);
  const reply = (status, error) => { h.context.fetch = async () => new Response(JSON.stringify({ error }), { status }); };
  reply(507, 'Storage limit reached: this organiser has used its 1024.0 MB.');
  await assert.rejects(h.transport.create(job), { message: 'Storage limit reached: this organiser has used its 1024.0 MB.' });
  reply(401, 'Booth sign-in required.');
  await assert.rejects(h.transport.create(job), /^Error: Booth signed out/);
});
