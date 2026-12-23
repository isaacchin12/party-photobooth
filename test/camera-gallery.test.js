import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source = await fs.readFile(new URL('../public/js/camera.js', import.meta.url), 'utf8');

function stream() {
  const track = { readyState: 'live', stop() { this.readyState = 'ended'; } };
  return { getTracks: () => [track], getVideoTracks: () => [track] };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Exercise the real camera start/suspend lifecycle; rendering and attaching
// video are stubbed because these tests run without a browser or a camera.
function cameraHarness(getUserMedia) {
  const context = vm.createContext({
    window: { isSecureContext: true },
    navigator: { mediaDevices: { getUserMedia } },
    document: { visibilityState: 'visible' },
    video: { srcObject: null, videoWidth: 640 },
    state: { stream: null, isCapturing: false },
    startBtn: {}, statusText: {}, EVENT: {},
    refreshStripResolutionWarning() {},
    console: { warn() {} }, clearTimeout,
    wait: async () => {},
  });
  vm.runInContext(source, context);
  return vm.runInContext(`
    showCameraMessage = () => {};
    hideCameraMessage = () => {};
    acquireWakeLock = () => {};
    attachCameraStream = async (stream) => { state.stream = stream; };
    ({ camera, state, startCamera, suspendCamera, resumeCamera, cameraWatchdogTick });
  `, context);
}

test('a camera request resolving after opening Gallery releases its late stream', async () => {
  const pending = deferred();
  let calls = 0;
  const h = cameraHarness(() => { calls++; return pending.promise; });
  const starting = h.startCamera();
  h.suspendCamera();
  const late = stream();
  pending.resolve(late);
  assert.equal(await starting, false);
  assert.equal(late.getTracks()[0].readyState, 'ended');
  assert.equal(h.state.stream, null);
  assert.equal(h.camera.status, 'idle');
  assert.equal(await h.startCamera('recover'), false);
  h.cameraWatchdogTick();
  assert.equal(calls, 1);
});

test('returning to Booth during a pending camera request starts one fresh stream', async () => {
  const pending = deferred();
  const fresh = stream();
  let calls = 0;
  const h = cameraHarness(() => ++calls === 1 ? pending.promise : Promise.resolve(fresh));
  const starting = h.startCamera();
  h.suspendCamera();
  const resuming = h.resumeCamera();
  const late = stream();
  pending.resolve(late);
  await starting;
  await resuming;
  assert.equal(calls, 2);
  assert.equal(late.getTracks()[0].readyState, 'ended');
  assert.equal(h.state.stream, fresh);
  assert.equal(h.camera.status, 'live');
});

test('a constraint failure after opening Gallery does not request fallback cameras', async () => {
  const pending = deferred();
  let calls = 0;
  const h = cameraHarness(() => { calls++; return pending.promise; });
  const starting = h.startCamera();
  h.suspendCamera();
  pending.reject(Object.assign(new Error('constraints'), { name: 'OverconstrainedError' }));
  assert.equal(await starting, false);
  assert.equal(calls, 1);
  assert.equal(h.camera.status, 'idle');
});

test('switching tabs preserves a denied camera and does not prompt again', async () => {
  let calls = 0;
  const h = cameraHarness(async () => {
    calls++;
    throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
  });
  assert.equal(await h.startCamera(), false);
  h.suspendCamera();
  await h.resumeCamera();
  assert.equal(h.camera.status, 'error');
  assert.equal(calls, 1);
});
