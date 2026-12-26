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

test('event artwork keeps enough pixels for the way each layer is drawn', async () => {
  const context = vm.createContext({ document: { getElementById: () => null }, URL, Blob, File, setTimeout, clearTimeout });
  for (const script of [artPacks, filterSource, stripSource, source]) vm.runInContext(script, context);
  let image;
  let drawn;
  context.loadImage = async () => image;
  context.document.createElement = () => {
    const canvas = {
      getContext: () => ({ drawImage: (_, ...rect) => { drawn = rect.slice(0, 4); } }),
      toBlob: (done) => done({ width: canvas.width, height: canvas.height }),
    };
    return canvas;
  };
  const png = new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], 'a.png', { type: 'image/png' });
  const prepare = async (kind, [w, h], [W, H]) => {
    image = { naturalWidth: w, naturalHeight: h };
    const { width, height } = await context.PublicBooth.prepareArtwork(png, kind, { W, H });
    return { width, height, from: drawn.map(Math.round) };
  };

  assert.deepEqual(await prepare('bg', [4032, 3024], [1080, 1920]), { width: 1152, height: 2048, from: [1166, 0, 1701, 3024] });
  assert.deepEqual(await prepare('bg', [3024, 4032], [1436, 3600]), { width: 1436, height: 3600, from: [708, 0, 1608, 4032] });
  assert.deepEqual(await prepare('bg', [2400, 3600], [1436, 3600]), { width: 1436, height: 3600, from: [482, 0, 1436, 3600] });
  assert.deepEqual(await prepare('fg', [4000, 3000], [1080, 1920]), { width: 1152, height: 2048, from: [0, 0, 4000, 3000] });
});

test('the artwork template marks every place event text prints', async () => {
  const [branding, guide, config] = await Promise.all(['public/js/branding.js', 'public/js/artwork-guide.js', 'events/example/config.json']
    .map((file) => fs.readFile(new URL(`../${file}`, import.meta.url), 'utf8')));
  const event = JSON.parse(config);
  const marked = (text, ids) => {
    const rects = [];
    const g = new Proxy({ fillRect: (...r) => rects.push({ r, colour: g.fillStyle }) },
      { get: (target, key) => (key in target ? target[key] : () => {}) });
    const context = { console, structuredClone, document: { body: { classList: { contains: () => false } }, createElement: () => ({ getContext: () => g }) } };
    for (const name of ['inputTag', 'inputTitle', 'inputSubtitle', 'inputFooter', 'inputDate',
      'frameStyle', 'accentColor', 'bgScrimToggle', 'accentHex', 'logoUpload', 'bgUpload', 'fgUpload']) context[name] = { addEventListener() {} };
    vm.createContext(context);
    for (const script of [artPacks, branding, stripSource, guide]) vm.runInContext(script, context);
    context.config = structuredClone(event);
    context.config.strip.text = text;
    context.ids = ids;
    vm.runInContext('EVENT = normalizeEvent(config); drawArtworkGuide(EVENT.styles.filter((s) => ids.includes(s.id)), EVENT.strip)', context);
    return rects.filter(({ colour }) => colour !== 'rgba(150,150,150,0.55)').map(({ r }) => r.join(' '));
  };
  const header = '60 80 960 122';
  const caption = (marks) => marks.some((mark) => mark.startsWith('60 1591 '));

  assert.deepEqual(marked(undefined, ['3up']), [header, '60 1591 960 80']);
  assert.deepEqual(marked({ placement: 'bottom' }, ['3up']), ['0 1585 1080 335', header]);
  const top = marked({}, ['3up']);
  assert.equal(top[0], '0 0 1080 330');
  assert.ok(caption(top) && top.length === 2);
  const photo = marked({ placement: 'photo' }, ['2up', '3up', '4up']);
  assert.equal(photo[0], '90 978 900 607');
  assert.equal(photo.length, 3);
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
    byId('startBtn').disabled = false;
    const context = vm.createContext({
      document: { getElementById: byId },
      fetch: async (path) => {
        assert.equal(path, url);
        return new Response(null, { status: 401 });
      },
      BoothDelivery: { pendingPrint: () => false },
      console: { warn: (error) => assert.fail(error) },
      handoffSection: fakeElement(), galleryViewer: fakeElement(), galleryStatus: fakeElement(),
      galleryRefresh: fakeElement(), galleryBoard: fakeElement(), galleryCount: fakeElement(),
      state: { activeTab }, EVENT: { slug: 'example' }, jobs,
    });
    for (const script of scripts) vm.runInContext(script, context);
    vm.runInContext("gallery.items = [{ id: 'old' }]; wallItems = [{ key: 'old' }];", context);
    await vm.runInContext(`deliveryOutbox = { jobs }; ${refresh}();`, context);
    assert.equal(vm.runInContext('gallery.items.length + wallItems.length', context), 0);
    assert.equal(byId('deliveryQueueBtn').hidden, false);
    assert.equal(byId('deliveryQueueBtn').textContent, 'Booth signed out');
    assert.equal(byId('boothSignInLink').hidden, false);
    assert.equal(byId('captureRejoin').hidden, false);
    assert.equal(byId('startBtn').disabled, false);
    assert.deepEqual([...jobs.values()], [queuedJob]);
  }
});

test('the signed-out notice clears once the booth session works again', async () => {
  const handoff = await fs.readFile(new URL('../public/js/handoff.js', import.meta.url), 'utf8');
  const elements = new Map();
  const byKey = (key) => elements.get(key) || elements.set(key, fakeElement()).get(key);
  const resumes = [];
  let signedIn = false;
  const context = vm.createContext({
    document: {
      getElementById: byKey, querySelector: byKey,
      addEventListener: (type, fn) => { if (type === 'visibilitychange') resumes.push(fn); },
    },
    window: { addEventListener() {} }, navigator: {},
    matchMedia: () => ({ addEventListener() {} }),
    EVENT: { slug: 'example' }, state: {}, handoffSection: fakeElement(),
    BoothDelivery: {
      Outbox: class { jobs = new Map(); init() {} retry() {} unblock() {} },
      transport: { json: async () => { if (!signedIn) throw Object.assign(new Error('signed out'), { status: 401 }); } },
      pendingPrint: () => false,
    },
  });
  vm.runInContext(handoff, context);
  await context.initDelivery();
  await new Promise(setImmediate);
  assert.equal(byKey('boothSignInLink').hidden, false);
  signedIn = true;
  resumes.forEach((fn) => fn());
  await new Promise(setImmediate);
  assert.equal(byKey('boothSignInLink').hidden, true);
  assert.equal(byKey('captureRejoin').hidden, true);
  assert.equal(byKey('deliveryQueueBtn').hidden, true);
});

