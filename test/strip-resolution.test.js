import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source = await fs.readFile(new URL('../public/js/strip.js', import.meta.url), 'utf8');
const handoffSource = await fs.readFile(new URL('../public/js/handoff.js', import.meta.url), 'utf8');
const layout = { W: 1080, H: 1920, PHOTO_W: 540, PHOTO_H: 405 };
const jpegBytes = [
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1,
  1, 0, 96, 0, 96, 0, 0, 0xff, 0xd9,
];

function setup(resolution, { failEncoding = false } = {}) {
  const renders = [];
  const transforms = [];
  const thumbnailDraws = [];
  const makeCanvas = () => ({
    getContext: () => ({ drawImage: (_image, ...bounds) => thumbnailDraws.push(bounds) }),
    toBlob(callback, type) {
      renders.push([this.width, this.height, type]);
      callback(failEncoding ? null : new Blob([Uint8Array.from(jpegBytes)], { type }));
    },
  });
  const stripCanvas = makeCanvas();
  const thumbCanvas = makeCanvas();
  const warning = { textContent: '' };
  const context = vm.createContext({
    Blob,
    document: { createElement: () => thumbCanvas, getElementById: () => warning },
    EVENT: { strip: { resolution } },
    sessionStyle: () => ({ layout }),
    isCameraLive: () => true,
    video: { videoWidth: 640, videoHeight: 480 },
    stripCanvas,
    stripCtx: {
      fillRect() {}, beginPath() {}, rect() {}, clip() {},
      scale: (...args) => transforms.push(['scale', ...args]),
      translate: (...args) => transforms.push(['translate', ...args]),
    },
  });
  vm.runInContext(source, context);
  vm.runInContext('drawStrip = async () => {}', context);
  return { context, renders, transforms, thumbnailDraws, stripCanvas, thumbCanvas, warning };
}

test('strip resolution controls JPEG dimensions while thumbnails keep the artwork ratio', async () => {
  for (const [mode, width, height] of [
    [undefined, 1080, 1920],
    ['invalid', 1080, 1920],
    ['standard', 1080, 1920],
    ['high', 1440, 2560],
    ['print', 600, 1800],
  ]) {
    const { context, renders, transforms, thumbnailDraws, stripCanvas, thumbCanvas } = setup(mode);
    const { jpg } = await context.composeStrip();
    assert.equal(jpg.type, 'image/jpeg');
    assert.deepEqual(renders, [[width, height, 'image/jpeg'], [240, 427, 'image/jpeg']]);
    assert.deepEqual([stripCanvas.width, stripCanvas.height, thumbCanvas.width, thumbCanvas.height], [1, 1, 1, 1]);
    if (mode === 'print') {
      assert.deepEqual(transforms, [['translate', 0, (1800 - 1920 * (600 / 1080)) / 2], ['scale', 600 / 1080, 600 / 1080]]);
      const [left, top, artWidth, artHeight] = thumbnailDraws[0];
      assert.deepEqual([left, Math.round(top), artWidth, Math.round(artHeight)], [0, 367, 600, 1067]);
      assert.deepEqual(Array.from(new Uint8Array(await jpg.arrayBuffer())), [
        ...jpegBytes.slice(0, 13), 1, 1, 44, 1, 44, ...jpegBytes.slice(18),
      ]);
    }
  }
});

test('tall print artwork excludes the side margins from the thumbnail', async () => {
  const { context, thumbnailDraws, renders } = setup('print');
  context.sessionStyle = () => ({ layout: { W: 600, H: 2400 } });
  await context.composeStrip();
  assert.deepEqual(renders, [[600, 1800, 'image/jpeg'], [240, 960, 'image/jpeg']]);
  assert.deepEqual(thumbnailDraws, [[75, 0, 450, 1800, 0, 0, 240, 960]]);
});

test('party finalization shows the phone copy and queues the paper JPEG separately', async () => {
  const { context, renders } = setup('print');
  const element = () => ({ classList: { add() {} }, addEventListener() {}, focus() {} });
  const deliveries = [];
  const previews = [];
  Object.assign(context, {
    state: {}, printer: {}, refreshStartBtn() {}, refreshAppTabs() {},
    showResultStrip: (blob) => previews.push(blob),
    enqueue: async (delivery) => { deliveries.push(delivery); return {}; },
  });
  context.document.getElementById = element;
  context.document.querySelector = element;
  for (const id of ['doneBtn', 'resultTitle', 'resultNote', 'handoffStatus', 'handoffUrlText',
    'resultFallback', 'handoffSection']) {
    context[id] = element();
  }
  vm.runInContext(handoffSource, context);
  vm.runInContext('deliveryOutbox = { add: enqueue }; updateDeliveryResult = () => {};', context);
  await context.finalizeSession(Promise.resolve(null), 'print-session', false);

  const [delivery] = deliveries;
  assert.deepEqual(renders, [[600, 1800, 'image/jpeg'], [1080, 1920, 'image/jpeg'], [240, 427, 'image/jpeg']]);
  assert.equal(previews[0], delivery.strip);
  assert.deepEqual(new Uint8Array(await delivery.strip.arrayBuffer()), Uint8Array.from(jpegBytes));
  assert.deepEqual(new Uint8Array(await delivery.print.slice(13, 18).arrayBuffer()), Uint8Array.of(1, 1, 44, 1, 44));
});

test('the shared camera hook works on the booth without a host warning field', () => {
  const { context } = setup('high');
  context.document.getElementById = () => null;
  context.refreshStripResolutionWarning();
});

test('print inserts a density header if the browser JPEG has no JFIF header', async () => {
  const { context } = setup('print');
  const jpeg = new Blob([Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)], { type: 'image/jpeg' });
  const result = await context.withPrintDensity(jpeg);
  assert.deepEqual(Array.from(new Uint8Array(await result.arrayBuffer())), [
    ...jpegBytes.slice(0, 13), 1, 1, 44, 1, 44, ...jpegBytes.slice(18),
  ]);
});

test('high limits the added pixels for large event art and failed encoding releases the canvas', async () => {
  const { context, stripCanvas } = setup('high', { failEncoding: true });
  const size = context.stripExportSize({ W: 1400, H: 2400 }, 'high');
  assert.ok(size.width > 1400);
  assert.ok(size.width * size.height <= 4_000_000);
  await assert.rejects(context.composeStrip(), /encode the strip/);
  assert.deepEqual([stripCanvas.width, stripCanvas.height], [1, 1]);
});

test('camera warning uses the photo window dimensions for the selected export size', () => {
  const { context, warning } = setup('standard');
  context.refreshStripResolutionWarning();
  assert.equal(warning.textContent, '');
  context.EVENT.strip.resolution = 'high';
  context.refreshStripResolutionWarning();
  assert.match(warning.textContent, /Camera resolution is low/);
  context.EVENT.strip.resolution = 'print';
  context.refreshStripResolutionWarning();
  assert.equal(warning.textContent, '');
  context.video.videoWidth = 299;
  context.refreshStripResolutionWarning();
  assert.match(warning.textContent, /Camera resolution is low/);
  context.isCameraLive = () => false;
  context.refreshStripResolutionWarning();
  assert.equal(warning.textContent, '');
});
