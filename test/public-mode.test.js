import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

const source = await fs.readFile(new URL('../public/js/public-mode.js', import.meta.url), 'utf8');
const artPacks = await fs.readFile(new URL('../public/js/art-packs.js', import.meta.url), 'utf8');
const filterSource = await fs.readFile(new URL('../public/js/photo-filters.js', import.meta.url), 'utf8');
const stripSource = await fs.readFile(new URL('../public/js/strip.js', import.meta.url), 'utf8');

function loadPublicModule() {
  const context = vm.createContext({
    document: { getElementById: () => null },
    URL,
    Blob,
    File,
    Date,
    console,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(artPacks, context);
  vm.runInContext(filterSource, context);
  vm.runInContext(stripSource, context);
  vm.runInContext(source, context);
  return context.PublicBooth;
}

const PublicBooth = loadPublicModule();

test('public strip styles tile 1080x1920 cleanly and all presets normalize cleanly', () => {
  assert.ok(PublicBooth.PRESETS.length >= 4);
  for (const preset of PublicBooth.PRESETS) {
    assert.match(preset.accent, /^#[0-9a-f]{6}$/i);
    assert.match(preset.paperColor, /^#[0-9a-f]{6}$/i);
    assert.ok(['dark', 'light'].includes(preset.theme));
  }
  const eventCfg = PublicBooth.buildEventConfig(PublicBooth.defaultConfig());
  assert.equal(eventCfg.styles.length, 3);
  for (const s of eventCfg.styles) {
    const L = s.layout;
    const total = L.HEADER_H + L.PHOTO_H * L.ROWS + L.PHOTO_GAP * (L.ROWS - 1) + L.FOOTER_H;
    assert.equal(total, L.H, `style ${s.id} bands must sum to H`);
    assert.equal(L.W, 1080);
    assert.equal(L.H, 1920);
    assert.ok(L.PHOTO_W > 0);
  }
});

test('normalizeConfig rejects invalid values and preserves valid host customisations', () => {
  const cleaned = PublicBooth.normalizeConfig({
    eventName: 'Maya’s Birthday',
    theme: 'light',
    accent: 'not-a-hex',
    paperColor: '#FBF9F4',
    delay: 99,
    defaultStyle: '4up',
    allowGuestStyleSwitch: false,
    frame: 'double',
    gifMode: 'full',
    gifQuality: 'high',
  });
  assert.equal(cleaned.eventName, 'Maya’s Birthday');
  assert.equal(cleaned.theme, 'light');
  assert.equal(cleaned.accent, PublicBooth.defaultConfig().accent);
  assert.equal(cleaned.paperColor, '#fbf9f4');
  assert.equal(cleaned.delay, 3);
  assert.equal(cleaned.defaultStyle, '4up');
  assert.equal(cleaned.allowGuestStyleSwitch, false);
  assert.equal(cleaned.frame, 'double');
  assert.equal(cleaned.gifMode, 'full');
  assert.equal(cleaned.gifQuality, 'high');
});

test('buildEventConfig locks layout when guest switching is disabled and preserves art URLs', () => {
  const cfg = PublicBooth.normalizeConfig({
    eventName: 'Rooftop Bash',
    defaultStyle: '4up',
    allowGuestStyleSwitch: false,
    paperColor: '#ffffff',
  });
  const ev = PublicBooth.buildEventConfig(cfg, {
    bg: 'blob:bg-preview',
    fg: 'blob:fg-overlay',
  });
  assert.equal(ev.styles.length, 1);
  assert.equal(ev.styles[0].id, '4up');
  assert.equal(ev.styles[0].art.bg, 'blob:bg-preview');
  assert.equal(ev.styles[0].art.fg, 'blob:fg-overlay');
  assert.equal(ev.filenamePrefix, 'rooftop-bash');
});

test('a saved background pack applies to every layout and can be cleared to restore uploads', () => {
  const uploads = { bg: 'blob:bg-preview', fg: 'blob:fg-overlay' };
  const cfg = PublicBooth.normalizeConfig({ artPackId: 'birthday' });
  assert.equal(cfg.artPackId, 'birthday');
  const themed = PublicBooth.buildEventConfig(cfg, uploads);
  for (const { art, layout } of themed.styles) {
    assert.equal(art.preset, 'birthday');
    assert.equal(art.bg, './art-packs/birthday/background.svg');
    assert.equal(art.fg, './art-packs/birthday/stickers.svg');
    assert.equal(layout.footerTextColor, '#541a3a');
  }
  for (const artPackId of ['', 'unknown']) {
    const config = PublicBooth.normalizeConfig({ artPackId });
    assert.equal(config.artPackId, '');
    const [style] = PublicBooth.buildEventConfig(config, uploads).styles;
    assert.equal(style.art.bg, uploads.bg);
    assert.equal(style.art.fg, uploads.fg);
  }
});

test('saved strip resolution defaults to Standard and is independent of GIF size', () => {
  for (const [saved, expected] of [[undefined, 'standard'], ['med', 'standard'], ['high', 'high'], ['print', 'print']]) {
    const config = PublicBooth.normalizeConfig({ stripResolution: saved, gifQuality: 'low' });
    assert.equal(config.stripResolution, expected);
    assert.equal(PublicBooth.buildEventConfig(config).strip.resolution, expected);
    assert.equal(config.gifQuality, 'low');
  }
});

test('Classic placement is the default and keeps the legacy title and date', () => {
  const upgraded = PublicBooth.normalizeConfig({ eventName: 'Previous event', showDate: true, hashtag: '#ignored' });
  assert.equal(upgraded.textPlacement, 'classic');
  const event = PublicBooth.buildEventConfig(upgraded);
  assert.equal(event.strip.text, undefined);
  assert.equal(event.strip.title, 'Previous event');
  assert.equal(PublicBooth.buildEventConfig(PublicBooth.normalizeConfig(null)).strip.text, undefined);
});

test('choosing a placement turns strip text on and Classic turns it off again', () => {
  const saved = PublicBooth.normalizeConfig({
    hashtag: '#Mayas30th',
    textPlacement: 'photo',
    textAlignment: 'right',
  });
  assert.deepEqual({ ...PublicBooth.buildEventConfig(saved).strip.text }, {
    hashtag: '#Mayas30th', placement: 'photo', alignment: 'right',
  });
  for (const placement of ['top', 'bottom']) {
    const cfg = PublicBooth.normalizeConfig({ ...saved, textPlacement: placement });
    assert.equal(PublicBooth.buildEventConfig(cfg).strip.text.placement, placement);
  }
  const back = PublicBooth.normalizeConfig({ ...saved, textPlacement: 'classic' });
  assert.equal(PublicBooth.buildEventConfig(back).strip.text, undefined);

  const invalid = PublicBooth.normalizeConfig({ textPlacement: 'middle', textAlignment: 'middle' });
  assert.equal(invalid.textPlacement, 'classic');
  assert.equal(invalid.textAlignment, 'center');
});

test('shareOrDownloadFile uses Web Share API when supported and treats cancel neutrally', async () => {
  const file = new File(['jpg'], 'strip.jpg', { type: 'image/jpeg' });
  const sharedPayloads = [];
  const navShareOk = {
    canShare: () => true,
    share: async (data) => { sharedPayloads.push(data); },
  };
  const okRes = await PublicBooth.shareOrDownloadFile(file, file, 'strip.jpg', 'Party', navShareOk);
  assert.equal(okRes.outcome, 'shared');
  assert.equal(sharedPayloads.length, 1);
  assert.equal(sharedPayloads[0].files[0], file);

  const navCancel = {
    canShare: () => true,
    share: async () => { throw Object.assign(new Error('cancelled'), { name: 'AbortError' }); },
  };
  const cancelRes = await PublicBooth.shareOrDownloadFile(file, file, 'strip.jpg', 'Party', navCancel);
  assert.equal(cancelRes.outcome, 'cancelled');

  const navFail = {
    canShare: () => true,
    share: async () => { throw new Error('Share sheet failed'); },
  };
  const failRes = await PublicBooth.shareOrDownloadFile(file, file, 'strip.jpg', 'Party', navFail);
  assert.equal(failRes.outcome, 'share-failed');
});

test('local store falls back cleanly without IndexedDB and caps recent sessions at 30', async () => {
  const store = PublicBooth.createLocalStore(undefined);
  assert.equal(store.isUnavailable(), true);

  assert.equal(await store.saveAsset('bg', new Blob(['bg']), 'bg.png'), false);
  const assets = await store.loadAssets();
  assert.equal(assets.length, 1);
  assert.equal(assets[0].name, 'bg.png');
  await store.removeAsset('bg');
  assert.equal((await store.loadAssets()).length, 0);

  for (let i = 0; i < 34; i++) {
    await store.saveSession({
      id: `session-${i}`,
      createdAt: 1000 + i * 100,
      eventName: 'Test Night',
      stripBlob: new Blob([`strip-${i}`]),
      gifBlob: null,
    });
  }
  const sessions = await store.listSessions();
  assert.equal(sessions.length, 30);
  assert.equal(sessions[0].id, 'session-33');
  assert.equal(sessions[29].id, 'session-4');

  await store.updateSessionGif('session-33', new Blob(['GIF89a']));
  const updated = (await store.listSessions())[0];
  assert.equal(await updated.gifBlob.text(), 'GIF89a');

  await store.clearSessions();
  assert.equal((await store.listSessions()).length, 0);
});

function fakeIndexedDB() {
  const data = { assets: new Map(), sessions: new Map() };
  const idb = {
    data,
    full: false,
    open() {
      const req = {};
      const db = {
        objectStoreNames: { contains: () => true },
        transaction(name) {
          const tx = {};
          const rows = data[name];
          const request = (apply, abort = false) => {
            const r = {};
            queueMicrotask(() => {
              if (abort) return tx.onabort?.();
              r.result = apply();
              r.onsuccess?.();
              tx.oncomplete?.();
            });
            return r;
          };
          tx.objectStore = () => ({
            put: (row) => request(() => { rows.set(row.id ?? row.key, row); }, idb.full),
            get: (key) => request(() => rows.get(key)),
            getAll: () => request(() => [...rows.values()]),
            delete: (key) => request(() => { rows.delete(key); }),
            clear: () => request(() => { rows.clear(); }),
          });
          return tx;
        },
      };
      queueMicrotask(() => { req.result = db; req.onsuccess(); });
      return req;
    },
  };
  return idb;
}

const settles = (promise) => Promise.race([
  promise.then(() => true),
  new Promise((resolve) => setTimeout(resolve, 200, false)),
]);

test('a write aborted by a full device settles, and Clear all still empties storage', async () => {
  const idb = fakeIndexedDB();
  const store = PublicBooth.createLocalStore(idb);
  await store.saveSession({ id: 'kept', createdAt: 1 });
  idb.full = true;
  assert.equal(await settles(store.saveSession({ id: 'overflow', createdAt: 2 })), true);
  assert.equal((await store.listSessions()).map((s) => s.id).join(), 'overflow,kept');
  assert.equal(store.isUnavailable(), false);
  assert.equal(store.memoryOnlyCount(), 1);

  await store.clearSessions();
  assert.equal(idb.data.sessions.size, 0);
  assert.equal((await store.listSessions()).length, 0);
});

test('a session persisted to IndexedDB is not revived from a copy held in page memory', async () => {
  const idb = fakeIndexedDB();
  const store = PublicBooth.createLocalStore(idb);
  await store.saveSession({ id: 'gone', createdAt: 1 });
  idb.data.sessions.clear();
  await store.updateSessionGif('gone', new Blob(['GIF89a']));
  assert.equal((await store.listSessions()).length, 0);
});

const boothScripts = await Promise.all(['state', 'photo-filters', 'printer', 'capture', 'art-packs', 'public-mode'].map(
  (name) => fs.readFile(new URL(`../public/js/${name}.js`, import.meta.url), 'utf8'),
));

function fakeElement() {
  const listeners = {};
  const classes = new Set();
  const attributes = new Map();
  const element = {
    style: { setProperty() {}, removeProperty() {} },
    dataset: {},
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (n, on) => (on ? classes.add(n) : classes.delete(n)),
      contains: (n) => classes.has(n),
    },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    dispatch(type, event = {}) {
      event.preventDefault ??= () => {};
      return Promise.all((listeners[type] || []).map((fn) => fn(event)));
    },
    click() { return this.dispatch('click'); },
    showModal() { this.open = true; },
    close() { this.open = false; return this.dispatch('close'); },
    getContext: () => ({}),
    querySelectorAll: () => [],
    focus() {}, append() {}, appendChild() {}, replaceChildren() {},
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.get(name) ?? null; },
    removeAttribute(name) { attributes.delete(name); },
    remove() {},
  };
  return element;
}

test('party events can choose a pack for all layouts and keep their other art settings', async () => {
  const branding = await fs.readFile(new URL('../public/js/branding.js', import.meta.url), 'utf8');
  const cfg = JSON.parse(await fs.readFile(new URL('../events/example/config.json', import.meta.url), 'utf8'));
  cfg.art.preset = 'neon';
  const context = vm.createContext({
    console,
    document: { body: fakeElement() },
    fetch: async () => ({ ok: true, json: async () => structuredClone(cfg) }),
  });
  for (const id of [
    'inputTag', 'inputTitle', 'inputSubtitle', 'inputFooter', 'inputDate', 'frameStyle',
    'accentColor', 'accentHex', 'bgScrimToggle', 'logoUpload', 'bgUpload', 'fgUpload',
  ]) context[id] = fakeElement();
  vm.runInContext(artPacks, context);
  vm.runInContext(branding, context);
  const result = await context.loadEvent();
  for (const { art, layout } of result.styles) {
    assert.equal(context.resolveArtUrl(art.bg), './art-packs/neon/background.svg');
    assert.equal(context.resolveArtUrl(art.fg), './art-packs/neon/stickers.svg');
    assert.equal(context.resolveArtUrl(art.icon), '/event/icon.png');
    assert.equal(art.scrim, false);
    assert.equal(layout.headerTextColor, '#aefff7');
  }
});

test('a pack on a layout that is not 9:16 logs a crop warning, and 9:16 layouts do not', async () => {
  const branding = await fs.readFile(new URL('../public/js/branding.js', import.meta.url), 'utf8');
  const base = JSON.parse(await fs.readFile(new URL('../events/example/config.json', import.meta.url), 'utf8'));
  async function errorsFor(mutate) {
    const cfg = structuredClone(base);
    cfg.art.preset = 'neon';
    mutate(cfg);
    const errors = [];
    const context = vm.createContext({
      console: { ...console, error: (msg) => errors.push(msg) },
      document: { body: fakeElement() },
      fetch: async () => ({ ok: true, json: async () => cfg }),
    });
    for (const id of [
      'inputTag', 'inputTitle', 'inputSubtitle', 'inputFooter', 'inputDate', 'frameStyle',
      'accentColor', 'accentHex', 'bgScrimToggle', 'logoUpload', 'bgUpload', 'fgUpload',
    ]) context[id] = fakeElement();
    vm.runInContext(artPacks, context);
    vm.runInContext(branding, context);
    await context.loadEvent();
    return errors.filter((msg) => msg.includes('artwork pack') && /cropped/.test(msg));
  }
  assert.equal((await errorsFor(() => {})).length, 0);
  assert.ok((await errorsFor((cfg) => { cfg.layout.W = 1000; })).length > 0);
});

test('party booth startup opens sign-in for a config 401', async () => {
  const scripts = await Promise.all(['branding', 'main'].map(
    name => fs.readFile(new URL(`../public/js/${name}.js`, import.meta.url), 'utf8'),
  ));
  for (const status of [401, 500]) {
    const destinations = [];
    const context = vm.createContext({
      document: { body: fakeElement() },
      window: { addEventListener() {} },
      location: { replace: (url) => destinations.push(url) },
      console: { error() {} },
      fetch: async (url) => {
        assert.equal(url, '/event/config.json');
        return new Response(null, { status });
      },
      startSession() {}, resetSession() {}, downloadGif() {}, initGallery() {}, refreshStartBtn() {},
      initCameraLifecycle() {}, startCamera() {}, preloadGifWorker() {},
    });
    for (const id of [
      'inputTag', 'inputTitle', 'inputSubtitle', 'inputFooter', 'inputDate', 'frameStyle',
      'accentColor', 'accentHex', 'bgScrimToggle', 'logoUpload', 'bgUpload', 'fgUpload',
      'startBtn', 'resetBtn', 'downloadBtn', 'downloadGifBtn', 'doneBtn', 'statusText',
    ]) context[id] = fakeElement();
    vm.runInContext(scripts[0], context);
    await vm.runInContext(scripts[1], context);
    assert.equal(context.startBtn.hidden, true);
    assert.deepEqual(destinations, status === 401 ? ['/booth/login'] : []);
    if (status === 500) assert.match(context.statusText.textContent, /reload the page/);
  }
});

test('party booth Gallery and Wall polling offer sign-in without navigating', async () => {
  const scripts = await Promise.all(['handoff', 'wall', 'gallery'].map(
    name => fs.readFile(new URL(`../public/js/${name}.js`, import.meta.url), 'utf8'),
  ));
  for (const [refresh, url, activeTab] of [
    ['refreshGallery', '/api/gallery', 'gallery'],
    ['refreshWall', '/api/wall', 'booth'],
  ]) {
    const elements = new Map();
    const byId = (id) => elements.get(id) || elements.set(id, fakeElement()).get(id);
    const queuedJob = { key: 'queued-photo' };
    const jobs = new Map([[queuedJob.key, queuedJob]]);
    const context = vm.createContext({
      document: { getElementById: byId },
      fetch: async (path) => {
        assert.equal(path, url);
        return new Response(null, { status: 401 });
      },
      BoothDelivery: { pendingPrint: () => false },
      console: { warn: (error) => assert.fail(error) },
      handoffSection: fakeElement(), galleryViewer: fakeElement(), galleryStatus: fakeElement(),
      galleryRefresh: fakeElement(), state: { activeTab }, jobs,
    });
    for (const script of scripts) vm.runInContext(script, context);
    await vm.runInContext(`deliveryOutbox = { jobs }; ${refresh}();`, context);
    assert.equal(byId('deliveryQueueBtn').hidden, false);
    assert.equal(byId('deliveryQueueBtn').textContent, 'Booth signed out');
    assert.equal(byId('boothSignInLink').hidden, false);
    assert.deepEqual([...jobs.values()], [queuedJob]);
  }
});

test('the party booth shows the Privacy link only to a signed-out visitor', async () => {
  const handoff = await fs.readFile(new URL('../public/js/handoff.js', import.meta.url), 'utf8');
  for (const [status, signedOut] of [[200, false], [401, true], [503, true], [502, false], [undefined, false]]) {
    const elements = new Map();
    const byKey = (key) => elements.get(key) || elements.set(key, fakeElement()).get(key);
    const context = vm.createContext({
      document: { getElementById: byKey, querySelector: byKey, addEventListener() {} },
      window: { addEventListener() {} }, navigator: {},
      EVENT: { slug: 'example' }, state: {}, handoffSection: fakeElement(),
      BoothDelivery: {
        Outbox: class { init() {} },
        transport: { json: async () => { if (status !== 200) throw Object.assign(new Error('failed'), { status }); } },
        pendingPrint: () => false,
      },
    });
    vm.runInContext(handoff, context);
    vm.runInContext('renderDeliveryQueue = () => {}', context);
    await context.initDelivery();
    await new Promise(setImmediate);
    assert.equal(!byKey('.privacy-link').hidden, signedOut, `session check ${status}`);
  }
});

async function openBooth(share, local = new Map(), indexedDB) {
  const elements = new Map();
  const byKey = (key) => elements.get(key) || elements.set(key, fakeElement()).get(key);
  let tick = null;
  let starts = 0;
  let event;
  const context = vm.createContext({
    URL, Blob, File, Date, Intl, console, TextEncoder, crypto: webcrypto,
    indexedDB,
    localStorage: {
      getItem: (key) => local.get(key) ?? null,
      setItem: (key, value) => local.set(key, value),
    },
    document: {
      body: fakeElement(),
      documentElement: fakeElement(),
      getElementById: byKey,
      querySelector: byKey,
      querySelectorAll: () => [],
      createElement(tag) {
        const el = fakeElement();
        if (tag === 'canvas') {
          el.getContext = () => ({ drawImage() {} });
          el.toBlob = (done, type) => done(new Blob([`${el.width}x${el.height}`], { type }));
        }
        return el;
      },
    },
    navigator: { canShare: () => true, share },
    matchMedia: () => ({ matches: true }),
    addEventListener() {},
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: (fn) => { tick = fn; return 1; },
    clearInterval: () => { tick = null; },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    EVENT: null,
    STYLE: null,
    applyEvent(cfg) { event = cfg; context.EVENT = cfg; }, sessionStyle: () => null, stopFrameRecording() {}, refreshStylePicker() {},
    refreshStartBtn() {}, isCameraLive: () => false, initCameraLifecycle() {}, startCamera() {},
    preloadGifWorker() {}, photoRects: () => [],
    replayQueue: [], replayEncoding: false,
  });
  context.window = context;
  vm.runInContext(stripSource, context);
  context.loadImage = async () => ({ naturalWidth: 2400, naturalHeight: 4000 });
  context.composeStrip = async () => ({ jpg: new Blob(['jpg']), thumb: new Blob(['thumb']) });
  for (const script of boothScripts) vm.runInContext(script, context);
  context.startSession = () => starts++;
  await new Promise(setImmediate);

  return {
    context,
    el: byKey,
    starts: () => starts,
    event: () => event,
    async finish(gifExpected) {
      vm.runInContext("state.sessionToken = 'guest-1'", context);
      await context.finalizeSession(Promise.resolve(null), 'guest-1', gifExpected);
    },
    resultVisible: () => byKey('handoffSection').classList.contains('visible'),
    countdownArmed: () => tick !== null,
    walkAway() { for (let i = 0; i < 90; i++) tick?.(); },
  };
}

test('the host strip resolution control updates and restores the saved selection', async () => {
  const local = new Map();
  const booth = await openBooth(null, local);
  booth.el('hostPasscode').value = booth.el('hostPasscodeConfirm').value = 'fixture-pin';
  await booth.el('hostAuthForm').dispatch('submit');
  booth.el('stripResolution').value = 'print';
  await booth.el('stripResolution').dispatch('change');
  assert.equal(JSON.parse(local.get('public-booth-config-v1')).stripResolution, 'print');
  assert.equal(booth.el('printResolutionHint').hidden, false);

  const reopened = await openBooth(null, local);
  assert.equal(reopened.el('stripResolution').value, 'print');
  assert.equal(reopened.el('gifQuality').value, 'med');
});

async function finishedSession(share, gifExpected = false, local = new Map()) {
  const booth = await openBooth(share, local);
  if (booth.el('hostAuthDialog').open) {
    booth.el('hostPasscode').value = booth.el('hostPasscodeConfirm').value = 'fixture-pin';
    await booth.el('hostAuthForm').dispatch('submit');
    await booth.el('customiseCloseBtn').click();
  }
  await booth.finish(gifExpected);
  return booth;
}

const cancelledShare = async () => { throw Object.assign(new Error('cancelled'), { name: 'AbortError' }); };

test('the photo filter defaults to None and accepts only supported filter names', () => {
  assert.equal(PublicBooth.defaultConfig().photoFilter, 'none');
  for (const photoFilter of ['none', 'black-and-white', 'warm-film', 'high-contrast']) {
    assert.equal(PublicBooth.normalizeConfig({ photoFilter }).photoFilter, photoFilter);
  }
  for (const photoFilter of [undefined, ['warm-film'], 'blur(9px)', 'constructor']) {
    assert.equal(PublicBooth.normalizeConfig({ photoFilter }).photoFilter, 'none');
  }
});

test('selecting a photo filter updates the camera preview and persists across reload', async () => {
  const local = new Map();
  const booth = await openBooth(undefined, local);
  assert.equal(booth.el('video').style.filter, 'none');

  booth.el('photoFilter').value = 'warm-film';
  await booth.el('photoFilter').dispatch('change');
  assert.equal(booth.el('video').style.filter, 'sepia(0.5)');

  const reloaded = await openBooth(undefined, local);
  assert.equal(reloaded.el('photoFilter').value, 'warm-film');
  assert.equal(reloaded.el('video').style.filter, 'sepia(0.5)');
});

for (const [button, share] of [
  ['downloadBtn', async () => {}],
  ['downloadBtn', cancelledShare],
  ['directStripBtn', async () => {}],
  ['handoffAutoReset', async () => {}],
]) {
  const label = share === cancelledShare ? `${button} (share cancelled)` : button;
  test(`a guest who walks away after ${label} leaves nothing on screen`, async () => {
    const booth = await finishedSession(share);
    await booth.el(button).click();
    assert.equal(booth.resultVisible(), true);
    booth.walkAway();
    assert.equal(booth.resultVisible(), false);
  });
}

test('the countdown pauses while the share sheet is open and stays off once the guest is done', async () => {
  let closeSheet;
  const booth = await finishedSession(() => new Promise((resolve) => { closeSheet = resolve; }));
  const sharing = booth.el('downloadBtn').click();
  assert.equal(booth.countdownArmed(), false);
  await booth.el('doneBtn').click();
  closeSheet();
  await sharing;
  assert.equal(booth.countdownArmed(), false);
});

const guestCopy = (booth) => `${booth.el('resultNote').textContent} ${booth.el('handoffStatus').textContent}`;

test('host artwork can be added, replaced and removed across page loads', async () => {
  const local = new Map();
  const idb = fakeIndexedDB();
  const booth = await openBooth(undefined, local, idb);
  const file = (name) => new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], name, { type: 'image/png' });
  const chooseBackground = async (image) => {
    booth.el('bgUpload').files = [image];
    await booth.el('bgUpload').dispatch('change');
  };
  await chooseBackground(file('locked.png'));
  assert.equal(idb.data.assets.size, 0);
  booth.el('hostPasscode').value = booth.el('hostPasscodeConfirm').value = 'fixture-pin';
  await booth.el('hostAuthForm').dispatch('submit');

  await chooseBackground(file('background.png'));
  await booth.el('fgArtRow').dispatch('drop', { dataTransfer: { files: [file('decoration.png')] } });
  assert.equal(booth.el('bgFileName').textContent, 'background.png');
  assert.equal(booth.el('fgFileName').textContent, 'decoration.png');
  const storedOverlay = idb.data.assets.get('fg').blob;
  assert.equal(storedOverlay.type, 'image/png');
  assert.equal(await storedOverlay.text(), '1229x2048', 'the overlay keeps its aspect ratio within the 2048 px limit');

  await chooseBackground(new File(['not an image'], 'fake.png', { type: 'image/png' }));
  assert.match(booth.el('artStatus').textContent, /Choose a JPEG, PNG or WebP/);
  await booth.el('fgArtRow').dispatch('drop', {
    dataTransfer: { files: [new File([Uint8Array.of(255, 216, 255)], 'photo.jpg')] },
  });
  assert.match(booth.el('artStatus').textContent, /transparent PNG or WebP/);
  await chooseBackground(new File([new Uint8Array(20_000_001)], 'large.png', { type: 'image/png' }));
  assert.match(booth.el('artStatus').textContent, /up to 20 MB/);
  assert.equal(booth.el('bgFileName').textContent, 'background.png');
  assert.equal(booth.el('fgFileName').textContent, 'decoration.png');

  idb.full = true;
  await chooseBackground(file('overflow.png'));
  assert.match(booth.el('artStatus').textContent, /until you reload/);
  assert.equal(booth.el('bgFileName').textContent, 'overflow.png');
  idb.full = false;
  await chooseBackground(file('replacement.png'));
  assert.match(booth.el('artStatus').textContent, /saved on this device/);
  await booth.el('clearFgBtn').click();

  const reopened = await openBooth(undefined, local, idb);
  assert.equal(reopened.el('bgFileName').textContent, 'replacement.png');
  assert.equal(reopened.el('clearFgBtn').hidden, true);
  const style = reopened.event().styles[0];
  assert.match(style.art.bg, /^blob:/);
  assert.equal(style.art.paperUnderlay, true);
  assert.equal(style.art.fg, null);
});

