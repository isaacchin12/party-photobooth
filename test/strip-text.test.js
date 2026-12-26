import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { eventConfig } from '../public/js/event-config.js';

const scripts = await Promise.all(['photo-filters', 'strip', 'replay'].map((name) =>
  fs.readFile(new URL(`../public/js/${name}.js`, import.meta.url), 'utf8'),
));

const publicContext = vm.createContext({ document: { getElementById: () => null } });
for (const name of ['art-packs', 'photo-filters', 'strip', 'public-mode']) {
  vm.runInContext(await fs.readFile(new URL(`../public/js/${name}.js`, import.meta.url), 'utf8'), publicContext);
}
const { PublicBooth } = publicContext;

const layout = {
  W: 1000, H: 1800, HEADER_H: 250, FOOTER_H: 250,
  PHOTO_W: 440, PHOTO_H: 633, PHOTO_GAP: 34, ROWS: 2,
};
const rects = [
  { x: 43, y: 250, w: 440, h: 633 }, { x: 517, y: 250, w: 440, h: 633 },
  { x: 43, y: 917, w: 440, h: 633 }, { x: 517, y: 917, w: 440, h: 633 },
];

function harness(text, fgDataUrl = 'foreground', preset, pixels = []) {
  const draws = [];
  const samples = [];
  const canvas = { toBlob: (callback) => callback(new Blob()) };
  const ctx = {
    save() {}, restore() {}, translate() {}, scale() {}, beginPath() {}, rect() {}, clip() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    measureText: (value) => ({ width: value.length * 18, actualBoundingBoxAscent: 28, actualBoundingBoxDescent: 8 }),
    fillRect(...rect) { draws.push({ rect, fill: this.fillStyle }); },
    fillText(value, x, y, maxWidth) { draws.push({ value, x, y, maxWidth, alignment: this.textAlign, fill: this.fillStyle }); },
    drawImage(image, ...args) { draws.push({ image, args }); },
    getTransform: () => ({ a: 1, d: 1, e: 0, f: 0 }),
    getImageData(x, y, width, height) {
      samples.push({ x, y, width, height });
      return { width, height, data: typeof pixels === 'function' ? pixels(y) : pixels };
    },
  };
  const rootStyle = {};
  let frame;
  const context = vm.createContext({
    document: {
      createElement: () => ({ ...canvas, getContext: () => ctx }),
      documentElement: { style: { setProperty: (name, value) => { rootStyle[name] = value; } } },
    },
    EVENT: { strip: { text } },
    inputTitle: { value: 'Maya’s 30th' },
    inputDate: { value: '2026-12-20' },
    formatStripDate: (value) => value === '2026-12-20' ? '20 · 12 · 2026' : '',
    inputTag: { value: '' },
    inputSubtitle: { value: '' },
    inputFooter: { value: 'Take one home' },
    stripDate: { textContent: '20 · 12 · 2026' },
    accentColor: { value: '#111111' },
    frameStyle: { value: 'none' },
    bgScrimToggle: { checked: false },
    photoRects: () => rects,
    sessionStyle: () => ({ layout, art: { preset } }),
    state: { fgDataUrl, photos: ['one', 'two', 'three', 'four'], capturedFrames: [], sessionPhotoFilter: 'none' },
    stripCanvas: canvas,
    stripCtx: ctx,
    gifCanvas: canvas,
    gifCtx: ctx,
    gifQuality: { value: 'low' },
    recIndicator: { classList: { add() {} } },
    video: { videoWidth: 440, videoHeight: 633 },
    flash: { classList: { contains: () => false } },
    isCameraLive: () => true,
    setInterval(fn) { frame = fn; },
  });
  for (const script of scripts) vm.runInContext(script, context);
  context.loadImage = async (id) => ({ id, width: 440, height: 633 });
  return { context, draws, samples, canvas, rootStyle, captureFrame() { context.startFrameRecording(); frame(); } };
}

test('uploaded art only changes the named header and footer when their backdrop is dark', async () => {
  const dark = [20, 24, 32, 255];
  const light = [252, 244, 235, 255];
  for (const [pixels, autoNameColor, showName, expected] of [
    [dark, true, true, '#ffffff'],
    [light, true, true, '#111111'],
    [Array.from({ length: 25 }, (_, i) => (i < 3 ? light : dark)).flat(), true, true, '#ffffff'],
    [dark, false, true, '#111111'],
    [dark, true, false, '#111111'],
  ]) {
    const { context, draws, samples } = harness(undefined, null, undefined, pixels);
    context.state.bgDataUrl = 'background';
    context.EVENT.strip.showName = showName;
    context.inputSubtitle.value = 'Welcome';
    await context.drawStrip({ layout, art: { autoNameColor, paperUnderlay: true } }, 1);
    assert.equal(draws.find(({ value }) => value === 'Welcome').fill, expected);
    assert.equal(draws.find(({ value }) => value === 'MAYA’S 30TH')?.fill, showName ? expected : undefined);
    assert.equal(samples.length, autoNameColor ? (showName ? 3 : 2) : 0);
    if (samples.length === 3) assert.ok(samples[0].y > 90 && samples[0].width < layout.W / 2);
  }
});