test('the join page calls a link dead only when the server rejects it', async () => {
  const page = await fs.readFile(new URL('../server-pages/join.html', import.meta.url), 'utf8');
  const [, script] = page.match(/<script>([\s\S]*?)<\/script>/);
  for (const [hash, status, expected] of [
    ['', undefined, /scan the QR code again/],
    ['#token', 401, /doesn’t work/],
    ['#token', 429, /Couldn’t open the booth/],
    ['#token', undefined, /Couldn’t open the booth/],
  ]) {
    const message = fakeElement();
    const location = { hash, replace: () => assert.fail('must stay on the join page') };
    vm.runInContext(script, vm.createContext({
      URLSearchParams, location, history: { replaceState() {} },
      document: { getElementById: () => message }, window: { addEventListener() {} },
      fetch: async () => {
        assert.ok(hash, 'no token to check');
        if (!status) throw new TypeError('offline');
        return { status };
      },
    }));
    await new Promise(setImmediate);
    assert.match(message.textContent, expected, `${hash || 'no token'} ${status}`);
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
      matchMedia: () => ({ addEventListener() {} }),
      EVENT: { slug: 'example' }, state: {}, handoffSection: fakeElement(),
      BoothDelivery: {
        Outbox: class { init() {} unblock() {} },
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

test('the result screen offers phone saves again after the phone rotates', async () => {
  const handoff = await fs.readFile(new URL('../public/js/handoff.js', import.meta.url), 'utf8');
  const elements = new Map();
  const byKey = (key) => elements.get(key) || elements.set(key, fakeElement()).get(key);
  let viewport = { width: 1133, height: 700 };
  const rotations = [];
  const job = { key: 'guest-1', remoteId: 'remote01', sent: { strip: true }, errors: {}, blobs: {} };
  const context = vm.createContext({
    document: { getElementById: byKey, querySelector: byKey, addEventListener() {} },
    window: { addEventListener() {} }, navigator: {}, location: { origin: 'https://booth.test' },
    matchMedia: (query) => ({
      get matches() {
        return query.split(',').some((part) => {
          const [, side, px] = part.match(/max-(width|height): (\d+)px/);
          return viewport[side] <= Number(px);
        });
      },
      addEventListener: (type, fn) => rotations.push(fn),
    }),
    EVENT: { slug: 'example' }, state: { sessionToken: job.key, currentDelivery: job },
    handoffSection: fakeElement(), printer: {}, renderQr() {}, finishPrint() {}, scheduleAutoReset() {},
    BoothDelivery: {
      Outbox: class { jobs = new Map(); init() {} retry() { delete job.errors.strip; } unblock() {} },
      transport: { json: async () => {} },
      pendingPrint: () => false,
    },
  });
  for (const name of ['doneBtn', 'savedLocallyBtn', 'downloadBtn', 'downloadGifBtn', 'resultTitle',
    'handoffStatus', 'resultFallback', 'resultNote', 'encodingState', 'gifOutput']) context[name] = byKey(name);
  vm.runInContext(handoff, context);
  context.renderQr = () => {};
  await context.initDelivery();
  context.updateDeliveryResult(job);
  assert.equal(byKey('resultFallback').hidden, true);
  for (const [width, height] of [[390, 844], [844, 390]]) {
    viewport = { width, height };
    rotations.forEach((fn) => fn());
    assert.equal(byKey('resultFallback').hidden, false, `${width}x${height}`);
  }
  Object.assign(job, { durableStrip: true, sent: { strip: false }, errors: { strip: { status: 500 } } });
  context.updateDeliveryResult(job);
  viewport = { width: 390, height: 844 };
  rotations.forEach((fn) => fn());
  assert.equal(byKey('resultFallback').hidden, false, 'queued strip after rotating');
});

const boothPage = await fs.readFile(new URL('../public/booth.html', import.meta.url), 'utf8');
const [, headScript] = boothPage.match(/<script>([\s\S]*?)<\/script>/);

async function openBooth(share, local = new Map(), indexedDB, search = '', fonts) {
  const elements = new Map();
  const byKey = (key) => elements.get(key) || elements.set(key, fakeElement()).get(key);
  let tick = null;
  let starts = 0;
  let cameraStarts = 0;
  let event;
  const context = vm.createContext({
    URL, Blob, File, Date, Intl, console, TextEncoder, crypto: webcrypto,
    indexedDB,
    URLSearchParams,
    location: { search },
    Storage: class {
      getItem(key) { return local.get(key) ?? null; }
      setItem(key, value) { local.set(key, value); }
      removeItem(key) { local.delete(key); }
    },
    document: {
      fonts,
      body: fakeElement(),
      documentElement: fakeElement(),
      getElementById: byKey,
      querySelector: (query) => byKey(query === '.privacy-link' ? 'backLink' : query),
      querySelectorAll: (query) => (query === '.privacy-link' ? [byKey('backLink'), byKey('privacyLink')] : []),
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
    refreshStartBtn() {}, isCameraLive: () => false, initCameraLifecycle() {}, startCamera() { cameraStarts++; },
    preloadGifWorker() {}, photoRects: () => [],
    replayQueue: [], replayEncoding: false,
  });
  context.window = context;
  vm.runInContext('globalThis.localStorage = new Storage()', context);
  vm.runInContext(headScript, context);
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
    cameraStarts: () => cameraStarts,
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

test('try mode starts the camera and prints while its strip font is still downloading', async () => {
  const booth = await openBooth(undefined, new Map(), undefined, '?try', {
    ready: new Promise(() => {}), load: () => new Promise(() => {}),
  });
  assert.equal(booth.cameraStarts(), 1);
  booth.context.setTimeout = (fn) => fn();
  await booth.finish(false);
  assert.equal(booth.el('downloadBtn').disabled, false);
});

test('removing a saved session needs a second tap before the prompt expires', async () => {
  const booth = await finishedSession(undefined, false);
  await booth.el('doneBtn').click();
  const buttons = [];
  const create = booth.context.document.createElement;
  booth.context.document.createElement = (tag) => {
    const el = create(tag);
    if (tag === 'button') buttons.push(el);
    return el;
  };
  await booth.el('customiseBtn').click();
  booth.el('hostPasscode').value = 'fixture-pin';
  await booth.el('hostAuthForm').dispatch('submit');
  await new Promise(setImmediate);
  const remove = buttons.find(button => button.textContent === 'Remove');
  assert.ok(remove);
  let expire;
  booth.context.setTimeout = (fn) => { expire = fn; return 1; };
  await remove.click();
  assert.equal(booth.el('savedCountBadge').textContent, '1');
  assert.match(remove.textContent, /again.*strip/i);
  expire();
  assert.equal(remove.textContent, 'Remove');
  await remove.click();
  assert.equal(booth.el('savedCountBadge').textContent, '1');
  await remove.click();
  assert.equal(booth.el('savedCountBadge').textContent, '0');
});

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
  assert.equal(booth.el('hostAuthTry').hidden, false);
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
  assert.equal(booth.el('hostAuthTry').hidden, true);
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

test('header links are hidden while leaving would lose photos, a replay or an unsaved session', async () => {
  const hidden = (booth) => ['backLink', 'privacyLink'].map((id) => booth.el(id).hidden);
  for (const full of [false, true]) {
    const idb = fakeIndexedDB();
    const booth = await openBooth(undefined, new Map(), idb);
    booth.el('hostPasscode').value = booth.el('hostPasscodeConfirm').value = 'fixture-pin';
    await booth.el('hostAuthForm').dispatch('submit');
    vm.runInContext("state.photos = ['partial']", booth.context);
    booth.context.refreshStartBtn();
    assert.deepEqual(hidden(booth), [true, true]);
    vm.runInContext('state.photos = []', booth.context);
    idb.full = full;
    await booth.finish(false);
    booth.context.refreshStartBtn();
    assert.deepEqual(hidden(booth), [true, true]);
    await new Promise(setImmediate);
    assert.deepEqual(hidden(booth), [full, full]);
    booth.context.replayEncoding = true;
    booth.context.refreshStartBtn();
    assert.deepEqual(hidden(booth), [true, true]);
  }
});

test('Try offers on-device hosting only before capture and after Done', async () => {
  const booth = await openBooth(undefined, new Map(), undefined, '?try');
  const entry = booth.el('tryHostEntry');
  const hidden = () => ['backLink', 'privacyLink'].map((id) => booth.el(id).hidden);
  assert.equal(entry.hidden, false);
  vm.runInContext('state.isCapturing = true; setSessionFocus(true)', booth.context);
  assert.equal(entry.hidden, true);
  vm.runInContext('state.isCapturing = false', booth.context);
  vm.runInContext("state.photos = ['a', 'b', 'c']", booth.context);
  await booth.finish(false);
  await new Promise(setImmediate);
  assert.deepEqual(hidden(), [true, true]);
  assert.equal(entry.hidden, true);
  await booth.el('doneBtn').click();
  assert.deepEqual(hidden(), [false, false]);
  assert.equal(entry.hidden, false);
});

test('opening the on-device host from Try starts with no trial photos in saved sessions', async () => {
  const local = new Map();
  const idb = fakeIndexedDB();
  const trial = await openBooth(undefined, local, idb, '?try');
  await trial.finish(true);
  await trial.el('doneBtn').click();
  const host = await openBooth(undefined, local, idb);
  host.el('hostPasscode').value = host.el('hostPasscodeConfirm').value = 'fixture-pin';
  await host.el('hostAuthForm').dispatch('submit');
  await new Promise(setImmediate);
  assert.equal(host.el('savedCountBadge').textContent, '0');
  assert.match(host.el('savedSessionsSummary').textContent, /Recent sessions stay in this browser/);
});

function thumbNode() {
  const node = Object.assign(fakeElement(), { children: [], className: '', loads: [] });
  Object.defineProperty(node, 'src', {
    get: () => node.getAttribute('src') ?? undefined,
    set: (value) => { node.loads.push(value); node.setAttribute('src', value); },
  });
  node.appendChild = (child) => { child.parent = node; node.children.push(child); return child; };
  node.replaceChildren = () => { node.children = []; };
  node.remove = () => { node.parent.children = node.parent.children.filter((child) => child !== node); };
  node.querySelectorAll = (selector) => node.children.flatMap((child) => [
    ...(child.className === selector.slice(1) ? [child] : []), ...child.querySelectorAll(selector),
  ]);
  node.querySelector = (selector) => node.querySelectorAll(selector)[0] || null;
  return node;
}

async function artworkBooth(fetch, extra = {}) {
  const scripts = await Promise.all(['branding', 'main'].map(
    name => fs.readFile(new URL(`../public/js/${name}.js`, import.meta.url), 'utf8'),
  ));
  const context = vm.createContext({
    document: { body: fakeElement() },
    window: { addEventListener() {} },
    AbortController, setTimeout, clearTimeout,
    URL: { createObjectURL: (blob) => `blob:${blob.label}` },
    fetch,
    state: {},
    stylePicker: thumbNode(),
    findArtPack: () => null,
    startSession() {}, resetSession() {}, downloadGif() {}, initGallery() {}, refreshStartBtn() {},
    initCameraLifecycle() {}, startCamera() {}, preloadGifWorker() {},
    ...extra,
  });
  for (const id of [
    'inputTag', 'inputTitle', 'inputSubtitle', 'inputFooter', 'inputDate', 'frameStyle',
    'accentColor', 'accentHex', 'bgScrimToggle', 'logoUpload', 'bgUpload', 'fgUpload',
    'startBtn', 'resetBtn', 'downloadBtn', 'downloadGifBtn', 'doneBtn',
  ]) context[id] = fakeElement();
  vm.runInContext(scripts[0], context);
  vm.runInContext(scripts[1].replace(/^init\(\);$/m, ''), context);
  return context;
}

const artworkLayout = { W: 9, H: 16, SIDE_PAD: 0, HEADER_H: 1, PHOTO_H: 4, PHOTO_GAP: 0, FOOTER_H: 3 };
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const applyStubs = () => ({
  document: { body: fakeElement(), documentElement: fakeElement(), createElement: thumbNode }, slots: [], dots: [],
  syncPreview() {}, refreshStripResolutionWarning() {}, refreshStylePicker() {},
});

test('a signed-out party booth keeps the event art for every layout', async () => {
  let signedIn = true;
  const context = await artworkBooth(async (url) => (signedIn
    ? { ok: true, blob: async () => ({ label: url }) } : { ok: false, status: 401 }));
  const layout = artworkLayout;
  context.config = {
    layout, art: { bg: 'strip-bg.png' },
    styles: [
      { id: '3up', art: { fg: 'strip-fg.png' } },
      { id: '4up', art: { fg: 'art-fg-0.png' } },
      { id: 'pack', art: { bg: '/art-packs/a.svg', fg: null } },
    ],
  };
  await vm.runInContext('holdArtwork(normalizeEvent(config))', context);
  await settled();
  signedIn = false;
  Object.assign(context, applyStubs());
  const urls = context.config.styles.map((style) => {
    context.applyStyle(style);
    return [context.state.bgDataUrl, context.state.fgDataUrl];
  });
  assert.deepEqual(JSON.parse(JSON.stringify(urls)), [
    ['blob:/event/strip-bg.png', 'blob:/event/strip-fg.png'],
    ['blob:/event/strip-bg.png', 'blob:/event/art-fg-0.png'],
    ['/art-packs/a.svg', null],
  ]);
});

test('party booth startup waits only for the starting design and picks up the rest as it lands', async () => {
  const pending = new Map();
  const fetched = [];
  const local = { 'booth-style:party': '4up', 'booth-design:party:4up': 'd2' };
  const blob = (url) => ({ ok: true, blob: async () => ({ label: url }) });
  const context = await artworkBooth((url) => {
    fetched.push(url);
    return url.includes('start') ? Promise.resolve(blob(url)) : new Promise((resolve, reject) => pending.set(url, {
      land: () => resolve(blob(url)), fail: () => reject(new Error('dropped')),
    }));
  }, { localStorage: { getItem: (key) => local[key] ?? null, setItem(key, value) { local[key] = value; } } });
  const config = vm.runInContext('normalizeEvent', context)({
    slug: 'party', layout: artworkLayout,
    styles: [
      { id: '2up', art: { bg: 'two.png' } },
      { id: '4up', designs: [
        { id: 'd1', bg: 'one.png', fg: 'one-fg.png' },
        { id: 'd2', bg: 'start-bg.png', fg: 'start-fg.png' },
        { id: 'd3', bg: 'lost.png', fg: 'lost-fg.png' },
      ] },
    ],
  });
  await context.holdArtwork(config);
  const [two, four] = config.styles;
  assert.deepEqual([four.designs[1].bg, four.designs[1].fg], ['blob:/event/start-bg.png', 'blob:/event/start-fg.png']);
  assert.equal(two.art.bg, 'two.png');

  const previews = [];
  Object.assign(context, applyStubs(), { syncPreview: () => previews.push(context.state.bgDataUrl) });
  const thumbs = () => context.stylePicker.querySelectorAll('.design-choice').map((choice) => [
    choice.querySelector('.design-thumb-bg')?.style.backgroundImage,
    choice.querySelector('.design-thumb-fg')?.src,
  ]);
  context.applyStyle(four);
  assert.deepEqual(thumbs(), [
    [undefined, undefined],
    ['url(blob:/event/start-bg.png)', 'blob:/event/start-fg.png'],
    [undefined, undefined],
  ]);
  pending.get('/event/lost.png').fail();
  pending.get('/event/lost-fg.png').fail();
  await settled();
  pending.get('/event/one.png').land();
  pending.get('/event/one-fg.png').land();
  await settled();
  const landed = [
    ['url(blob:/event/one.png)', 'blob:/event/one-fg.png'],
    ['url(blob:/event/start-bg.png)', 'blob:/event/start-fg.png'],
    ['url(/event/lost.png)', '/event/lost-fg.png'],
  ];
  assert.deepEqual(thumbs(), landed);

  context.applyStyle(two);
  assert.equal(context.state.bgDataUrl, '/event/two.png');
  pending.get('/event/two.png').land();
  await settled();
  assert.equal(context.state.bgDataUrl, 'blob:/event/two.png');
  assert.equal(previews.at(-1), 'blob:/event/two.png');
  context.applyStyle(four);
  assert.deepEqual(thumbs(), landed);
  const lostOverlay = () => context.stylePicker.querySelectorAll('.design-thumb-fg').at(-1).loads;
  context.applyStyle(four);
  assert.deepEqual(lostOverlay(), ['/event/lost-fg.png']);
  assert.equal(new Set(fetched).size, fetched.length);
});

async function artworkPage(savedDesigns, cardIds) {
  const admin = await fs.readFile(new URL('../public/js/admin.js', import.meta.url), 'utf8');
  const elements = new Map();
  const byId = (id) => elements.get(id) || elements.set(id, fakeElement()).get(id);
  const rows = cardIds.flatMap((design) => ['bg', 'fg'].map((role) => {
    const parts = { input: Object.assign(fakeElement(), { files: [] }), button: fakeElement(), '.art-note': fakeElement() };
    return Object.assign(fakeElement(), { parts, dataset: { size: '2up', design, role }, querySelector: (q) => parts[q] });
  }));
  const fields = Object.fromEntries(['name', 'date', 'theme', 'accent', 'art', 'paperColor', 'frame', 'showName']
    .map((key) => [key, Object.assign(fakeElement(), { value: key === 'art' ? 'own' : '' })]));
  Object.assign(byId('eventSetup'), {
    elements: fields, action: '/admin/event', querySelector: () => fakeElement(),
    querySelectorAll: (q) => (q === '.art-row' ? rows : []),
  });
  byId('eventSetup').dataset.current = 'party';
  byId('setupData').textContent = JSON.stringify({ base: {}, artwork: { sizes: { '2up': savedDesigns } }, size: { W: 9, H: 16 } });
  byId('accentChoices').insertBefore = () => {};
  byId('colourStyles').children = [];
  byId('previewLayouts').children = [];
  const renderer = Object.assign(fakeElement(), {
    contentWindow: {
      prepareArtwork: async () => ({ type: 'image/png' }),
      renderStripPreview: () => new Promise(() => {}),
    },
    addEventListener: (_, loaded) => loaded(),
  });
  const writes = [];
  const context = vm.createContext({
    document: {
      getElementById: byId, createElement: (tag) => (tag === 'iframe' ? renderer : fakeElement()),
      body: fakeElement(), documentElement: fakeElement(), querySelectorAll: () => [],
    },
    PublicBooth: { PRESETS: [], ACCENT_SWATCHES: [] },
    FormData: class { *[Symbol.iterator]() { for (const [key, field] of Object.entries(fields)) yield [key, field.value]; } },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    createImageBitmap: async () => ({ width: 9, height: 16 }),
    URLSearchParams, setTimeout: () => {}, location: { search: '', replace() {} }, console,
    fetch: async (url, options) => {
      if (url.startsWith('/admin/artwork/') && options?.method) writes.push(`${options.method} ${url.split('/2up/')[1]}`);
      return { ok: true, json: async () => ({ slug: 'party', name: 'saved.png' }), blob: async () => ({}) };
    },
  });
  vm.runInContext(admin, context);
  const row = (design, role) => rows.find((r) => r.dataset.design === design && r.dataset.role === role);
  return {
    writes, row,
    async add(design, role) {
      row(design, role).parts.input.files = [{ name: 'layer.png' }];
      await row(design, role).parts.input.dispatch('change');
      await settled();
    },
    remove: (design, role) => row(design, role).parts.button.click(),
    save: () => byId('eventSetup').dispatch('submit'),
  };
}

test('a sole design may drop its background and keep the overlay, a second design may not', async () => {
  for (const [ids, restricted] of [[['d2'], false], [['d1', 'd2'], true]]) {
    const page = await artworkPage(ids.map((id) => ({ id, bg: `${id}-bg.png`, fg: `${id}-fg.png` })), ids);
    assert.equal(page.row('d2', 'bg').parts.button.hidden, restricted, ids.join('+'));
  }
});

test('swapping a design’s only layer uploads first, so the design keeps its place', async () => {
  const page = await artworkPage([{ id: 'd1', bg: 'one.png' }, { id: 'd2', bg: 'two.png', fg: 'two-fg.png' }], ['d1', 'd2']);
  await page.add('d1', 'fg');
  await page.remove('d1', 'bg');
  await page.remove('d2', 'fg');
  await page.save();
  assert.deepEqual(page.writes, ['DELETE d2/fg', 'PUT d1/fg', 'DELETE d1/bg']);
});

test('a swapped design is finished before another design is added beside it', async () => {
  const page = await artworkPage([{ id: 'd2', bg: 'two.png' }], ['d2', 'd3']);
  await page.add('d2', 'fg');
  await page.remove('d2', 'bg');
  await page.add('d3', 'bg');
  await page.save();
  assert.deepEqual(page.writes, ['PUT d2/fg', 'DELETE d2/bg', 'PUT d3/bg']);
});

async function adminFixture() {
  const admin = await fs.readFile(new URL('../public/js/admin.js', import.meta.url), 'utf8');
  const elements = new Map();
  const byId = (id) => elements.get(id) || elements.set(id, fakeElement()).get(id);
  const fields = Object.fromEntries(['name', 'date', 'theme', 'accent', 'art', 'paperColor', 'frame']
    .map((key) => [key, Object.assign(fakeElement(), { value: key === 'art' ? 'own' : '' })]));
  fields.showName = Object.assign(fakeElement(), { checked: true });
  const input = Object.assign(fakeElement(), { files: [], value: '' });
  const remove = fakeElement();
  const note = fakeElement();
  const row = Object.assign(fakeElement(), {
    dataset: { size: 'all', role: 'bg' },
    querySelector: (query) => ({ input, button: remove, '.art-note': note })[query],
  });
  const form = byId('eventSetup');
  Object.assign(form, { elements: fields, action: '/admin/event', querySelector: () => fakeElement(), querySelectorAll: () => [row] });
  form.dataset.current = 'party';
  for (const id of ['eventAccess', 'eventName', 'eventRecords']) byId(id).hidden = false;
  byId('setupStatus').scrollIntoView = () => {};
  byId('setupReauth').scrollIntoView = () => {};
  byId('setupData').textContent = JSON.stringify({ base: {}, baseSlug: 'example', artwork: { bg: 'art-bg-1.png' }, size: { W: 9, H: 16 } });
  byId('accentChoices').insertBefore = () => {};
  byId('colourStyles').children = [];
  byId('templateButtons').children = [fakeElement()];
  byId('previewLayouts').children = [];
  const switchForm = byId('switchEvent');
  switchForm.elements = { target: { value: 'garden' } };
  const submitButton = fakeElement();
  const drawn = [];
  const downloads = [];
  const revoked = [];
  const renderer = Object.assign(fakeElement(), {
    contentWindow: {
      renderStripPreview: async ({ settings }) => {
        drawn.push(settings.artwork.bg);
        return { jpg: {}, styleId: 'a', styles: [{ id: 'a' }] };
      },
      prepareArtwork: async () => ({ type: 'image/png' }),
    },
  });
  renderer.addEventListener = (_, loaded) => loaded();
  let copies = 0;
  const context = vm.createContext({
    document: {
      title: 'Admin — Party',
      getElementById: byId,
      documentElement: fakeElement(),
      body: fakeElement(),
      createElement: (tag) => (tag === 'iframe' ? renderer : fakeElement()),
      querySelectorAll: () => [submitButton, input, byId('newEvent'), byId('setupCheckSignIn'), byId('setupRetry')],
    },
    PublicBooth: { PRESETS: [], ACCENT_SWATCHES: [] },
    FormData: class { *[Symbol.iterator]() { for (const [key, field] of Object.entries(fields)) yield [key, field.value]; } },
    URL: { createObjectURL: () => `blob:${++copies}`, revokeObjectURL: (url) => revoked.push(url) },
    URLSearchParams,
    createImageBitmap: async () => ({ width: 9, height: 16 }),
    location: { search: '', replace() {} },
    console,
    fetch: async (url, options) => {
      if (url === '/admin/event') return { ok: true, json: async () => ({ slug: 'party' }) };
      if (options?.method === 'PUT') return { ok: true, json: async () => ({ name: 'art-bg-2.png' }) };
      downloads.push(url);
      return { ok: true, blob: async () => ({}) };
    },
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const edit = async () => { await form.dispatch('input', { target: {} }); await settle(); };

  return { admin, context, byId, form, fields, renderer, input, switchForm, submitButton, settle, edit, downloads, drawn, revoked };
}

const LIGHT_PRESET = { id: 'paper', theme: 'light', accent: '#123456', paperColor: '#ffffff', frame: 'minimal' };

test('a colour style changes the strip settings and leaves the page and booth theme alone', async () => {
  const { admin, context, byId, fields, settle } = await adminFixture();
  context.PublicBooth.PRESETS.push({ ...LIGHT_PRESET, theme: 'dark' });
  fields.theme.value = 'light';
  const styles = byId('colourStyles');
  styles.append = (button) => styles.children.push(button);
  const written = [];
  context.document.documentElement.style.setProperty = (name) => written.push(name);
  vm.runInContext(admin, context);
  const [button] = styles.children;
  await button.dispatch('click');
  await settle();
  assert.equal(fields.accent.value, LIGHT_PRESET.accent);
  assert.equal(fields.theme.value, 'light');
  assert.equal(context.document.documentElement.dataset.theme, undefined);
  assert.deepEqual(written, []);
});

test('a new event starts dark with the name printed, and Cancel restores the form', async () => {
  const { admin, context, byId, form, fields, settle } = await adminFixture();
  form.dataset.organiser = '';
  context.PublicBooth.PRESETS.push(LIGHT_PRESET);
  fields.theme.value = 'light';
  vm.runInContext(admin, context);
  fields.showName.checked = false;
  await fields.showName.dispatch('input');
  await byId('newEvent').click();
  await settle();
  assert.equal(fields.theme.value, 'dark');
  assert.equal(fields.showName.checked, true);
  for (const id of ['eventName', 'eventRecords', 'eventAccess']) assert.equal(byId(id).hidden, true, id);
  await byId('newEvent').click();
  await settle();
  assert.equal(fields.theme.value, 'light');
  assert.equal(fields.showName.checked, false);
  for (const id of ['eventName', 'eventRecords', 'eventAccess']) assert.equal(byId(id).hidden, false, id);
});

test('a signed-out save keeps the draft and offers retry only for the original account and event', async () => {
  const { admin, context, byId, form, fields, input } = await adminFixture();
  form.dataset.account = 'original';
  form.reportValidity = () => true;
  byId('setupReauth').scrollIntoView = () => {};
  const navigations = [];
  context.location.assign = (url) => navigations.push(url);
  let session, attempts = 0;
  const original = context.fetch;
  context.fetch = async (url, options) => {
    if (url !== '/admin/event') return original(url, options);
    if (!options) return session
      ? new Response(JSON.stringify(session)) : new Response(null, { status: 401 });
    attempts++;
    if (attempts === 1) return new Response(null, { status: 401 });
    assert.equal(JSON.parse(options.body).account, 'original');
    assert.equal(JSON.parse(options.body).name, 'Unpublished party');
    assert.equal(JSON.parse(options.body).current, 'party');
    return new Response(JSON.stringify({ slug: 'party' }));
  };
  vm.runInContext(admin, context);
  fields.name.value = 'Unpublished party';
  input.files = [{ name: 'draft.png' }];
  await input.dispatch('change');
  await form.dispatch('submit');
  assert.deepEqual(navigations, []);
  assert.equal(fields.name.value, 'Unpublished party');
  assert.match(byId('setupStatus').textContent, /changes haven’t been saved/i);
  assert.equal(byId('setupReauth').hidden, false);
  assert.ok(!byId('setupCheckSignIn').disabled);
  const retry = byId('setupRetry');
  for (session of [undefined, { account: 'other', current: 'party' }, { account: 'original', current: 'elsewhere' }]) {
    await byId('setupCheckSignIn').click();
    assert.equal(retry.hidden, true);
  }
  await form.dispatch('submit');
  assert.equal(attempts, 1);
  session = { account: 'original', current: 'party' };
  await byId('setupCheckSignIn').click();
  assert.equal(retry.hidden, false);
  assert.ok(!retry.disabled);
  await retry.click();
  assert.equal(attempts, 2);
  assert.match(byId('setupStatus').textContent, /Saving/);
});

test('a save refused for another account or event keeps the draft and can be retried', async () => {
  for (const [action, stale, expected] of [
    ['edit', 'account', /changes haven’t been saved/i],
    ['edit', 'event', /different event is now open.*weren’t saved to it/i],
    ['create', 'event', /different event is now open.*may already have been created.*saved events/i],
  ]) {
    const { admin, context, byId, form, fields } = await adminFixture();
    context.PublicBooth.PRESETS.push(LIGHT_PRESET);
    form.dataset.account = 'original';
    form.reportValidity = () => true;
    byId('setupReauth').scrollIntoView = () => {};
    let session, attempts = 0;
    const original = context.fetch;
    context.fetch = async (url, options) => {
      if (url !== '/admin/event') return original(url, options);
      if (!options) return new Response(JSON.stringify(session));
      attempts++;
      return new Response(JSON.stringify({ stale, error: 'Refused.' }), { status: 409 });
    };
    vm.runInContext(admin, context);
    if (action === 'create') await byId('newEvent').click();
    fields.name.value = 'Unpublished party';
    await form.dispatch('submit');
    const status = byId('setupStatus');
    const retry = byId('setupRetry');
    assert.match(status.textContent, expected);
    assert.equal(byId('setupReauth').hidden, false);
    assert.equal(retry.hidden, true);
    assert.equal(fields.name.value, 'Unpublished party');
    session = { account: 'original', current: 'elsewhere' };
    await byId('setupCheckSignIn').click();
    assert.equal(retry.hidden, true);
    assert.match(status.textContent, action === 'create' ? /may already have been created/i : /different event is now open/i);
    session = { account: 'original', current: 'party' };
    await byId('setupCheckSignIn').click();
    assert.equal(retry.hidden, false);
    if (action === 'create') assert.match(status.textContent, /check saved events.*created twice/i);
    assert.equal(attempts, 1);
  }
});

test('a signed-out resubmit after an unconfirmed create does not say it failed', async () => {
  const { admin, context, byId, form, fields } = await adminFixture();
  context.PublicBooth.PRESETS.push(LIGHT_PRESET);
  let attempts = 0;
  const original = context.fetch;
  context.fetch = async (url, options) => {
    if (url !== '/admin/event') return original(url, options);
    if (++attempts === 1) throw new Error('Connection lost.');
    return new Response(null, { status: 401 });
  };
  vm.runInContext(admin, context);
  await byId('newEvent').click();
  fields.name.value = 'Garden';
  await form.dispatch('submit');
  await form.dispatch('submit');
  const status = byId('setupStatus').textContent;
  assert.match(status, /may already have been created/i);
  assert.doesNotMatch(status, /haven’t been saved/i);
});

test('a booth sign-in address without a host is completed from the page’s origin', async () => {
  for (const [shown, expected] of [
    ['/booth/login', 'http://booth.local:8000/booth/login'],
    ['https://booth.example/booth/login', 'https://booth.example/booth/login'],
  ]) {
    const { admin, context, byId } = await adminFixture();
    Object.assign(byId('boothLogin'), { textContent: shown, href: 'http://booth.local:8000/booth/login' });
    vm.runInContext(admin, context);
    assert.equal(byId('boothLogin').textContent, expected);
  }
});

test('signing out from setup needs a second tap only while changes are unsaved', async () => {
  const { admin, context, byId, fields, input } = await adminFixture();
  context.PublicBooth.PRESETS.push(LIGHT_PRESET);
  let expire;
  context.setTimeout = (fn) => { expire = fn; return 1; };
  context.clearTimeout = () => {};
  byId('signOutButton').textContent = 'Sign out of event setup';
  byId('signOutNote').textContent = 'The booth stays signed in.';
  vm.runInContext(admin, context);
  const signsOut = async () => {
    let stopped = false;
    await byId('signOut').dispatch('submit', { preventDefault() { stopped = true; } });
    return !stopped;
  };
  assert.equal(await signsOut(), true);

  fields.name.value = 'Unsaved party';
  assert.equal(await signsOut(), false);
  assert.match(byId('signOutNote').textContent, /aren’t saved/i);
  assert.match(byId('signOutButton').textContent, /tap again/i);
  assert.equal(fields.name.value, 'Unsaved party');
  expire();
  assert.equal(byId('signOutButton').textContent, 'Sign out of event setup');
  assert.equal(byId('signOutNote').textContent, 'The booth stays signed in.');
  assert.equal(await signsOut(), false);
  assert.equal(await signsOut(), true);
  expire();

  fields.name.value = '';
  await byId('newEvent').click();
  assert.equal(await signsOut(), true);
  fields.name.value = 'Garden';
  assert.equal(await signsOut(), false);
  expire();
  await byId('newEvent').click();
  assert.equal(await signsOut(), true);

  input.files = [{ name: 'draft.png' }];
  await input.dispatch('change');
  assert.equal(await signsOut(), false);
});

test('the saved message clears on the first edit', async () => {
  const { admin, context, byId, edit } = await adminFixture();
  context.location.search = '?saved=edit';
  context.history = { replaceState() {} };
  vm.runInContext(admin, context);
  assert.match(byId('savedStatus').textContent, /changes saved/i);
  await edit();
  assert.equal(byId('savedStatus').textContent, '');
});

test('an overlay locks the name switch off without changing the saved choice', async () => {
  const { admin, context, byId, form, fields, renderer, settle, edit } = await adminFixture();
  let overlayHasName = true;
  renderer.contentWindow.renderStripPreview = async () => ({ jpg: {}, styleId: 'a', overlayHasName, styles: [{ id: 'a' }] });
  const posted = [];
  const fetch = context.fetch;
  context.fetch = async (url, options) => {
    if (url === '/admin/event') posted.push(JSON.parse(options.body));
    return fetch(url, options);
  };
  byId('showNameNote').textContent = 'help';
  vm.runInContext(admin, context);
  await settle();
  assert.equal(fields.showName.disabled, true);
  assert.equal(fields.showName.checked, false);
  assert.match(byId('showNameNote').textContent, /overlay/);
  await form.dispatch('submit', { preventDefault() {} });
  await settle();
  assert.strictEqual(posted[0].showName, true);
  overlayHasName = false;
  await edit();
  assert.equal(fields.showName.disabled, false);
  assert.equal(fields.showName.checked, true);
  assert.equal(byId('showNameNote').textContent, 'help');
});

test('an overlay locking the name switch is not an unsaved change', async () => {
  const { admin, context, byId, fields, renderer, settle } = await adminFixture();
  // Like the browser's FormData, leave out a disabled or unticked box.
  context.FormData = class {
    *[Symbol.iterator]() {
      // The form's own order: the switch sits before the accent.
      for (const key of ['name', 'date', 'theme', 'showName', 'accent', 'art', 'paperColor', 'frame']) {
        const field = fields[key];
        if (key !== 'showName') yield [key, field.value];
        else if (field.checked && !field.disabled) yield [key, 'on'];
      }
    }
  };
  renderer.contentWindow.renderStripPreview = async () => ({ jpg: {}, styleId: 'a', overlayHasName: true, styles: [{ id: 'a' }] });
  vm.runInContext(admin, context);
  await settle();
  assert.equal(fields.showName.disabled, true);
  let asked = false;
  await byId('signOut').dispatch('submit', { preventDefault() { asked = true; } });
  assert.equal(asked, false);
});

test('the setup preview downloads each saved image once and again only after it is replaced', async () => {
  const { admin, context, form, input, settle, edit, downloads, drawn, revoked } = await adminFixture();
  vm.runInContext(admin, context);
  await settle();
  await edit();
  await edit();
  assert.deepEqual(downloads, ['/admin/artwork/party/art-bg-1.png']);
  const [first] = drawn;
  assert.match(first, /^blob:/);
  assert.ok(drawn.length >= 3 && drawn.every((url) => url === first));

  input.files = [{ name: 'new.png' }];
  await input.dispatch('change');
  await form.dispatch('submit');
  assert.ok(revoked.includes(first));
  await edit();
  await edit();
  assert.deepEqual(downloads, ['/admin/artwork/party/art-bg-1.png', '/admin/artwork/party/art-bg-2.png']);
  assert.match(drawn.at(-1), /^blob:/);
  assert.notEqual(drawn.at(-1), first);
});

test('when artwork upload fails after creation, sharing and retry both use the new event', async () => {
  const { admin, context, byId, form, input, settle } = await adminFixture();
  const first = 'https://example.test/e#first';
  const second = { slug: 'garden', name: 'Garden', link: 'https://example.test/e#second', code: '2222-3333-4444' };
  const posts = [], uploads = [], copied = [];
  form.dataset.organiser = '';
  byId('eventLink').value = first;
  byId('eventName').textContent = 'Party';
  context.PublicBooth.PRESETS.push({ id: 'paper', theme: 'light', accent: '#123456', paperColor: '#ffffff', frame: 'minimal' });
  context.QRCode = function (node, options) { node.encoded = options.text; };
  context.QRCode.CorrectLevel = { M: 0 };
  context.navigator = { clipboard: { writeText: async text => copied.push(text) } };
  context.confirm = () => true;
  const original = context.fetch;
  let finishCreate;
  context.fetch = async (url, options) => {
    if (url === '/admin/event') {
      const { action, current } = JSON.parse(options.body);
      posts.push([action, current]);
      if (action === 'create') await new Promise(resolve => { finishCreate = resolve; });
      if (action === 'replaceLink') return { ok: false, status: 409, json: async () => ({ error: 'Busy.' }) };
      return { ok: true, json: async () => second };
    }
    if (options?.method === 'PUT') {
      uploads.push(url);
      if (uploads.length === 1) return { ok: false, json: async () => ({ error: 'Storage full.' }) };
    }
    return original(url, options);
  };
  vm.runInContext(admin, context);
  vm.runInContext(await fs.readFile(new URL('../public/js/event-link.js', import.meta.url), 'utf8'), context);
  await settle();
  assert.equal(byId('eventQr').encoded, first);
  await byId('newEvent').click();
  form.elements.name.value = second.name;
  input.files = [{ name: 'new.png' }];
  await input.dispatch('change');
  const saving = form.dispatch('submit');
  const hiddenDuringSave = byId('eventAccess').hidden;
  await byId('copyLink').click();
  await byId('replaceLink').click();
  finishCreate();
  await saving;
  await byId('copyLink').click();
  assert.deepEqual(copied, [second.link]);
  assert.equal(hiddenDuringSave, true);
  assert.equal(byId('eventAccess').hidden, false);
  assert.equal(byId('eventQr').encoded, second.link);
  assert.equal(byId('eventLink').value, second.link);
  assert.equal(byId('eventName').textContent, second.name);
  assert.equal(byId('boothName').textContent, second.name);
  assert.equal(byId('eventRecords').hidden, true);
  assert.equal(byId('boothCode').textContent, second.code);
  assert.match(byId('setupStatus').textContent, /created.*artwork.*retry/i);
  await byId('replaceLink').click();
  assert.equal(byId('eventRecords').hidden, true);
  await form.dispatch('submit');
  assert.deepEqual(posts, [['create', 'party'], ['replaceLink', 'garden'], ['edit', 'garden']]);
  assert.deepEqual(uploads, ['/admin/artwork/garden/bg', '/admin/artwork/garden/bg']);
});

for (const action of ['switch', 'replaceLink']) {
  test(`event setup action ${action} locks the page through navigation`, async () => {
    const { admin, context, byId, form, switchForm, submitButton } = await adminFixture();
    const posts = [], navigation = [];
    const fetch = context.fetch;
    let finish;
    form.dataset.organiser = '';
    context.confirm = () => true;
    context.location.replace = (url) => navigation.push(url);
    context.fetch = async (url, options) => {
      if (url !== '/admin/event') return fetch(url, options);
      const data = JSON.parse(options.body);
      posts.push(data);
      if (data.action === action) await new Promise(resolve => { finish = resolve; });
      return { ok: true, json: async () => action === 'switch'
        ? { slug: 'garden', name: 'Garden' }
        : { slug: 'party', name: 'Party', link: 'https://example.test/e#new' } };
    };
    vm.runInContext(admin, context);
    const saving = action === 'switch'
      ? switchForm.dispatch('submit', { target: switchForm })
      : byId('replaceLink').click();
    assert.equal(submitButton.disabled, true);
    assert.equal(byId('eventAccess').hidden, true);
    await form.dispatch('submit');
    finish();
    await saving;
    assert.deepEqual(navigation, ['/admin?saved=' + action]);
    assert.equal(submitButton.disabled, true);
    assert.equal(form.dataset.current, 'party');
    for (const id of ['eventName', 'eventRecords', 'eventAccess']) assert.equal(byId(id).hidden, true);
    await form.dispatch('submit');
    assert.deepEqual(posts, [action === 'switch'
      ? { action, current: 'party', target: 'garden' }
      : { action, current: 'party' }]);
  });
}

for (const [label, status, stale, restore] of [
  ['invalid', 400, false, true],
  ['forbidden', 403, false, true],
  ['busy', 409, false, true],
  ['oversized', 413, false, true],
  ['unsupported', 415, false, true],
  ['stale', 409, 'event', false],
]) {
  test(`event setup after ${label}: previous controls stay hidden during creation`, async () => {
    const { admin, context, byId, form, submitButton } = await adminFixture();
    const fetch = context.fetch;
    form.dataset.organiser = '';
    form.elements.name.value = 'Party';
    context.PublicBooth.PRESETS.push({ id: 'paper', theme: 'light', accent: '#123456', paperColor: '#ffffff', frame: 'minimal' });
    let posted;
    context.fetch = async (url, options) => {
      if (url !== '/admin/event') return fetch(url, options);
      posted = JSON.parse(options.body);
      return { ok: false, status, json: async () => ({ error: 'Save failed.', ...(stale && { stale }) }) };
    };
    vm.runInContext(admin, context);
    await byId('newEvent').click();
    form.elements.name.value = 'Garden';
    await form.dispatch('submit');
    assert.equal(posted.action, 'create');
    assert.equal(posted.current, 'party');
    assert.equal(byId('eventRecords').hidden, true);
    assert.equal(byId('eventAccess').hidden, true);
    assert.equal(byId('eventName').hidden, true);
    assert.equal(submitButton.disabled, !restore);
    if (restore) {
      await byId('newEvent').click();
      assert.equal(form.elements.name.value, 'Party');
      assert.equal(byId('eventAccess').hidden, false);
    }
  });
}

test('Cancel after an unconfirmed create asks the server which event to show', async () => {
  const { admin, context, byId, form, fields } = await adminFixture();
  form.dataset.organiser = '';
  context.PublicBooth.PRESETS.push(LIGHT_PRESET);
  const navigations = [];
  context.location.replace = (url) => navigations.push(url);
  const original = context.fetch;
  context.fetch = async (url, options) => {
    if (url !== '/admin/event') return original(url, options);
    throw new Error('Connection lost.');
  };
  vm.runInContext(admin, context);
  await byId('newEvent').click();
  fields.name.value = 'Garden';
  await form.dispatch('submit');
  await byId('newEvent').click();
  assert.deepEqual(navigations, ['/admin']);
  for (const id of ['eventName', 'eventRecords', 'eventAccess']) assert.equal(byId(id).hidden, true, id);
});

for (const failure of ['lost response', 'server failure']) {
  test(`event setup retries after a ${failure} with the same draft and artwork`, async () => {
    const { admin, context, byId, form, input, submitButton, settle } = await adminFixture();
    const fetch = context.fetch;
    const posts = [], uploads = [], navigation = [];
    const setupStatus = byId('setupStatus');
    const bitmap = context.createImageBitmap;
    let failRead, retryProgress;
    context.createImageBitmap = (file) => file.name === 'unreadable.png'
      ? new Promise((_, reject) => { failRead = reject; })
      : bitmap(file);
    form.dataset.organiser = '';
    context.PublicBooth.PRESETS.push({ id: 'paper', theme: 'light', accent: '#123456', paperColor: '#ffffff', frame: 'minimal' });
    context.location.replace = (url) => navigation.push(url);
    context.fetch = async (url, options) => {
      if (url === '/admin/event') {
        posts.push(JSON.parse(options.body));
        if (posts.length === 1) {
          if (failure === 'lost response') throw new Error('Connection lost.');
          return { ok: false, status: 500, json: async () => ({ error: 'Server error.' }) };
        }
        if (posts.length === 2) {
          retryProgress = setupStatus.textContent;
          return { ok: false, status: 409, json: async () => ({ error: 'Busy.' }) };
        }
        return { ok: true, json: async () => ({ slug: 'garden' }) };
      }
      if (options?.method === 'PUT') uploads.push([url, options.body.type]);
      return fetch(url, options);
    };
    vm.runInContext(admin, context);
    await byId('newEvent').click();
    form.elements.name.value = 'Garden';
    input.files = [{ name: 'garden.png' }];
    await input.dispatch('change');
    await form.dispatch('submit');
    assert.equal(submitButton.disabled, false);
    assert.match(setupStatus.textContent, /try again.*reload/i);
    await form.dispatch('input', { target: form.elements.name });
    assert.match(setupStatus.textContent, /reload/i);
    input.files = [{ name: 'unreadable.png' }];
    const reading = input.dispatch('change');
    await settle();
    await form.dispatch('submit');
    assert.equal(posts.length, 1);
    assert.match(setupStatus.textContent, /still reading.*reload/i);
    failRead(new Error('Cannot read image.'));
    await reading;
    assert.match(setupStatus.textContent, /reload/i);
    await form.dispatch('submit');
    assert.equal(submitButton.disabled, false);
    assert.match(retryProgress, /saving.*reload/i);
    assert.match(setupStatus.textContent, /busy.*reload/i);
    await form.dispatch('input', { target: form.elements.name });
    assert.match(setupStatus.textContent, /busy.*reload/i);
    for (const id of ['eventName', 'eventRecords', 'eventAccess']) assert.equal(byId(id).hidden, true);
    assert.equal(context.document.title, 'Admin');
    await form.dispatch('submit');
    assert.deepEqual(posts.map(({ action, current, name }) => [action, current, name]), [
      ['create', 'party', 'Garden'], ['create', 'party', 'Garden'], ['create', 'party', 'Garden'],
    ]);
    assert.deepEqual(uploads, [['/admin/artwork/garden/bg', 'image/png']]);
    assert.deepEqual(navigation, ['/admin?saved=create']);
    assert.equal(submitButton.disabled, true);
  });
}

for (const [label, code, error, stale] of [
  ['busy', 409, 'Another change is saving. Try again in a moment.', false],
  ['stale', 409, 'Your events changed. Reload this page.', 'event'],
  ['server failure', 500, 'Server error.', false],
  ['lost response', null, '', false],
]) {
  test(`Replace link shows progress and reports a ${label} outcome in view`, async () => {
    const { admin, context, byId, form, submitButton } = await adminFixture();
    const fetch = context.fetch;
    const setupStatus = byId('setupStatus');
    const linkStatus = byId('linkStatus');
    const scrolled = [];
    let focused = false;
    byId('replaceLink').focus = () => { focused = true; };
    setupStatus.scrollIntoView = () => scrolled.push(setupStatus.textContent);
    form.dataset.organiser = '';
    context.confirm = () => true;
    let finish;
    context.fetch = async (url, options) => {
      if (url !== '/admin/event') return fetch(url, options);
      await new Promise(resolve => { finish = resolve; });
      if (code === null) throw new Error('Connection lost.');
      return { ok: false, status: code, json: async () => ({ error, stale }) };
    };
    vm.runInContext(admin, context);
    const saving = byId('replaceLink').click();
    assert.equal(byId('eventAccess').hidden, true);
    finish();
    await saving;
    assert.match(scrolled[0], /replacing.*link/i);
    if (label === 'busy') {
      assert.equal(byId('eventAccess').hidden, false);
      assert.equal(linkStatus.textContent, `Link wasn’t replaced. ${error}`);
      assert.equal(focused, true);
      assert.equal(submitButton.disabled, false);
    } else {
      assert.equal(byId('eventAccess').hidden, true);
      assert.match(stale ? setupStatus.textContent : scrolled.at(-1), stale ? /different event/i : /reload/i);
      assert.equal(submitButton.disabled, Boolean(stale));
      await form.dispatch('input', { target: form.elements.name });
      assert.match(setupStatus.textContent, stale ? /different event/i : /reload/i);
    }
  });
}

test('Replace link confirms success beside the refreshed link', async () => {
  const { admin, context, byId, form } = await adminFixture();
  form.dataset.organiser = '';
  context.location.search = '?saved=replaceLink';
  context.history = { replaceState() {} };
  vm.runInContext(admin, context);
  assert.equal(byId('eventAccess').hidden, false);
  assert.match(byId('linkStatus').textContent, /link replaced/i);
});

test('setup groups track per-size fallback, switch preview and demo, and decide overlay name locking per size', async () => {
  const { eventConfig } = await import('../public/js/event-config.js');
  const [admin, branding] = await Promise.all(['admin', 'branding'].map((name) =>
    fs.readFile(new URL(`../public/js/${name}.js`, import.meta.url), 'utf8'),
  ));
  const base = JSON.parse(await fs.readFile(new URL('../events/example/config.json', import.meta.url), 'utf8'));
  const elements = new Map();
  const byId = (id) => elements.get(id) || elements.set(id, fakeElement()).get(id);
  const fields = Object.fromEntries(['name', 'date', 'theme', 'accent', 'art', 'paperColor', 'frame']
    .map((key) => [key, Object.assign(fakeElement(), { value: key === 'art' ? 'paper' : key === 'accent' || key === 'paperColor' ? '#ffffff' : 'minimal' })]));
  fields.name.value = 'Summer Night';
  fields.date.value = '2027-07-04';
  fields.theme.value = 'dark';
  fields.showName = Object.assign(fakeElement(), { checked: true });

  const rows = [];
  const groups = [];
  const templates = [];
  for (const [sizeId, tag] of [['2up', 'DIV'], ['3up', 'DIV'], ['4up', 'DIV'], ['all', 'DETAILS']]) {
    const using = fakeElement();
    const tpl = Object.assign(fakeElement(), { dataset: { template: sizeId === 'all' ? '' : sizeId } });
    templates.push(tpl);
    const groupRows = ['bg', 'fg'].map((role) => {
      const input = Object.assign(fakeElement(), { files: [], value: '' });
      const remove = fakeElement();
      const note = fakeElement();
      const row = Object.assign(fakeElement(), {
        dataset: { size: sizeId, role, ...(sizeId === 'all' ? {} : { design: 'd1' }) },
        querySelector: (q) => ({ input, button: remove, '.art-note': note })[q],
      });
      rows.push(row);
      return row;
    });
    const group = Object.assign(fakeElement(), {
      tagName: tag,
      open: false,
      dataset: { size: sizeId },
      rows: groupRows,
      using,
      querySelector: (q) => (q === '.art-using' ? using : null),
    });
    groups.push(group);
  }

  const form = byId('eventSetup');
  Object.assign(form, {
    elements: fields,
    action: '/admin/event',
    querySelector: () => fakeElement(),
    querySelectorAll: (q) => ({ '.art-row': rows, '.art-group': groups, '.art-template': templates })[q] || [],
  });
  form.dataset.current = 'party';
  byId('showNameNote').textContent = 'Default name help';
  byId('setupData').textContent = JSON.stringify({ base, baseSlug: 'example', artwork: {}, size: { W: 1080, H: 1920 } });
  byId('accentChoices').insertBefore = () => {};
  byId('colourStyles').children = [];
  byId('previewLayouts').children = [];
  byId('previewLayouts').append = (btn) => byId('previewLayouts').children.push(btn);
  for (const id of ['demoBg', 'demoPhotos', 'demoFg', 'demoStrip', 'artDemoSize']) byId(id);

  const normalizeCtx = vm.createContext({ console, document: { body: fakeElement() } });
  for (const id of [
    'inputTag', 'inputTitle', 'inputSubtitle', 'inputFooter', 'inputDate', 'frameStyle',
    'accentColor', 'accentHex', 'bgScrimToggle', 'logoUpload', 'bgUpload', 'fgUpload',
  ]) normalizeCtx[id] = fakeElement();
  vm.runInContext(artPacks, normalizeCtx);
  vm.runInContext(branding, normalizeCtx);

  const guides = [];
  const demos = [];
  const previews = [];
  const renderer = Object.assign(fakeElement(), {
    contentWindow: {
      prepareArtwork: async () => ({ type: 'image/png' }),
      renderArtworkGuide: async (_input, styleId) => { guides.push(styleId); return {}; },
      renderArtworkDemo: async (_base, styleId) => {
        demos.push(styleId);
        return { styleId, bg: {}, photos: {}, fg: {}, strip: {} };
      },
      renderStripPreview: async (input, styleId) => {
        const normalized = normalizeCtx.normalizeEvent(eventConfig(input.base, input.baseSlug, input.settings));
        const style = normalized.styles.find((s) => s.id === styleId) || normalized.styles[1];
        const overlayHasName = Boolean(style.art.fg && !style.art.preset);
        previews.push({ styleId: style.id, bg: style.art.bg || null, fg: style.art.fg || null, overlayHasName });
        return {
          jpg: {},
          styleId: style.id,
          overlayHasName,
          styles: normalized.styles.map((s) => ({ id: s.id, label: s.label })),
        };
      },
    },
  });
  renderer.addEventListener = (_, loaded) => loaded();
  let blobId = 0;
  const uploads = [];
  const context = vm.createContext({
    document: {
      title: 'Admin — Summer Night',
      getElementById: byId,
      documentElement: fakeElement(),
      body: fakeElement(),
      createElement: (tag) => (tag === 'iframe' ? renderer : fakeElement()),
      querySelectorAll: () => [],
    },
    PublicBooth: { PRESETS: [], ACCENT_SWATCHES: [] },
    FormData: class { *[Symbol.iterator]() { for (const [k, f] of Object.entries(fields)) yield [k, f.value]; } },
    URL: { createObjectURL: () => `blob:${++blobId}`, revokeObjectURL() {} },
    URLSearchParams,
    setTimeout: () => {},
    createImageBitmap: async () => ({ width: 1080, height: 1920 }),
    location: { search: '', replace() {} },
    console,
    fetch: async (url, options) => {
      if (url === '/admin/event') return { ok: true, json: async () => ({ slug: 'party' }) };
      if (options?.method === 'PUT') {
        uploads.push(url);
        return { ok: true, json: async () => ({ name: `saved-${uploads.length}.png` }) };
      }
      return { ok: true, blob: async () => ({}) };
    },
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  vm.runInContext(admin, context);
  await settle();

  const groupOf = (id) => groups.find((g) => g.dataset.size === id);
  assert.deepEqual(['2up', '3up', '4up'].map((id) => groupOf(id).using.textContent), [
    'Using plain paper', 'Using plain paper', 'Using plain paper',
  ]);
  assert.equal(groupOf('all').using.textContent, 'None');
  assert.equal(previews.at(-1).styleId, '3up');
  assert.deepEqual(demos, ['3up']);
  assert.equal(byId('artDemoSize').textContent, '3 photos · 1080 × 1920 px');

  // Upload a fallback background for all sizes.
  const allBgInput = groupOf('all').rows[0].querySelector('input');
  allBgInput.files = [{ name: 'all-bg.png' }];
  await allBgInput.dispatch('change');
  await settle();
  assert.equal(fields.art.value, 'own');
  assert.equal(groupOf('all').open, true);
  groupOf('all').open = false;
  await form.dispatch('input', { target: fields.name });
  await settle();
  assert.equal(groupOf('all').open, false);
  assert.equal(groupOf('all').using.textContent, 'Active');
  assert.deepEqual(['2up', '3up', '4up'].map((id) => groupOf(id).using.textContent), [
    'Using all-sizes artwork', 'Using all-sizes artwork', 'Using all-sizes artwork',
  ]);

  // Upload background + overlay for 2up: preview, demo and overlayHasName switch to 2up.
  for (const [idx, filename] of [[0, '2up-bg.png'], [1, '2up-fg.png']]) {
    const input = groupOf('2up').rows[idx].querySelector('input');
    input.files = [{ name: filename }];
    await input.dispatch('change');
    await settle();
  }
  assert.equal(groupOf('2up').using.textContent, 'Using own artwork');
  assert.equal(groupOf('3up').using.textContent, 'Using all-sizes artwork');
  assert.equal(previews.at(-1).styleId, '2up');
  assert.equal(previews.at(-1).overlayHasName, true);
  assert.equal(fields.showName.disabled, true);
  assert.equal(fields.showName.checked, false);
  assert.equal(byId('showNameNote').textContent, 'The overlay draws the title, so the booth doesn’t print the name.');
  assert.equal(byId('artDemoSize').textContent, '2 photos · 1080 × 1920 px');
  assert.deepEqual(demos, ['3up', '2up']);

  // Selecting 4up (which uses all-sizes bg with no overlay) unlocks the name switch for 4up.
  await groupOf('4up').click();
  await settle();
  assert.equal(previews.at(-1).styleId, '4up');
  assert.equal(previews.at(-1).overlayHasName, false);
  assert.equal(fields.showName.disabled, false);
  assert.equal(fields.showName.checked, true);
  assert.equal(byId('showNameNote').textContent, 'Default name help');
  assert.equal(byId('artDemoSize').textContent, '4 photos · 1080 × 1920 px');
  assert.deepEqual(demos, ['3up', '2up', '4up']);

  // Each group downloads its own template.
  for (const button of templates) await button.click();
  assert.deepEqual(guides, ['2up', '3up', '4up', '']);

  // Saving uploads each size's files to its own route.
  await form.dispatch('submit');
  assert.deepEqual(uploads, [
    '/admin/artwork/party/2up/d1/bg',
    '/admin/artwork/party/2up/d1/fg',
    '/admin/artwork/party/bg',
  ]);
});

// What a host's device already holds: these names must not change, or the move
// from index.html to booth.html would strand passcodes, settings and sessions.
async function savedHostDevice() {
  const salt = Uint8Array.from({ length: 16 }, (_, i) => i);
  const key = await webcrypto.subtle.importKey('raw', new TextEncoder().encode('fixture-pin'), 'PBKDF2', false, ['deriveBits']);
  const bits = await webcrypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 200000 }, key, 256);
  return new Map([
    ['public-booth-host-v1', JSON.stringify({ salt: [...salt], hash: Buffer.from(bits).toString('hex') })],
    ['public-booth-config-v1', JSON.stringify({ eventName: 'Host Party', photoFilter: 'warm-film' })],
    ['booth-theme', 'light'],
    ['booth-style:public-local', '4up'],
  ]);
}

test('a passcode, settings, artwork and sessions saved by the old page still work on booth.html', async () => {
  const idb = fakeIndexedDB();
  idb.data.assets.set('bg', { key: 'bg', blob: new Blob(['art']), name: 'host-bg.png' });
  idb.data.sessions.set('kept', { id: 'kept', createdAt: 1, eventName: 'Host Party', stripBlob: new Blob(['strip']) });
  const opened = [];
  const open = idb.open;
  idb.open = (name) => { opened.push(name); return open(); };
  const booth = await openBooth(null, await savedHostDevice(), idb);
  assert.equal(booth.event().name, 'Host Party');
  assert.equal(booth.el('hostAuthDialog').open, undefined);
  await booth.el('customiseBtn').click();
  booth.el('hostPasscode').value = 'fixture-pin';
  await booth.el('hostAuthForm').dispatch('submit');
  assert.equal(booth.el('customiseDialog').open, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...new Set(opened)], ['photobooth-public-v1']);
  assert.match(JSON.stringify(booth.event()), /"bg":"blob:/);
  assert.equal(booth.el('savedCountBadge').textContent, '1');
});

test('try mode starts without a passcode and neither reads nor writes host data', async () => {
  for (const local of [new Map(), await savedHostDevice()]) {
    const before = [...local];
    let opens = 0;
    const forbidden = { open: () => { opens++; return {}; } };
    const booth = await openBooth(async () => {}, local, forbidden, '?try');
    assert.equal(booth.event().name, 'Party photobooth');
    assert.equal(booth.event().strip.text.placement, 'bottom');
    assert.equal(booth.el('hostAuthDialog').open, undefined);
    await booth.el('startBtn').click();
    assert.equal(booth.starts(), 1);
    await booth.el('customiseBtn').click();
    assert.equal(booth.el('hostAuthDialog').open, undefined);

    // Shared scripts (branding.js) also remember the theme and layout.
    booth.context.localStorage.setItem('booth-theme', 'dark');
    booth.context.localStorage.removeItem('booth-theme');
    assert.equal(booth.context.localStorage.getItem('public-booth-config-v1'), null);

    await booth.finish(false);
    await booth.el('downloadBtn').click();
    assert.equal(booth.countdownArmed(), false, 'no timed reset over unsaved photos');
    await booth.el('doneBtn').click();
    assert.equal(booth.resultVisible(), false);
    assert.deepEqual([...local], before);
    assert.equal(opens, 0, 'try mode must not open IndexedDB');
  }
});

test('try mode prints plain paper and a host must opt into that design', () => {
  const tried = PublicBooth.buildEventConfig(PublicBooth.tryConfig());
  assert.equal(tried.art.paperColor, '#ffffff');
  assert.equal(tried.strip.frame, 'none');
  assert.equal(tried.strip.title, 'Party photobooth');
  assert.equal(`${tried.strip.tag}${tried.strip.subtitle}${tried.strip.caption}`, '');
  assert.equal(tried.strip.text.placement, 'bottom');
  assert.equal(tried.styles.length, 3);
  for (const { id, layout: L } of tried.styles) {
    const total = L.HEADER_H + L.PHOTO_H * L.ROWS + L.PHOTO_GAP * (L.ROWS - 1) + L.FOOTER_H;
    assert.equal(total, L.H, `try style ${id} bands must sum to H`);
    assert.ok(L.PHOTO_W > 0);
  }

  const unsaved = PublicBooth.buildEventConfig(PublicBooth.defaultConfig());
  // Only the art choice can select the layout, never a saved font override.
  const saved = PublicBooth.buildEventConfig(PublicBooth.normalizeConfig({ eventName: 'Rooftop', plain: { font: 'x' } }));
  for (const host of [unsaved, saved]) {
    assert.equal(host.strip.text, undefined);
    assert.equal(host.strip.subtitle, 'POSE · PRINT · KEEP');
    assert.deepEqual(host.styles.map((s) => s.layout.HEADER_H), unsaved.styles.map((s) => s.layout.HEADER_H));
    assert.notDeepEqual(host.styles.map((s) => s.layout.HEADER_H), tried.styles.map((s) => s.layout.HEADER_H));
  }

  const selected = PublicBooth.normalizeConfig(JSON.parse(JSON.stringify({
    artPackId: 'plain', eventName: 'Rooftop', date: '2026-12-25',
    paperColor: '#111111', frame: 'bold', textPlacement: 'photo', hashtag: '#rooftop',
  })));
  assert.equal(selected.artPackId, 'plain');
  const plain = PublicBooth.buildEventConfig(selected, { bg: 'background', fg: 'overlay' });
  assert.deepEqual(plain.styles.map(s => s.layout), tried.styles.map(s => s.layout));
  assert.deepEqual(plain.art, tried.art);
  assert.equal(plain.strip.frame, 'none');
  assert.equal(plain.strip.title, 'Rooftop');
  assert.deepEqual(plain.strip.text, tried.strip.text);
  assert.equal(plain.date, '2026-12-25');
  const switched = PublicBooth.buildEventConfig({ ...selected, artPackId: '' }, { bg: 'background', fg: 'overlay' });
  assert.equal(switched.art.bg, 'background');
  assert.equal(switched.art.paperColor, '#111111');
  assert.equal(switched.strip.frame, 'bold');
  assert.equal(switched.strip.text.hashtag, '#rooftop');
});