test('a file dropped outside the artwork rows is blocked while a drop on a row still adds it', async () => {
  const booth = await openBooth(undefined, new Map(), fakeIndexedDB());
  booth.el('hostPasscode').value = booth.el('hostPasscodeConfirm').value = 'fixture-pin';
  await booth.el('hostAuthForm').dispatch('submit');

  const bubble = async (type, row, dataTransfer) => {
    const e = { dataTransfer, defaultPrevented: false };
    e.preventDefault = () => { e.defaultPrevented = true; };
    await row.dispatch(type, e);
    await booth.el('customiseDialog').dispatch(type, e);
    return e;
  };
  const stray = await bubble('dragover', booth.el('customiseBtn'), { types: ['Files'], dropEffect: '' });
  assert.equal(stray.defaultPrevented, true);
  assert.equal(stray.dataTransfer.dropEffect, 'none');
  const onRow = await bubble('dragover', booth.el('bgArtRow'), { types: ['Files'], dropEffect: '' });
  assert.equal(onRow.defaultPrevented, true);
  assert.equal(onRow.dataTransfer.dropEffect, 'copy');

  const png = new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], 'dropped.png', { type: 'image/png' });
  const drop = await bubble('drop', booth.el('bgArtRow'), { files: [png] });
  assert.equal(drop.defaultPrevented, true);
  assert.equal(booth.el('bgFileName').textContent, 'dropped.png');
});