async function nameInk(style, accent, pixels) {
  const { context, draws } = harness(undefined, null, undefined, pixels);
  context.state.bgDataUrl = 'background';
  context.accentColor.value = accent;
  await context.drawStrip(style, 1);
  return draws.find(({ value }) => value === 'MAYA’S 30TH').fill;
}

const darkBackdrop = [20, 24, 32, 255];

test('an event saved earlier with uploaded art gets a readable name, keeping a legible accent', async () => {
  const base = { slug: 'base', name: 'Original', art: {}, layout };
  for (const [accent, paperColor, expected] of [['#111111', '#ffffff', '#ffffff'], ['#e0b341', '#141318', '#e0b341']]) {
    const saved = { slug: 'base', name: 'Original', art: 'own', accent, paperColor, artwork: { bg: 'bg.png' } };
    const config = eventConfig(base, 'base', saved);
    assert.equal(await nameInk({ layout: config.layout, art: config.art }, accent, darkBackdrop), expected);
  }
});

test('a mid-grey backdrop turns an unreadable orange white', async () => {
  const style = { layout, art: { autoNameColor: true, paperUnderlay: true } };
  assert.equal(await nameInk(style, '#ff6b2c', [156, 156, 156, 255]), '#ffffff');
});

test('the live preview shows the adjusted ink and restores the configured ink', async () => {
  const { context, rootStyle } = harness(undefined, null, undefined, darkBackdrop);
  context.state.bgDataUrl = 'background';
  const preview = { querySelector: () => true };
  const style = { layout: { ...layout, headerTextColor: '#222222' }, art: { autoNameColor: true } };
  await context.syncStripInk(preview, style, null);
  assert.equal(rootStyle['--strip-header-text'], '#ffffff');
  const refresh = context.syncStripInk(preview, style, null);
  assert.equal(rootStyle['--strip-header-text'], '#ffffff');
  await refresh;
  await context.syncStripInk(preview, { ...style, art: {} }, null);
  assert.equal(rootStyle['--strip-header-text'], '#222222');
});

test('the on-device booth adjusts the name only when the text tone is automatic', async () => {
  for (const [stripTextTone, expected] of [['auto', '#ffffff'], ['dark', '#141318']]) {
    const host = PublicBooth.normalizeConfig({ accent: '#111111', stripTextTone, artPackId: '' });
    const [style] = PublicBooth.buildEventConfig(host, { bg: 'background' }).styles;
    assert.equal(await nameInk(style, host.accent, darkBackdrop), expected);
  }
});

test('the date and caption each turn light only on their own dark backdrop', async () => {
  const dark = [20, 24, 32, 255];
  const light = [252, 244, 235, 255];
  const footer = { ...layout, captionY: 40, dateY: 200, headerTextColor: '#000000', footerTextColor: '#000000' };
  const captionTop = 1550;
  for (const fg of [null, 'overlay']) {
    for (const [pixels, caption, date] of [
      [dark, '#ffffff', '#ffffff'],
      [light, '#000000', '#000000'],
      [(y) => (y < captionTop + 100 ? dark : light), '#ffffff', '#000000'],
      [(y) => (y < captionTop + 100 ? light : dark), '#000000', '#ffffff'],
    ]) {
      const { context, draws, rootStyle } = harness(undefined, fg, undefined, pixels);
      context.state.bgDataUrl = 'background';
      const style = { layout: footer, art: { autoNameColor: true, paperUnderlay: true } };
      await context.drawStrip(style, 1);
      assert.equal(draws.find(({ value }) => value === 'Take one home').fill, caption);
      assert.equal(draws.find(({ value }) => value === '20 · 12 · 2026').fill, date);

      await context.syncStripInk({ querySelector: () => true }, style, null);
      assert.equal(rootStyle['--strip-caption-ink'], caption === '#ffffff' ? caption : '');
      assert.equal(rootStyle['--strip-date-ink'], date === '#ffffff' ? date : '');
    }
  }
});

