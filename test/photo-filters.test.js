import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const scripts = await Promise.all(['photo-filters', 'replay', 'capture'].map(
  (name) => fs.readFile(new URL(`../public/js/${name}.js`, import.meta.url), 'utf8'),
));
const cameraPixel = [200, 100, 40, 255];

function captureCanvas() {
  let pixel;
  let reads = 0;
  const ctx = {
    save() {}, translate() {}, scale() {}, restore() {},
    drawImage() { pixel = new Uint8ClampedArray(cameraPixel); },
    getImageData() { reads++; return { data: pixel.slice() }; },
    putImageData({ data }) { pixel = data; },
  };
  return { ctx, toDataURL: () => Array.from(pixel).join(','), reads: () => reads };
}

for (const [filter, expected] of [
  ['none', cameraPixel],
  ['black-and-white', [117, 117, 117, 255]],
  ['warm-film', [182, 123, 77, 255]],
  ['high-contrast', [229, 89, 5, 255]],
]) {
  test(`${filter} writes matching colour to the strip photo and GIF frame`, () => {
    const state = { sessionPhotoFilter: filter, photos: [], capturedFrames: [] };
    const canvas = captureCanvas();
    const gifCanvas = captureCanvas();
    const classList = { add() {}, remove() {}, contains: () => false };
    let recordFrame;
    const context = vm.createContext({
      state, canvas, ctx: canvas.ctx, gifCanvas, gifCtx: gifCanvas.ctx,
      video: { videoWidth: 800, videoHeight: 600 },
      slots: [{ classList, appendChild() {} }], dots: [{ classList, style: {} }],
      document: { createElement: () => ({}) },
      gifQuality: { value: 'med' }, recIndicator: { classList }, flash: { classList },
      sessionStyle: () => ({ layout: { PHOTO_W: 800, PHOTO_H: 600 } }),
      isCameraLive: () => true,
      setInterval(fn) { recordFrame = fn; return 1; },
    });
    for (const script of scripts) vm.runInContext(script, context);

    context.capturePhoto(0);
    context.startFrameRecording();
    recordFrame();

    assert.equal(state.photos[0], expected.join(','));
    assert.deepEqual(Array.from(state.capturedFrames[0].data.data), expected);
    assert.equal(canvas.reads(), filter === 'none' ? 0 : 1);
    assert.equal(gifCanvas.reads(), 1);
  });
}