test('a strip-only session never mentions a GIF to the guest', async () => {
  const booth = await finishedSession(undefined);
  assert.doesNotMatch(guestCopy(booth), /GIF/);
});

test('a GIF that was expected but not produced is reported to the guest', async () => {
  const booth = await finishedSession(undefined, true);
  assert.match(booth.el('resultNote').textContent, /GIF replay was unavailable/);
});

test('host passcode protects saved sessions across close and reload', async () => {
  const local = new Map();
  const booth = await openBooth(undefined, local);
  const input = booth.el('hostPasscode');
  const confirmation = booth.el('hostPasscodeConfirm');
  const submit = async () => {
    await booth.el('hostAuthForm').dispatch('submit');
    await new Promise(setImmediate);
  };
  const panel = booth.el('customiseDialog');
  const clear = () => booth.el('clearAllSessionsBtn').click();
  await booth.el('startBtn').click();
  await booth.el('hostAuthCancel').click();
  assert.equal(booth.starts(), 0);
  assert.equal(booth.el('hostAuthDialog').open, true);
  assert.equal(booth.el('hostAuthCancel').hidden, true);
  assert.match(booth.el('hostAuthTitle').textContent, /Set a host passcode/);
  assert.equal(booth.el('hostPasscodeHint').hidden, false);
  assert.equal(input.getAttribute('aria-describedby'), 'hostPasscodeHint');
  assert.ok(!panel.open);
  input.value = 'fixture-pin';
  confirmation.value = 'different';
  await submit();
  assert.ok(!panel.open);
  assert.equal(local.size, 0);

  confirmation.value = 'fixture-pin';
  await submit();
  assert.equal(panel.open, true);
  assert.ok(![...local.values()].some((value) => value.includes('fixture-pin')));
  await booth.el('customiseCloseBtn').click();
  await booth.el('startBtn').click();
  assert.equal(booth.starts(), 1);
  await booth.finish(false);
  await booth.el('doneBtn').click();
  await clear(); await clear();
  await booth.el('customiseBtn').click();
  assert.equal(booth.el('hostPasscodeHint').hidden, true);
  assert.equal(input.getAttribute('aria-describedby'), null);
  input.value = 'incorrect';
  await submit();
  assert.match(booth.el('hostAuthMessage').textContent, /Incorrect/);
  assert.equal(panel.open, false);
  input.value = 'fixture-pin';
  await submit();
  assert.equal(panel.open, true);
  assert.equal(booth.el('savedCountBadge').textContent, '1');
  await clear(); await clear();
  assert.equal(booth.el('savedCountBadge').textContent, '0');

  await booth.el('hostPasscodeChange').click();
  assert.equal(booth.el('hostPasscodeHint').hidden, false);
  assert.equal(input.getAttribute('aria-describedby'), 'hostPasscodeHint');
  input.value = confirmation.value = 'new-fixture-pin';
  await submit();
  const reopened = await finishedSession(undefined, false, local);
  await reopened.el('doneBtn').click();
  const hostButton = reopened.el('customiseBtn');
  assert.ok(!hostButton.hidden, 'Host access must be visible after reload');
  assert.equal(hostButton.disabled, false);
  await hostButton.click();
  assert.equal(reopened.el('hostAuthDialog').open, true);
  assert.ok(!reopened.el('customiseDialog').open);
  assert.match(reopened.el('hostAuthTitle').textContent, /Unlock/);
  reopened.el('hostPasscode').value = 'fixture-pin';
  await reopened.el('hostAuthForm').dispatch('submit');
  assert.ok(!reopened.el('customiseDialog').open);
  reopened.el('hostPasscode').value = 'new-fixture-pin';
  await reopened.el('hostAuthForm').dispatch('submit');
  assert.equal(reopened.el('customiseDialog').open, true);

  const configKey = 'public-booth-config-v1';
  for (const hideCustomise of [true, false]) {
    local.set(configKey, JSON.stringify({ hideCustomise }));
    const legacy = await openBooth(undefined, local);
    const legacyHostButton = legacy.el('customiseBtn');
    assert.ok(!legacyHostButton.hidden);
    assert.equal(legacyHostButton.disabled, false);
    await legacyHostButton.click();
    assert.equal(legacy.el('hostAuthDialog').open, true);
    assert.ok(!legacy.el('customiseDialog').open);

    legacy.el('hostPasscode').value = 'new-fixture-pin';
    await legacy.el('hostAuthForm').dispatch('submit');
    assert.equal(legacy.el('customiseDialog').open, true);
    legacy.el('gifQuality').value = 'high';
    await legacy.el('gifQuality').dispatch('change');
    const saved = JSON.parse(local.get(configKey));
    assert.equal(saved.gifQuality, 'high');
    assert.equal(Object.hasOwn(saved, 'hideCustomise'), false);
  }
});

test('the Privacy link is hidden while leaving would lose a replay or an unsaved session', async () => {
  for (const full of [false, true]) {
    const idb = fakeIndexedDB();
    const booth = await openBooth(undefined, new Map(), idb);
    booth.el('hostPasscode').value = booth.el('hostPasscodeConfirm').value = 'fixture-pin';
    await booth.el('hostAuthForm').dispatch('submit');
    idb.full = full;
    await booth.finish(false);
    booth.context.refreshStartBtn();
    assert.equal(booth.el('.privacy-link').hidden, true);
    await new Promise(setImmediate);
    assert.equal(booth.el('.privacy-link').hidden, full);
    booth.context.replayEncoding = true;
    booth.context.refreshStartBtn();
    assert.equal(booth.el('.privacy-link').hidden, true);
  }
});