test('strip export paints optional event text at the chosen position', async () => {
  const { context, draws } = harness({ hashtag: '#Mayas30th', placement: 'photo', alignment: 'right' }, null);
  await context.composeStrip();
  const name = draws.findIndex((draw) => draw.value === 'Maya’s 30th');
  assert.ok(name > 0);
  assert.equal(draws[name - 1].fill, '#141318');
  assert.equal(draws[name].alignment, 'right');
  assert.ok(draws[name].x > 869 && draws[name].x < 957);
  assert.ok(draws[name].y > 917 && draws[name].y < 1550);
  assert.equal(draws[name + 1].value, '20 · 12 · 2026  #Mayas30th');
  assert.equal(draws.some((draw) => draw.value === '20 · 12 · 2026'), false);
});

test('plain strip fits a 60-character name without compressing its glyphs', () => {
  const { context } = harness({ placement: 'bottom', plain: true }, null);
  const area = { x: 0, y: 1700, w: 1080, h: 220 };
  const draws = [];
  const ctx = {
    save() {}, restore() {},
    measureText(value) { return { width: value.length * Number(this.font.split(' ')[1].slice(0, -2)) * 0.8 }; },
    fillText(value, x, y, maxWidth) { draws.push({ value, width: this.measureText(value).width, maxWidth }); },
  };
  const longName = 'W'.repeat(60);
  for (const name of ['W', longName]) {
    context.inputTitle.value = name;
    context.drawEventStripText(ctx, context.eventStripText(), area, 1080);
  }
  const [short, shortDate, long, longDate] = draws;
  assert.equal(long.value, longName);
  assert.equal(long.maxWidth, undefined);
  assert.ok(long.width <= 929);
  assert.ok(long.width < short.width * longName.length);
  assert.deepEqual(longDate, shortDate);
});

test('a foreground layer suppresses the event text and keeps the legacy footer date', async () => {
  const { context, draws } = harness({ hashtag: '#Mayas30th', placement: 'top' });
  assert.equal(context.eventStripText(), null);
  await context.composeStrip();
  assert.equal(draws.some((draw) => draw.fill === '#141318'), false);
  assert.equal(draws.some((draw) => draw.value === '#Mayas30th'), false);
  assert.ok(draws.some((draw) => draw.value === '20 · 12 · 2026'));
});

test('a preset art pack foreground keeps the event text', async () => {
  const { context, draws } = harness({ hashtag: '#Mayas30th', placement: 'top' }, 'stickers', 'birthday');
  assert.equal(context.eventStripText().details, '20 · 12 · 2026  #Mayas30th');
  await context.composeStrip();
  assert.ok(draws.some((draw) => draw.fill === '#141318'));
  assert.ok(draws.some((draw) => draw.value === '20 · 12 · 2026  #Mayas30th'));
  assert.equal(draws.some((draw) => draw.value === '20 · 12 · 2026'), false);
});

test('each placement stays within its strip region and alignment moves the text', () => {
  const { context } = harness({ hashtag: '#Mayas30th' });
  for (const placement of ['top', 'bottom', 'photo']) {
    const area = context.stripTextArea(layout, placement);
    assert.equal(area.y, { top: 0, bottom: 1550, photo: 917 }[placement]);
    const positions = ['left', 'center', 'right'].map((alignment) => {
      const calls = [];
      const ctx = {
        save() {}, restore() {}, measureText: () => ({ width: 300 }),
        fillRect(x, y, w, h) { calls.push({ x, y, w, h }); },
        fillText() {},
      };
      context.drawEventStripText(ctx, { name: 'Maya', alignment }, area, layout.W);
      const [plate] = calls;
      assert.ok(plate.y >= area.y && plate.y + plate.h <= area.y + area.h);
      assert.ok(plate.x >= area.x && plate.x + plate.w <= area.x + area.w);
      assert.ok(plate.w > 300);
      return plate.x;
    });
    assert.ok(positions[0] < positions[1] && positions[1] < positions[2]);
  }
});

test('GIF frames stay photo-shaped and carry no event text', () => {
  for (const placement of ['top', 'bottom', 'photo']) {
    const { context, draws, canvas, captureFrame } = harness({ hashtag: '#Mayas30th', placement }, null);
    captureFrame();
    assert.equal(canvas.height, 480);
    assert.equal(canvas.width, Math.round(480 * layout.PHOTO_W / layout.PHOTO_H));
    assert.equal(context.state.capturedFrames[0].data.width, canvas.width);
    assert.equal(draws.some((draw) => draw.value || draw.fill === '#141318'), false);
  }
});

