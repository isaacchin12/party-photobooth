import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source = await fs.readFile(new URL('../public/js/replay.js', import.meta.url), 'utf8');
const frames = () => [{ data: { width: 2, height: 2 }, delay: 80 }];
function harness() {
  const encoders = [], timers = new Map();
  let sequence = 0;
  class GIF {
    constructor() { this.events = {}; this.freeWorkers = [{ terminate: () => { this.terminated = true; } }]; this.activeWorkers = []; encoders.push(this); }
    addFrame() {}
    on(name, callback) { this.events[name] = callback; }
    render() {}
    abort() { this.events.abort(); }
  }
  const state = { sessionToken: 'first', gifWorkerUrl: 'blob:worker', capturedFrames: ['next-guest-frame'] };
  const context = vm.createContext({
    GIF, state, console, refreshStartBtn() {}, progressFill: { style: {} }, encodingText: {},
    setTimeout(fn, delay) { const key = ++sequence; timers.set(key, { fn, delay }); return key; },
    clearTimeout(key) { timers.delete(key); },
  });
  vm.runInContext(source, context);
  return { context, encoders, timers, state };
}

test('late encoder callbacks do not write into the next guest’s replay or frame buffer', async () => {
  const h = harness();
  const firstFrames = frames();
  const promise = h.context.encodeGif(firstFrames, 'first');
  h.state.sessionToken = 'second';
  h.encoders[0].events.progress(.8);
  assert.equal(h.context.encodingText.textContent, undefined);
  const gif = new Blob(['GIF89a']);
  h.encoders[0].events.finished(gif);
  assert.equal(await promise, gif);
  assert.deepEqual(h.state.capturedFrames, ['next-guest-frame']);
  assert.equal(firstFrames.length, 0);
  assert.equal(h.encoders[0].terminated, true);
});

test('one encoder plus one queued replay bounds memory; timeout frees the next job', async () => {
  const h = harness();
  const first = h.context.encodeGif(frames(), 'first');
  const second = h.context.encodeGif(frames(), 'second');
  assert.equal(h.encoders.length, 1);
  assert.equal(h.context.replayCapacityAvailable(), false);
  const timeout = [...h.timers.values()][0];
  assert.equal(timeout.delay, 60000);
  timeout.fn();
  assert.equal(await first, null);
  assert.equal(h.encoders.length, 2);
  assert.equal(h.context.replayCapacityAvailable(), true);
  h.encoders[1].events.finished(new Blob(['GIF89a second']));
  assert.ok(await second);
});

test('missing worker produces a strip-only result without starting an encoder', async () => {
  const h = harness();
  h.state.gifWorkerUrl = null;
  assert.equal(await h.context.encodeGif(frames(), 'first'), null);
  assert.equal(h.encoders.length, 0);
});