test('top placement reserves the plate band and caps the logo like the export', async () => {
  const { context, draws } = harness({ hashtag: '#Mayas30th', placement: 'top' }, null);
  const props = {};
  const classes = new Set();
  const preview = {
    classList: { toggle: (name, on) => { if (on) classes.add(name); else classes.delete(name); } },
    style: {
      setProperty: (name, value) => { props[name] = value; },
      removeProperty: (name) => { delete props[name]; },
    },
    querySelector: () => ({
      width: 0, height: 0, setAttribute() {}, remove() {},
      getContext: () => ({ setTransform() {}, clearRect() {}, save() {}, restore() {}, measureText: () => ({ width: 100 }), fillRect() {}, fillText() {} }),
    }),
    append() {},
  };
  const text = { name: 'Maya', details: '20 · 12 · 2026', alignment: 'center' };
  context.syncEventTextPreview(preview, layout, { ...text, placement: 'bottom' }, rects);
  assert.equal(props['--event-text-band'], undefined);
  assert.equal(props['--event-text-logo'], undefined);
  assert.equal(classes.has('event-text-top'), false);

  const area = context.stripTextArea(layout, 'top');
  const calls = [];
  const ctx = {
    save() {}, restore() {}, measureText: () => ({ width: 100 }),
    fillRect(x, y, w, h) { calls.push({ y, h }); }, fillText() {},
  };
  context.drawEventStripText(ctx, text, area, layout.W);
  const band = (area.y + area.h - calls[0].y) / layout.W * 100;

  context.syncEventTextPreview(preview, layout, { ...text, placement: 'top' }, rects);
  assert.ok(Math.abs(parseFloat(props['--event-text-band']) - band) < 1e-9);
  assert.match(props['--event-text-band'], /cqw$/);
  assert.ok(classes.has('event-text-top'));

  context.state.logoDataUrl = 'logo';
  context.loadImage = async (id) => ({ id, width: 100, height: 1000 });
  await context.composeStrip();
  const logo = draws.find((draw) => draw.image?.id === 'logo');
  const exportedLogoHeight = logo.args[3];
  assert.ok(exportedLogoHeight < 110);
  assert.ok(Math.abs(parseFloat(props['--event-text-logo']) - exportedLogoHeight / layout.W * 100) < 1e-9);
});

test('without strip text settings nothing changes, and empty text draws nothing', async () => {
  const blank = harness({ hashtag: '  ', placement: 'bottom' }, null);
  blank.context.inputTitle.value = '';
  blank.context.EVENT.strip.showDate = false;
  assert.equal(blank.context.eventStripText(), null);

  const legacy = harness(undefined, null);
  await legacy.context.composeStrip();
  assert.equal(legacy.context.eventStripText(), null);
  assert.ok(legacy.draws.some((draw) => draw.value === 'MAYA’S 30TH'));
  assert.ok(legacy.draws.some((draw) => draw.value === '20 · 12 · 2026'));
});

test('with the event name switched off, the strip keeps the date and drops only the name', async () => {
  const classic = harness(undefined, null);
  classic.context.EVENT.strip.showName = false;
  await classic.context.composeStrip();
  assert.equal(classic.draws.some((draw) => draw.value === 'MAYA’S 30TH'), false);
  assert.ok(classic.draws.some((draw) => draw.value === '20 · 12 · 2026'));

  const plate = harness({ placement: 'bottom' }, null);
  plate.context.EVENT.strip.showName = false;
  await plate.context.composeStrip();
  assert.equal(plate.draws.some((draw) => draw.value === 'Maya’s 30th'), false);
  assert.ok(plate.draws.some((draw) => draw.value === '20 · 12 · 2026'));
});

test('templates mark the event name only when it prints', async () => {
  const guide = await fs.readFile(new URL('../public/js/artwork-guide.js', import.meta.url), 'utf8');
  const context = vm.createContext({
    photoRects: () => rects, stripTextPlacement: () => 'bottom', stripTextArea: () => rects[0],
  });
  vm.runInContext(guide, context);
  const labels = (strip) => Array.from(context.guideTextAreas(layout, strip), (area) => area.label);
  assert.deepEqual(labels({}), ['EVENT NAME', 'DATE']);
  assert.deepEqual(labels({ showName: false }), ['DATE']);
  assert.deepEqual(labels({ showName: false, tag: 'PARTY' }), ['HEADER TEXT', 'DATE']);
  assert.deepEqual(labels({ text: {} }), ['EVENT NAME AND DATE', 'HEADER TEXT']);
  assert.deepEqual(labels({ text: {}, showName: false }), ['DATE', 'HEADER TEXT']);
});
