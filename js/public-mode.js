// ============ Public on-device photobooth mode ============
// Zero server calls, zero uploads, zero QR codes. Everything — presets, host
// customisation, uploaded artwork and recent sessions — stays in this browser.
(() => {
  const STORAGE_KEY = 'public-booth-config-v1';
  const HOST_KEY = 'public-booth-host-v1';
  const DB_NAME = 'photobooth-public-v1';
  const DB_VERSION = 1;
  const MAX_LOCAL_SESSIONS = 30;
  const HOLD_OPEN_MS = 1500;
  const RESULT_RESET_S = 90;
  const MAX_ART_BYTES = 20_000_000;
  const MAX_ART_PIXELS = 32_000_000;
  const MAX_ART_EDGE = 2048;

  const PUBLIC_STYLES = [
    {
      id: '2up',
      label: '2 photos',
      layout: { W: 1080, H: 1920, COUNT: 2, COLS: 1, SIDE_PAD: 148, HEADER_H: 370, PHOTO_H: 588, PHOTO_GAP: 24, FOOTER_H: 350, captionY: 45, dateY: 80 },
    },
    {
      id: '3up',
      label: '3 photos',
      layout: { W: 1080, H: 1920, COUNT: 3, COLS: 1, SIDE_PAD: 270, HEADER_H: 330, PHOTO_H: 405, PHOTO_GAP: 20, FOOTER_H: 335, captionY: 40, dateY: 72 },
    },
    {
      id: '4up',
      label: '4 photos',
      layout: { W: 1080, H: 1920, COUNT: 4, COLS: 2, SIDE_PAD: 90, HEADER_H: 370, PHOTO_H: 584, PHOTO_GAP: 24, FOOTER_H: 358, captionY: 50, dateY: 85 },
    },
  ];

  const PRESETS = [
    {
      id: 'after-hours',
      name: 'After Hours',
      note: 'Dark · tangerine',
      theme: 'dark',
      accent: '#ff6b2c',
      paperColor: '#141318',
      frame: 'minimal',
      stripTextTone: 'auto',
    },
    {
      id: 'velvet-disco',
      name: 'Velvet Disco',
      note: 'Dark · rose',
      theme: 'dark',
      accent: '#ff2e93',
      paperColor: '#ffffff',
      frame: 'bold',
      stripTextTone: 'auto',
    },
    {
      id: 'gallery-paper',
      name: 'Gallery Paper',
      note: 'Light · vermilion',
      theme: 'light',
      accent: '#d63622',
      paperColor: '#fbf9f4',
      frame: 'double',
      stripTextTone: 'auto',
    },
    {
      id: 'matcha-club',
      name: 'Matcha Club',
      note: 'Light · emerald',
      theme: 'light',
      accent: '#1b7a52',
      paperColor: '#ffffff',
      frame: 'minimal',
      stripTextTone: 'auto',
    },
    {
      id: 'silver-halide',
      name: 'Silver Halide',
      note: 'Dark · film gold',
      theme: 'dark',
      accent: '#e0b341',
      paperColor: '#111113',
      frame: 'minimal',
      stripTextTone: 'auto',
    },
  ];

  const ACCENT_SWATCHES = [
    { hex: '#ff6b2c', name: 'Tangerine' },
    { hex: '#ff2e93', name: 'Electric Rose' },
    { hex: '#d63622', name: 'Vermilion' },
    { hex: '#e0b341', name: 'Champagne Gold' },
    { hex: '#1b7a52', name: 'Deep Emerald' },
    { hex: '#0284c7', name: 'Cobalt Sky' },
    { hex: '#e11d48', name: 'Crimson' },
    { hex: '#f4f4f5', name: 'Chalk White' },
  ];

  function todayIso() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function defaultConfig() {
    const p = PRESETS[0];
    return {
      presetId: p.id,
      artPackId: '',
      eventName: 'Saturday Night',
      date: todayIso(),
      showDate: true,
      hashtag: '',
      textPlacement: 'classic',
      textAlignment: 'center',
      tag: 'PHOTO BOOTH',
      subtitle: 'POSE · PRINT · KEEP',
      caption: 'Take one home',
      theme: p.theme,
      accent: p.accent,
      paperColor: p.paperColor,
      stripTextTone: p.stripTextTone,
      frame: p.frame,
      defaultStyle: '3up',
      allowGuestStyleSwitch: true,
      stripResolution: 'standard',
      delay: 3,
      gifMode: 'moments',
      gifQuality: 'med',
      photoFilter: 'none',
      scrim: true,
      artNames: { bg: '', fg: '', logo: '' },
    };
  }

  function isLightHex(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return true;
    const n = parseInt(m[1], 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 0.35;
  }

  function sanitizeHex(value, fallback) {
    return /^#[0-9A-Fa-f]{6}$/.test(value || '') ? value.toLowerCase() : fallback;
  }

  function slugify(name) {
    const clean = String(name || 'photobooth')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    return clean || 'photobooth';
  }

  function tryConfig() {
    return {
      ...defaultConfig(),
      eventName: 'Party photobooth',
      tag: '',
      subtitle: '',
      caption: '',
      frame: 'none',
      paperColor: '#ffffff',
      stripTextTone: 'dark',
      scrim: false,
      plain: true,
    };
  }

  function usesPlainStrip(cfg) {
    return cfg.plain === true || cfg.artPackId === 'plain';
  }

  function stripTextConfig(cfg) {
    if (usesPlainStrip(cfg)) return { placement: 'bottom', plain: true };
    if (cfg.textPlacement === 'classic') return undefined;
    return { hashtag: cfg.hashtag, placement: cfg.textPlacement, alignment: cfg.textAlignment };
  }

  function normalizeConfig(raw) {
    const base = defaultConfig();
    const src = raw && typeof raw === 'object' ? raw : {};
    const validFrames = new Set(['minimal', 'bold', 'double', 'none']);
    const validStyles = new Set(PUBLIC_STYLES.map((s) => s.id));
    const validDelays = new Set([3, 5, 7]);
    const validGifModes = new Set(['moments', 'full', 'off']);
    const validGifQualities = new Set(['low', 'med', 'high']);
    const validTones = new Set(['auto', 'light', 'dark']);
    const delayNum = Number(src.delay);
    const validPhotoFilter = typeof src.photoFilter === 'string' && Object.hasOwn(PHOTO_FILTERS, src.photoFilter);

    return {
      presetId: typeof src.presetId === 'string' ? src.presetId : base.presetId,
      artPackId: src.artPackId === 'plain' ? 'plain' : findArtPack(src.artPackId)?.id || base.artPackId,
      eventName: typeof src.eventName === 'string' ? src.eventName.slice(0, 40) : base.eventName,
      date: typeof src.date === 'string' ? src.date : base.date,
      showDate: typeof src.showDate === 'boolean' ? src.showDate : base.showDate,
      hashtag: typeof src.hashtag === 'string' ? src.hashtag.slice(0, 32) : base.hashtag,
      textPlacement: ['classic', 'top', 'bottom', 'photo'].includes(src.textPlacement) ? src.textPlacement : base.textPlacement,
      textAlignment: ['left', 'center', 'right'].includes(src.textAlignment) ? src.textAlignment : base.textAlignment,
      tag: typeof src.tag === 'string' ? src.tag.slice(0, 24) : base.tag,
      subtitle: typeof src.subtitle === 'string' ? src.subtitle.slice(0, 40) : base.subtitle,
      caption: typeof src.caption === 'string' ? src.caption.slice(0, 50) : base.caption,
      theme: src.theme === 'light' ? 'light' : 'dark',
      accent: sanitizeHex(src.accent, base.accent),
      paperColor: sanitizeHex(src.paperColor, base.paperColor),
      stripTextTone: validTones.has(src.stripTextTone) ? src.stripTextTone : 'auto',
      frame: validFrames.has(src.frame) ? src.frame : base.frame,
      defaultStyle: validStyles.has(src.defaultStyle) ? src.defaultStyle : base.defaultStyle,
      allowGuestStyleSwitch: typeof src.allowGuestStyleSwitch === 'boolean' ? src.allowGuestStyleSwitch : true,
      stripResolution: normalizeStripResolution(src.stripResolution),
      delay: validDelays.has(delayNum) ? delayNum : 3,
      gifMode: validGifModes.has(src.gifMode) ? src.gifMode : 'moments',
      gifQuality: validGifQualities.has(src.gifQuality) ? src.gifQuality : 'med',
      photoFilter: validPhotoFilter ? src.photoFilter : base.photoFilter,
      scrim: typeof src.scrim === 'boolean' ? src.scrim : true,
      artNames: {
        bg: typeof src.artNames?.bg === 'string' ? src.artNames.bg : '',
        fg: typeof src.artNames?.fg === 'string' ? src.artNames.fg : '',
        logo: typeof src.artNames?.logo === 'string' ? src.artNames.logo : '',
      },
    };
  }

  function resolveStripColors(cfg, hasBg, pack) {
    const paperIsLight = isLightHex(cfg.paperColor);
    const tone = cfg.stripTextTone;
    if (tone === 'light') {
      return { headerTextColor: '#f7f5f2', footerTextColor: '#ffffff', scrimTone: 'dark' };
    }
    if (tone === 'dark') {
      return { headerTextColor: '#141318', footerTextColor: '#141318', scrimTone: 'light' };
    }
    if (pack) {
      return { headerTextColor: pack.ink, footerTextColor: pack.ink, scrimTone: pack.scrimTone };
    }
    if (hasBg) {
      return { headerTextColor: cfg.accent, footerTextColor: '#ffffff', scrimTone: 'dark' };
    }
    if (paperIsLight) {
      return { headerTextColor: cfg.accent, footerTextColor: '#18181b', scrimTone: 'light' };
    }
    return { headerTextColor: cfg.accent, footerTextColor: '#f4f2ee', scrimTone: 'dark' };
  }

  function syncEventTextControls() {
    const customOverlay = Boolean(artUrls.fg) && !findArtPack(config.artPackId);
    eventTextPlacement.disabled = customOverlay;
    eventHashtag.disabled = eventTextAlignment.disabled = customOverlay || config.textPlacement === 'classic';
  }

  function buildEventConfig(cfg, artUrls = {}) {
    const plain = usesPlainStrip(cfg);
    const pack = findArtPack(cfg.artPackId);
    const colors = plain ? { headerTextColor: PLAIN_TYPE.ink, footerTextColor: PLAIN_TYPE.ink }
      : resolveStripColors(cfg, Boolean(artUrls.bg), pack);
    const art = plain ? { paperColor: '#ffffff', scrim: false } : {
      preset: pack?.id,
      bg: pack?.bg || artUrls.bg || null,
      fg: pack?.fg || artUrls.fg || null,
      bgZoom: 1.0,
      scrim: cfg.scrim,
      scrimTone: colors.scrimTone,
      paperColor: cfg.paperColor,
      paperUnderlay: Boolean(artUrls.bg) && !pack?.bg,
      autoNameColor: cfg.stripTextTone === 'auto',
    };
    const chosen = cfg.allowGuestStyleSwitch
      ? PUBLIC_STYLES
      : [PUBLIC_STYLES.find((s) => s.id === cfg.defaultStyle) || PUBLIC_STYLES[1]];

    const styles = chosen.map((s) => {
      const L = {
        ...s.layout,
        ...(plain ? plainStripLayout(s.layout.COUNT) : {}),
        headerTextColor: colors.headerTextColor,
        footerTextColor: colors.footerTextColor,
      };
      L.ROWS = Math.ceil(L.COUNT / L.COLS);
      L.PHOTO_W = (L.W - L.SIDE_PAD * 2 - L.PHOTO_GAP * (L.COLS - 1)) / L.COLS;
      return {
        id: s.id,
        label: s.label,
        layout: L,
        art,
      };
    });

    const displayName = cfg.eventName.trim() || 'Photobooth';
    return {
      slug: 'public-local',
      name: displayName,
      date: cfg.date,
      accent: cfg.accent,
      theme: cfg.theme,
      filenamePrefix: slugify(displayName),
      page: {
        headline: [displayName],
        tag: '',
        host: '',
      },
      strip: {
        resolution: cfg.stripResolution,
        tag: plain ? '' : cfg.tag,
        title: displayName,
        subtitle: plain ? '' : cfg.subtitle,
        caption: plain ? '' : cfg.caption,
        showDate: cfg.showDate,
        frame: plain ? 'none' : cfg.frame,
        text: stripTextConfig(cfg),
      },
      art,
      defaultStyle: cfg.defaultStyle,
      styles,
    };
  }

  async function prepareArtwork(file, kind, { W = 0, H = 0 } = {}) {
    if (!file.size || file.size > MAX_ART_BYTES) {
      throw new Error('Choose an image up to 20 MB.');
    }
    const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const png = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => header[i] === byte);
    const jpeg = header[0] === 255 && header[1] === 216 && header[2] === 255;
    const webp = String.fromCharCode(...header.slice(0, 4)) === 'RIFF'
      && String.fromCharCode(...header.slice(8, 12)) === 'WEBP';
    const type = png ? 'image/png' : webp ? 'image/webp' : jpeg ? 'image/jpeg' : '';
    if (!type || (kind === 'fg' && jpeg)) {
      throw new Error(kind === 'fg' ? 'Choose a transparent PNG or WebP.' : 'Choose a JPEG, PNG or WebP.');
    }

    const url = URL.createObjectURL(file.slice(0, file.size, type));
    let img;
    try {
      img = await loadImage(url);
    } catch {
      throw new Error('This image could not be opened.');
    } finally {
      URL.revokeObjectURL(url);
    }
    const { naturalWidth: w, naturalHeight: h } = img;
    if (!w || !h || w * h > MAX_ART_PIXELS) throw new Error('Choose an image up to 32 megapixels.');

    const ratio = W / H || w / h;
    const fit = kind === 'bg' ? Math.min : Math.max;
    const cw = fit(w, h * ratio);
    const ch = fit(h, w / ratio);
    const scale = Math.min(1, Math.max(MAX_ART_EDGE / Math.max(cw, ch), W / cw));
    const source = kind === 'bg' ? [(w - cw) / 2, (h - ch) / 2, cw, ch] : [0, 0, w, h];
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(cw * scale));
    canvas.height = Math.max(1, Math.round(ch * scale));
    canvas.getContext('2d').drawImage(img, ...source, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, jpeg ? 'image/jpeg' : 'image/png', 0.92));
    if (!blob) throw new Error('This image could not be prepared.');
    return blob;
  }

  // ============ IndexedDB local store (art + recent sessions) ============
  function createLocalStore(idb = globalThis.indexedDB) {
    let dbPromise = null;
    let unavailable = false;
    const memoryAssets = new Map();
    const memorySessions = new Map();

    function open() {
      if (!idb || unavailable) return Promise.resolve(null);
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve) => {
        try {
          const req = idb.open(DB_NAME, DB_VERSION);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('assets')) db.createObjectStore('assets', { keyPath: 'key' });
            if (!db.objectStoreNames.contains('sessions')) {
              const store = db.createObjectStore('sessions', { keyPath: 'id' });
              store.createIndex('createdAt', 'createdAt');
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => { unavailable = true; resolve(null); };
        } catch {
          unavailable = true;
          resolve(null);
        }
      });
      return dbPromise;
    }

    async function run(storeName, mode, fn, fallback) {
      const db = await open();
      if (!db) return fallback();
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, mode);
          const store = tx.objectStore(storeName);
          let out;
          const req = fn(store);
          if (req) req.onsuccess = () => { out = req.result; };
          tx.oncomplete = () => resolve(out);
          tx.onabort = () => resolve(fallback());
        } catch {
          resolve(fallback());
        }
      });
    }

    function write(storeName, memory, record, key) {
      memory.delete(key);
      return run(storeName, 'readwrite', (s) => s.put(record), () => { memory.set(key, record); });
    }

    async function readAll(storeName, memory, keyPath) {
      const rows = await run(storeName, 'readonly', (s) => s.getAll(), () => []);
      return [...new Map([...rows, ...memory.values()].map((row) => [row[keyPath], row])).values()];
    }

    return {
      isUnavailable: () => unavailable || !idb,
      memoryOnlyCount: () => memorySessions.size,
      async saveAsset(key, blob, name) {
        await write('assets', memoryAssets, { key, blob, name: name || '' }, key);
        return !memoryAssets.has(key);
      },
      async removeAsset(key) {
        memoryAssets.delete(key);
        await run('assets', 'readwrite', (s) => s.delete(key), () => {});
      },
      async clearAssets() {
        memoryAssets.clear();
        await run('assets', 'readwrite', (s) => s.clear(), () => {});
      },
      loadAssets: () => readAll('assets', memoryAssets, 'key'),
      async saveSession(session) {
        await write('sessions', memorySessions, session, session.id);
        const all = await this.listSessions();
        if (all.length > MAX_LOCAL_SESSIONS) {
          for (const stale of all.slice(MAX_LOCAL_SESSIONS)) {
            await this.deleteSession(stale.id);
          }
        }
      },
      async updateSessionGif(id, gifBlob) {
        const current = await run('sessions', 'readonly', (s) => s.get(id), () => null)
          || memorySessions.get(id);
        if (!current) return;
        await write('sessions', memorySessions, { ...current, gifBlob }, id);
      },
      async listSessions() {
        const rows = await readAll('sessions', memorySessions, 'id');
        return rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      },
      async deleteSession(id) {
        memorySessions.delete(id);
        await run('sessions', 'readwrite', (s) => s.delete(id), () => {});
      },
      async clearSessions() {
        memorySessions.clear();
        await run('sessions', 'readwrite', (s) => s.clear(), () => {});
      },
    };
  }

  // ============ File sharing & download helper ============
  function canShareFile(file, nav = globalThis.navigator) {
    if (!file || typeof nav?.share !== 'function' || typeof nav?.canShare !== 'function') return false;
    try {
      return Boolean(nav.canShare({ files: [file] }));
    } catch {
      return false;
    }
  }

  function triggerDownload(blob, filename) {
    if (!blob) return false;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return true;
  }

  async function shareOrDownloadFile(file, blob, filename, title, nav = globalThis.navigator) {
    if (canShareFile(file, nav)) {
      try {
        await nav.share({ files: [file], title });
        return { outcome: 'shared' };
      } catch (err) {
        if (err && err.name === 'AbortError') return { outcome: 'cancelled' };
        return { outcome: 'share-failed', error: err };
      }
    }
    triggerDownload(blob || file, filename);
    return { outcome: 'downloaded' };
  }

  // Expose pure helpers for unit tests (Node vm) without requiring a DOM.
  globalThis.PublicBooth = {
    PRESETS,
    PUBLIC_STYLES,
    ACCENT_SWATCHES,
    defaultConfig,
    tryConfig,
    normalizeConfig,
    buildEventConfig,
    resolveStripColors,
    slugify,
    createLocalStore,
    prepareArtwork,
    canShareFile,
    shareOrDownloadFile,
  };

  // Stop here when loaded inside a headless unit-test sandbox without the booth DOM.
  if (typeof document === 'undefined' || !document.getElementById('customiseDialog')) return;

  // ============ Runtime DOM wiring ============
  // Set by booth.html for ?try: no host, nothing kept, no timed reset.
  const tryMode = document.documentElement.dataset.try !== undefined;
  const store = tryMode
    ? { ...createLocalStore(null), saveSession: async () => {}, updateSessionGif: async () => {} }
    : createLocalStore();
  let config = defaultConfig();
  const artUrls = { bg: null, fg: null, logo: null };
  let editingArt = false;
  let activeSession = null; // { id, stamp, prefix, stripBlob, stripFile, gifBlob, gifFile }
  let pendingSaves = 0;
  let savedThumbUrls = [];
  let confirmResetPending = false;
  let confirmClearPending = false;
  let clearTimer;
  let hostUnlocked = false;
  let hostMode;
  let hostAttempt = 0;
  let failedPasscodes = 0;
  let retryPasscodeAt = 0;
  let savedRender = 0;

  const customiseDialog = document.getElementById('customiseDialog');
  const customiseBtn = document.getElementById('customiseBtn');
  const customiseCloseBtn = document.getElementById('customiseCloseBtn');
  const customiseSaveStamp = document.getElementById('customiseSaveStamp');
  const hostAuthDialog = document.getElementById('hostAuthDialog');
  const hostAuthForm = document.getElementById('hostAuthForm');
  const hostAuthTitle = document.getElementById('hostAuthTitle');
  const hostAuthMessage = document.getElementById('hostAuthMessage');
  const hostPasscode = document.getElementById('hostPasscode');
  const hostPasscodeConfirm = document.getElementById('hostPasscodeConfirm');
  const hostConfirmLabel = document.getElementById('hostConfirmLabel');
  const hostAuthSubmit = document.getElementById('hostAuthSubmit');
  const hostAuthCancel = document.getElementById('hostAuthCancel');
  const hostHoldTarget = document.getElementById('hostHoldTarget');
  const headerDate = document.getElementById('headerDate');
  const presetGrid = document.getElementById('presetGrid');
  const artPackGrid = document.getElementById('artPackGrid');
  const themeSegmented = document.getElementById('themeSegmented');
  const accentSwatches = document.getElementById('accentSwatches');
  const showDateToggle = document.getElementById('showDateToggle');
  const eventHashtag = document.getElementById('eventHashtag');
  const eventTextPlacement = document.getElementById('eventTextPlacement');
  const eventTextAlignment = document.getElementById('eventTextAlignment');
  const customiseLayoutCards = document.getElementById('customiseLayoutCards');
  const allowStyleSwitchToggle = document.getElementById('allowStyleSwitchToggle');
  const photoFilterSelect = document.getElementById('photoFilter');
  const paperSwatches = document.getElementById('paperSwatches');
  const footerToneSegmented = document.getElementById('footerToneSegmented');
  const savedSessionsList = document.getElementById('savedSessionsList');
  const savedSessionsSummary = document.getElementById('savedSessionsSummary');
  const savedCountBadge = document.getElementById('savedCountBadge');
  const clearAllSessionsBtn = document.getElementById('clearAllSessionsBtn');
  const resetCustomiseBtn = document.getElementById('resetCustomiseBtn');

  const clearBgBtn = document.getElementById('clearBgBtn');
  const clearFgBtn = document.getElementById('clearFgBtn');
  const clearLogoBtn = document.getElementById('clearLogoBtn');
  const bgFileName = document.getElementById('bgFileName');
  const fgFileName = document.getElementById('fgFileName');
  const logoFileName = document.getElementById('logoFileName');
  const bgThumb = document.getElementById('bgThumb');
  const fgThumb = document.getElementById('fgThumb');
  const logoThumb = document.getElementById('logoThumb');
  const artStatus = document.getElementById('artStatus');

  const stripResolution = document.getElementById('stripResolution');
  const printResolutionHint = document.getElementById('printResolutionHint');
  const customiseStripPreview = document.getElementById('customiseStripPreview');
  const customiseStripBg = document.getElementById('customiseStripBg');
  const customiseLogoImg = document.getElementById('customiseLogoImg');
  const customiseStripTag = document.getElementById('customiseStripTag');
  const customiseStripTitle = document.getElementById('customiseStripTitle');
  const customiseStripSubtitle = document.getElementById('customiseStripSubtitle');
  const customiseStripFooter = document.getElementById('customiseStripFooter');
  const customiseStripDate = document.getElementById('customiseStripDate');
  const customiseFgImg = document.getElementById('customiseFgImg');
  const customisePhotoSlots = document.querySelectorAll('#customisePhotoSlots .photo-slot');
  const customisePreviewMeta = document.getElementById('customisePreviewMeta');

  const saveStripLabel = document.getElementById('saveStripLabel');
  const saveGifLabel = document.getElementById('saveGifLabel');
  const saveFeedback = document.getElementById('saveFeedback');
  const directDownloadRow = document.getElementById('directDownloadRow');
  const directStripBtn = document.getElementById('directStripBtn');
  const directGifBtn = document.getElementById('directGifBtn');
  const tryHostEntry = document.getElementById('tryHostEntry');

  // ============ Shared hooks expected by capture.js / camera.js ============
  window.setSessionFocus = function setSessionFocus(on) {
    window.refreshAppTabs();
    if (document.body.classList.contains('in-session') === on) return;
    const apply = () => {
      document.body.classList.toggle('in-session', on);
      window.refreshAppTabs();
    };
    if (document.startViewTransition && !reducedMotion.matches && !document.hidden) {
      document.startViewTransition(apply);
    } else {
      apply();
    }
  };

  window.refreshAppTabs = function refreshAppTabs() {
    const busy = state.isCapturing || state.isFinalizing
      || document.body.classList.contains('in-session')
      || handoffSection.classList.contains('visible');
    customiseBtn.disabled = busy;
    tryHostEntry.hidden = !tryMode || busy || state.photos.length > 0;
  };

  // ============ Config persistence & live application ============
  function loadSavedConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return normalizeConfig(raw ? JSON.parse(raw) : null);
    } catch {
      return defaultConfig();
    }
  }

  let saveStampTimer = null;
  function persistConfig() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
      localStorage.setItem('booth-theme', config.theme);
      customiseSaveStamp.textContent = 'Saved on this device';
      customiseSaveStamp.classList.add('is-flash');
      clearTimeout(saveStampTimer);
      saveStampTimer = setTimeout(() => customiseSaveStamp.classList.remove('is-flash'), 900);
    } catch {
      customiseSaveStamp.textContent = 'Storage full, active this session';
    }
  }

  function updateFavicon(accent, theme) {
    const bg = theme === 'dark' ? '#0a0a0c' : '#f5f4f0';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${bg}"/><rect x="14" y="10" width="36" height="44" rx="4" fill="none" stroke="${accent}" stroke-width="4"/><rect x="20" y="17" width="24" height="13" rx="2" fill="${accent}"/><rect x="20" y="34" width="24" height="13" rx="2" fill="${accent}" opacity="0.55"/></svg>`;
    const link = document.getElementById('boothFavicon');
    if (link) link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }

  function formatHeaderDate(iso) {
    if (!iso) return '';
    const d = new Date(`${iso}T00:00:00`);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(d);
  }

  function applyPublicConfig({ save = true } = {}) {
    // applyEvent populates hidden/visible inputs, theme, accent, stylePicker and calls applyStyle().
    applyEvent(buildEventConfig(config, artUrls));

    // Sync non-event inputs
    delayTime.value = String(config.delay);
    stripResolution.value = config.stripResolution;
    printResolutionHint.hidden = config.stripResolution !== 'print';
    gifMode.value = config.gifMode;
    gifQuality.value = config.gifQuality;
    photoFilterSelect.value = config.photoFilter;
    state.photoFilter = config.photoFilter;
    syncCameraPhotoFilter();
    showDateToggle.checked = config.showDate;
    eventHashtag.value = config.hashtag;
    eventTextPlacement.value = config.textPlacement;
    eventTextAlignment.value = config.textAlignment;
    syncEventTextControls();
    allowStyleSwitchToggle.checked = config.allowGuestStyleSwitch;

    // Header date and host controls
    headerDate.textContent = config.showDate ? formatHeaderDate(config.date) : '';
    headerDate.hidden = !headerDate.textContent;
    window.refreshAppTabs();

    // Logo state (applyEvent does not own logoDataUrl)
    if (artUrls.logo && !usesPlainStrip(config)) {
      state.logoDataUrl = artUrls.logo;
      logoImg.src = artUrls.logo;
      logoImg.hidden = false;
      logoImg.style.display = 'block';
    } else {
      state.logoDataUrl = null;
      logoImg.hidden = true;
      logoImg.style.display = 'none';
    }

    updateFavicon(config.accent, config.theme);
    syncCustomiseControls();
    syncCustomisePreview();
    if (save) persistConfig();
  }

  function syncCustomiseControls() {
    const plain = usesPlainStrip(config);
    for (const field of document.querySelectorAll('[data-classic-strip]')) field.hidden = plain;
    artPackGrid.querySelectorAll('button').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.pack === config.artPackId));
    });
    presetGrid.querySelectorAll('button').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.preset === config.presetId));
    });
    themeSegmented.querySelectorAll('button').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.themeChoice === config.theme));
    });
    accentSwatches.querySelectorAll('button').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.hex === config.accent.toLowerCase()));
    });
    paperSwatches.querySelectorAll('button').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.paper === config.paperColor.toLowerCase()));
    });
    footerToneSegmented.querySelectorAll('button').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.tone === config.stripTextTone));
    });
    customiseLayoutCards.querySelectorAll('button').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.style === config.defaultStyle));
    });

    const pack = findArtPack(config.artPackId);
    updateArtRow('bg', bgThumb, bgFileName, clearBgBtn, pack?.name || 'JPEG, PNG or WebP', pack?.bg);
    updateArtRow('fg', fgThumb, fgFileName, clearFgBtn, pack?.name || 'Transparent PNG or WebP', pack?.fg);
    updateArtRow('logo', logoThumb, logoFileName, clearLogoBtn, 'None');
  }

  function updateArtRow(kind, thumbEl, nameEl, clearBtn, emptyText, packUrl) {
    const url = packUrl || artUrls[kind];
    document.querySelector(`label[for="${kind}Upload"]`).textContent = url ? 'Replace' : 'Upload';
    if (url) {
      thumbEl.style.backgroundImage = `url(${url})`;
      thumbEl.classList.add('has-image');
      nameEl.textContent = packUrl ? emptyText : config.artNames[kind] || 'Uploaded image';
      clearBtn.hidden = Boolean(packUrl);
    } else {
      thumbEl.style.backgroundImage = '';
      thumbEl.classList.remove('has-image');
      nameEl.textContent = emptyText;
      clearBtn.hidden = true;
    }
  }

  // Mirror the exact strip geometry & styling inside the Customise preview pane.
  function syncCustomisePreview() {
    if (!STYLE) return;
    const L = STYLE.layout;
    const pct = (n, of) => `${(n / of) * 100}%`;

    customiseStripPreview.className = stripPreview.className;
    customiseStripPreview.style.setProperty('--strip-text', accentColor.value);
    customiseStripTag.textContent = stripTag.textContent;
    customiseStripTitle.textContent = stripTitle.textContent;
    customiseStripTitle.hidden = stripTitle.hidden;
    customiseStripSubtitle.textContent = stripSubtitle.textContent;
    customiseStripFooter.textContent = stripFooter.textContent;
    customiseStripDate.textContent = stripDate.textContent;
    customiseStripDate.style.visibility = stripDate.style.visibility;

    if (state.bgDataUrl) {
      customiseStripBg.style.backgroundImage = `url(${state.bgDataUrl})`;
    } else {
      customiseStripBg.style.backgroundImage = '';
    }

    if (state.fgDataUrl) {
      customiseFgImg.src = state.fgDataUrl;
      customiseFgImg.hidden = false;
      customiseFgImg.style.display = 'block';
    } else {
      customiseFgImg.hidden = true;
      customiseFgImg.style.display = 'none';
    }

    if (state.logoDataUrl) {
      customiseLogoImg.src = state.logoDataUrl;
      customiseLogoImg.hidden = false;
      customiseLogoImg.style.display = 'block';
    } else {
      customiseLogoImg.hidden = true;
      customiseLogoImg.style.display = 'none';
    }

    const rects = photoRects(L);
    syncEventTextPreview(customiseStripPreview, L, eventStripText(), rects);
    customisePhotoSlots.forEach((slot, i) => {
      const r = rects[i];
      slot.hidden = !r;
      if (!r) return;
      slot.style.left = pct(r.x, L.W);
      slot.style.top = pct(r.y, L.H);
      slot.style.width = pct(r.w, L.W);
      slot.style.height = pct(r.h, L.H);
    });

    const styleLabel = PUBLIC_STYLES.find((s) => s.id === (STYLE?.id || config.defaultStyle))?.label || '3 photos';
    const themeLabel = config.theme === 'dark' ? 'Dark' : 'Light';
    customisePreviewMeta.textContent = `${styleLabel} · ${config.delay}s countdown · ${themeLabel}`;
  }

  window.onBoothPreviewSync = () => {
    if (STYLE) config.defaultStyle = STYLE.id;
    syncCustomisePreview();
  };

  // ============ Build static option UI (presets, artwork, swatches, layout cards) ============
  function buildCustomiseOptions() {
    for (const pack of [{ id: '', name: 'No pack' }, { id: 'plain', name: 'Plain white' }, ...ART_PACKS]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-card art-pack-card';
      btn.dataset.pack = pack.id;
      btn.setAttribute('aria-pressed', 'false');
      const thumb = document.createElement('span');
      thumb.className = 'art-pack-thumb';
      thumb.setAttribute('aria-hidden', 'true');
      if (pack.bg) thumb.style.backgroundImage = `url(${pack.fg}), url(${pack.bg})`;
      if (pack.id === 'plain') thumb.style.backgroundImage = 'url(landing-strip.jpg)';
      btn.append(thumb, pack.name);
      btn.addEventListener('click', () => {
        config.artPackId = pack.id;
        applyPublicConfig();
      });
      artPackGrid.appendChild(btn);
    }

    presetGrid.replaceChildren();
    for (const preset of PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-card';
      btn.dataset.preset = preset.id;
      btn.setAttribute('aria-pressed', 'false');

      const preview = document.createElement('span');
      preview.className = 'preset-swatch';
      preview.style.background = preset.theme === 'dark' ? '#111114' : '#f4f3ef';
      preview.style.borderColor = preset.theme === 'dark' ? 'rgba(255,255,255,0.12)' : 'rgba(17,17,19,0.12)';
      const dot = document.createElement('i');
      dot.className = 'preset-dot';
      dot.style.background = preset.accent;
      const stripBar = document.createElement('i');
      stripBar.className = 'preset-strip-mini';
      stripBar.style.background = preset.paperColor;
      stripBar.style.borderColor = preset.accent;
      preview.append(dot, stripBar);

      const text = document.createElement('span');
      text.className = 'preset-text';
      const strong = document.createElement('strong');
      strong.textContent = preset.name;
      const small = document.createElement('small');
      small.textContent = preset.note;
      text.append(strong, small);

      btn.append(preview, text);
      btn.addEventListener('click', () => {
        config.presetId = preset.id;
        config.theme = preset.theme;
        config.accent = preset.accent;
        config.paperColor = preset.paperColor;
        config.frame = preset.frame;
        config.stripTextTone = preset.stripTextTone;
        applyPublicConfig();
      });
      presetGrid.appendChild(btn);
    }

    accentSwatches.replaceChildren();
    for (const sw of ACCENT_SWATCHES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch-btn';
      btn.dataset.hex = sw.hex;
      btn.style.background = sw.hex;
      btn.setAttribute('aria-label', sw.name);
      btn.setAttribute('title', sw.name);
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => {
        config.accent = sw.hex;
        config.presetId = 'custom';
        applyPublicConfig();
      });
      accentSwatches.appendChild(btn);
    }

    customiseLayoutCards.replaceChildren();
    for (const s of PUBLIC_STYLES) {
      const L = { ...s.layout };
      L.ROWS = Math.ceil(L.COUNT / L.COLS);
      L.PHOTO_W = (L.W - L.SIDE_PAD * 2 - L.PHOTO_GAP * (L.COLS - 1)) / L.COLS;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'layout-card';
      btn.dataset.style = s.id;
      btn.setAttribute('aria-pressed', 'false');

      const icon = document.createElement('span');
      icon.className = 'style-icon';
      icon.style.aspectRatio = `${L.W} / ${L.H}`;
      for (const r of photoRects(L)) {
        const w = document.createElement('i');
        w.style.left = `${(r.x / L.W) * 100}%`;
        w.style.top = `${(r.y / L.H) * 100}%`;
        w.style.width = `${(r.w / L.W) * 100}%`;
        w.style.height = `${(r.h / L.H) * 100}%`;
        icon.appendChild(w);
      }

      const label = document.createElement('span');
      label.textContent = s.label;
      btn.append(icon, label);

      btn.addEventListener('click', () => {
        config.defaultStyle = s.id;
        // Also remember in localStorage so applyEvent selects this style right away.
        try { localStorage.setItem('booth-style:public-local', s.id); } catch (_) {}
        applyPublicConfig();
      });
      customiseLayoutCards.appendChild(btn);
    }
  }

  // ============ Customise tab & input bindings ============
  const tabButtons = [...document.querySelectorAll('.customise-tabs [role="tab"]')];
  const tabPanels = [...document.querySelectorAll('.customise-body [role="tabpanel"]')];

  function selectCustomiseTab(tabKey) {
    tabButtons.forEach((btn) => {
      const selected = btn.dataset.tab === tabKey;
      btn.setAttribute('aria-selected', String(selected));
      btn.tabIndex = selected ? 0 : -1;
    });
    tabPanels.forEach((panel) => {
      panel.hidden = panel.id !== `panel${tabKey[0].toUpperCase()}${tabKey.slice(1)}`;
    });
    if (tabKey === 'booth') void renderSavedSessions();
  }

  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => selectCustomiseTab(btn.dataset.tab));
  });

  document.querySelector('.customise-tabs').addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const cur = tabButtons.findIndex((b) => b.getAttribute('aria-selected') === 'true');
    const nextIdx = e.key === 'Home' ? 0
      : e.key === 'End' ? tabButtons.length - 1
      : (cur + (e.key === 'ArrowRight' ? 1 : -1) + tabButtons.length) % tabButtons.length;
    selectCustomiseTab(tabButtons[nextIdx].dataset.tab);
    tabButtons[nextIdx].focus();
  });

  function bindCustomiseInputs() {
    themeSegmented.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-theme-choice]');
      if (!btn) return;
      config.theme = btn.dataset.themeChoice;
      config.presetId = 'custom';
      applyPublicConfig();
    });

    paperSwatches.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-paper]');
      if (!btn) return;
      config.paperColor = btn.dataset.paper;
      config.presetId = 'custom';
      applyPublicConfig();
    });

    footerToneSegmented.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-tone]');
      if (!btn) return;
      config.stripTextTone = btn.dataset.tone;
      applyPublicConfig();
    });

    inputTitle.addEventListener('input', () => {
      config.eventName = inputTitle.value;
      const displayName = config.eventName.trim() || 'Photobooth';
      EVENT.name = displayName;
      EVENT.filenamePrefix = slugify(displayName);
      document.title = `${displayName} — Photobooth`;
      const headline = document.getElementById('pageHeadline');
      headline.textContent = '';
      const span = document.createElement('span');
      span.textContent = displayName;
      headline.appendChild(span);
      persistConfig();
    });

    inputDate.addEventListener('input', () => {
      config.date = inputDate.value;
      EVENT.date = config.date;
      headerDate.textContent = config.showDate ? formatHeaderDate(config.date) : '';
      headerDate.hidden = !headerDate.textContent;
      persistConfig();
    });

    showDateToggle.addEventListener('change', () => {
      config.showDate = showDateToggle.checked;
      EVENT.strip.showDate = config.showDate;
      headerDate.textContent = config.showDate ? formatHeaderDate(config.date) : '';
      headerDate.hidden = !headerDate.textContent;
      syncPreview();
      persistConfig();
    });

    for (const [key, input] of [
      ['hashtag', eventHashtag],
      ['textPlacement', eventTextPlacement],
      ['textAlignment', eventTextAlignment],
    ]) {
      input.addEventListener('input', () => {
        config[key] = input.value;
        EVENT.strip.text = stripTextConfig(config);
        syncEventTextControls();
        syncPreview();
        persistConfig();
      });
    }

    inputFooter.addEventListener('input', () => { config.caption = inputFooter.value; persistConfig(); });
    inputSubtitle.addEventListener('input', () => { config.subtitle = inputSubtitle.value; persistConfig(); });
    inputTag.addEventListener('input', () => { config.tag = inputTag.value; persistConfig(); });

    accentColor.addEventListener('input', () => {
      config.accent = accentColor.value.toLowerCase();
      config.presetId = 'custom';
      applyPublicConfig();
    });

    accentHex.addEventListener('change', () => {
      if (/^#[0-9A-Fa-f]{6}$/.test(accentHex.value)) {
        config.accent = accentHex.value.toLowerCase();
        config.presetId = 'custom';
        applyPublicConfig();
      } else {
        accentHex.value = config.accent;
      }
    });

    frameStyle.addEventListener('change', () => {
      config.frame = frameStyle.value;
      config.presetId = 'custom';
      persistConfig();
    });

    bgScrimToggle.addEventListener('change', () => {
      config.scrim = bgScrimToggle.checked;
      applyPublicConfig();
    });

    allowStyleSwitchToggle.addEventListener('change', () => {
      config.allowGuestStyleSwitch = allowStyleSwitchToggle.checked;
      applyPublicConfig();
    });

    delayTime.addEventListener('change', () => {
      config.delay = Number(delayTime.value) || 3;
      syncCustomisePreview();
      persistConfig();
    });

    stripResolution.addEventListener('change', () => {
      config.stripResolution = normalizeStripResolution(stripResolution.value);
      EVENT.strip.resolution = config.stripResolution;
      printResolutionHint.hidden = config.stripResolution !== 'print';
      refreshStripResolutionWarning();
      persistConfig();
    });

    gifMode.addEventListener('change', () => {
      config.gifMode = gifMode.value;
      persistConfig();
    });

    gifQuality.addEventListener('change', () => {
      config.gifQuality = gifQuality.value;
      persistConfig();
    });

    photoFilterSelect.addEventListener('change', () => {
      config.photoFilter = photoFilterSelect.value;
      state.photoFilter = config.photoFilter;
      syncCameraPhotoFilter();
      persistConfig();
    });

    wireArtUpload('bg', bgUpload, clearBgBtn, document.getElementById('bgArtRow'));
    wireArtUpload('fg', fgUpload, clearFgBtn, document.getElementById('fgArtRow'));
    wireArtUpload('logo', logoUpload, clearLogoBtn);

    // Inline confirmation for Reset defaults (no browser confirm() popup)
    resetCustomiseBtn.addEventListener('click', async () => {
      if (!hostHasAccess() || editingArt) return;
      if (!confirmResetPending) {
        confirmResetPending = true;
        resetCustomiseBtn.textContent = 'Tap again to reset';
        setTimeout(() => {
          confirmResetPending = false;
          resetCustomiseBtn.textContent = 'Reset defaults';
        }, 4000);
        return;
      }
      confirmResetPending = false;
      resetCustomiseBtn.textContent = 'Reset defaults';
      await editArtwork(async () => {
        await store.clearAssets();
        for (const kind of Object.keys(artUrls)) setArtwork(kind, null);
        config = defaultConfig();
        try { localStorage.removeItem('booth-style:public-local'); } catch (_) {}
        applyPublicConfig();
        artStatus.textContent = '';
      }, customiseSaveStamp);
    });

    clearAllSessionsBtn.addEventListener('click', async () => {
      if (!hostHasAccess()) return;
      if (!confirmClearPending) {
        confirmClearPending = true;
        clearAllSessionsBtn.textContent = 'Tap again to clear';
        clearTimer = setTimeout(resetClearConfirmation, 4000);
        return;
      }
      resetClearConfirmation();
      await store.clearSessions();
      await renderSavedSessions();
    });
  }

  async function editArtwork(edit, feedback = artStatus) {
    if (!hostHasAccess() || editingArt) return;
    editingArt = true;
    customiseCloseBtn.disabled = true;
    try {
      await edit();
    } catch (err) {
      feedback.textContent = err.message || 'This artwork could not be changed.';
    } finally {
      editingArt = false;
      customiseCloseBtn.disabled = false;
    }
  }

  function setArtwork(kind, url, name = '') {
    if (artUrls[kind]) URL.revokeObjectURL(artUrls[kind]);
    artUrls[kind] = url;
    config.artNames[kind] = name;
  }

  function wireArtUpload(kind, input, removeBtn, dropRow) {
    const add = (files) => editArtwork(async () => {
      if (!files?.length) return;
      if (files.length > 1) throw new Error('Choose one image at a time.');
      const file = files[0];
      artStatus.textContent = 'Preparing image…';
      const blob = kind === 'logo' ? file : await prepareArtwork(file, kind);
      const url = URL.createObjectURL(blob);
      let persisted;
      try {
        if (kind === 'logo') await loadImage(url);
        persisted = await store.saveAsset(kind, blob, file.name);
      } catch (err) {
        URL.revokeObjectURL(url);
        throw err;
      }
      setArtwork(kind, url, file.name);
      if (kind !== 'logo') config.artPackId = '';
      applyPublicConfig();
      artStatus.textContent = persisted
        ? 'Image saved on this device.'
        : "Browser storage is unavailable. This image works until you reload and won't be kept.";
    });

    input.addEventListener('change', () => {
      const files = Array.from(input.files || []);
      input.value = '';
      return add(files);
    });
    removeBtn.addEventListener('click', () => editArtwork(async () => {
      await store.removeAsset(kind);
      setArtwork(kind, null);
      applyPublicConfig();
      artStatus.textContent = 'Image removed.';
      input.focus({ preventScroll: true });
    }));

    if (!dropRow) return;
    dropRow.addEventListener('dragover', (e) => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = editingArt ? 'none' : 'copy';
      dropRow.classList.toggle('is-drop-target', !editingArt);
    });
    dropRow.addEventListener('dragleave', (e) => {
      if (!dropRow.contains(e.relatedTarget)) dropRow.classList.remove('is-drop-target');
    });
    dropRow.addEventListener('drop', (e) => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      dropRow.classList.remove('is-drop-target');
      return add(Array.from(e.dataTransfer.files));
    });
  }

  // ============ Host-only Customise dialog ============
  function hostHasAccess() {
    return hostUnlocked && customiseDialog.open;
  }

  function resetClearConfirmation() {
    clearTimeout(clearTimer);
    confirmClearPending = false;
    clearAllSessionsBtn.textContent = 'Clear all';
  }

  function showCustomise() {
    syncCustomiseControls();
    syncCustomisePreview();
    customiseDialog.showModal();
    hostUnlocked = true;
    void renderSavedSessions();
    customiseCloseBtn.focus({ preventScroll: true });
  }

  function closeCustomise() {
    if (!customiseDialog.open || editingArt) return;
    hostUnlocked = false;
    customiseDialog.close();
  }

  function hasHostPasscode() {
    try { return localStorage.getItem(HOST_KEY) !== null; }
    catch { return false; }
  }

  function requestHostAccess(mode = 'unlock') {
    const change = mode === 'change';
    if (tryMode) return;
    if (hostAuthDialog.open || (change && !hostHasAccess())) return;
    if (!change && (customiseDialog.open || state.isCapturing || state.isFinalizing
      || handoffSection.classList.contains('visible'))) return;
    if (mode === 'unlock' && !hasHostPasscode()) return;
    hostAttempt++;
    hostMode = mode;
    const choose = mode !== 'unlock';
    hostAuthTitle.textContent = change ? 'Change host passcode' : choose ? 'Set a host passcode' : 'Unlock host controls';
    hostPasscode.autocomplete = choose ? 'new-password' : 'current-password';
    hostPasscode.value = '';
    hostPasscode.disabled = false;
    hostPasscodeConfirm.value = '';
    hostPasscodeConfirm.hidden = !choose;
    hostPasscodeConfirm.disabled = !choose;
    hostConfirmLabel.hidden = !choose;
    hostAuthCancel.hidden = mode === 'setup';
    document.getElementById('hostAuthTry').hidden = mode !== 'setup';
    hostAuthSubmit.disabled = false;
    hostAuthSubmit.textContent = choose ? 'Save passcode' : 'Unlock';
    const passcodeHint = document.getElementById('hostPasscodeHint');
    passcodeHint.hidden = !choose;
    passcodeHint.textContent = mode === 'setup'
      ? 'This protects your settings and saved photos in this browser. Use at least six characters.'
      : 'Use at least six characters.';
    if (choose) hostPasscode.setAttribute('aria-describedby', 'hostPasscodeHint');
    else hostPasscode.removeAttribute('aria-describedby');
    hostAuthMessage.textContent = '';
    hostAuthDialog.showModal();
    hostPasscode.focus();
  }

  async function derivePasscode(passcode, salt) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(passcode), 'PBKDF2', false, ['deriveBits']);
    const bytes = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 200000 }, key, 256);
    return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  hostAuthForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!hostAuthDialog.open || hostAuthSubmit.disabled) return;
    const attempt = hostAttempt;
    const mode = hostMode;
    const passcode = hostPasscode.value;
    const choose = mode !== 'unlock';
    if (choose && (passcode.length < 6 || passcode !== hostPasscodeConfirm.value)) {
      hostAuthMessage.textContent = 'Enter matching passcodes with at least six characters.';
      return;
    }
    if (!choose && Date.now() < retryPasscodeAt) {
      hostAuthMessage.textContent = 'Too many attempts. Wait 30 seconds and try again.';
      return;
    }
    hostAuthSubmit.disabled = true;
    try {
      const saved = localStorage.getItem(HOST_KEY);
      if ((mode === 'setup') !== (saved === null) || (mode === 'change' && !hostHasAccess())) {
        hostAuthDialog.close();
        return;
      }
      const record = saved && JSON.parse(saved);
      const salt = choose ? crypto.getRandomValues(new Uint8Array(16)) : Uint8Array.from(record.salt);
      const hash = await derivePasscode(passcode, salt);
      if (attempt !== hostAttempt || !hostAuthDialog.open) return;
      if (saved !== localStorage.getItem(HOST_KEY) || (mode === 'change' && !hostHasAccess())) {
        hostAuthDialog.close();
        return;
      }
      if (!choose && hash !== record.hash) {
        failedPasscodes++;
        if (failedPasscodes >= 5) {
          retryPasscodeAt = Date.now() + 30000;
          failedPasscodes = 0;
        }
        hostAuthMessage.textContent = retryPasscodeAt > Date.now()
          ? 'Too many attempts. Wait 30 seconds and try again.' : 'Incorrect passcode.';
        hostPasscode.value = '';
        hostPasscode.focus();
        return;
      }
      if (choose) localStorage.setItem(HOST_KEY, JSON.stringify({ salt: Array.from(salt), hash }));
      failedPasscodes = 0;
      retryPasscodeAt = 0;
      hostAuthDialog.close();
      if (mode !== 'change') showCustomise();
    } catch (_) {
      if (attempt === hostAttempt && hostAuthDialog.open) {
        hostAuthMessage.textContent = 'Host access needs browser storage and a secure page.';
      }
    } finally {
      if (attempt === hostAttempt) hostAuthSubmit.disabled = false;
    }
  });
  hostAuthCancel.addEventListener('click', () => {
    if (hostMode !== 'setup') hostAuthDialog.close();
  });
  hostAuthDialog.addEventListener('cancel', (e) => {
    if (hostMode === 'setup') e.preventDefault();
  });
  hostAuthDialog.addEventListener('close', () => {
    if (hostAuthDialog.open) return;
    hostPasscode.value = '';
    hostPasscodeConfirm.value = '';
  });
  document.getElementById('hostPasscodeChange').addEventListener('click', () => requestHostAccess('change'));
  customiseBtn.addEventListener('click', () => requestHostAccess());
  customiseCloseBtn.addEventListener('click', closeCustomise);
  customiseDialog.addEventListener('cancel', (e) => {
    if (editingArt) e.preventDefault();
  });
  customiseDialog.addEventListener('dragover', (e) => {
    if (e.defaultPrevented || !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'none';
  });
  customiseDialog.addEventListener('drop', (e) => {
    if (e.dataTransfer.files.length) e.preventDefault();
  });
  customiseDialog.addEventListener('click', (e) => {
    if (e.target !== customiseDialog) return;
    const rect = customiseDialog.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
      closeCustomise();
    }
  });
  customiseDialog.addEventListener('close', () => {
    if (customiseDialog.open) return;
    hostUnlocked = false;
    savedRender++;
    revokeSavedThumbs();
    savedSessionsList.replaceChildren();
    resetClearConfirmation();
    if (!customiseBtn.disabled) customiseBtn.focus({ preventScroll: true });
    else startBtn.focus({ preventScroll: true });
  });

  // Hold the event title for 1.5 seconds to open the host passcode prompt.
  let holdTimer = null;
  function cancelHold() {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    hostHoldTarget.classList.remove('is-holding');
  }

  hostHoldTarget.addEventListener('pointerdown', (e) => {
    if (tryMode || (e.button && e.button !== 0)) return;
    if (state.isCapturing || state.isFinalizing || handoffSection.classList.contains('visible')) return;
    hostHoldTarget.classList.add('is-holding');
    holdTimer = setTimeout(() => {
      cancelHold();
      requestHostAccess();
    }, HOLD_OPEN_MS);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => {
    hostHoldTarget.addEventListener(ev, cancelHold);
  });

  // Keyboard shortcut: press C when idle to open Customise
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (customiseDialog.open || hostAuthDialog.open || handoffSection.classList.contains('visible')) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'c' || e.key === 'C') {
      e.preventDefault();
      requestHostAccess();
    }
  });

  // ============ Saved sessions on this device (host-only view inside Customise) ============
  function revokeSavedThumbs() {
    for (const url of savedThumbUrls) URL.revokeObjectURL(url);
    savedThumbUrls = [];
  }

  const sessionTimeFmt = new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });

  async function renderSavedSessions() {
    if (!hostHasAccess()) return;
    const render = ++savedRender;
    const sessions = await store.listSessions();
    if (render !== savedRender || !hostHasAccess()) return;
    revokeSavedThumbs();
    savedCountBadge.textContent = String(sessions.length);
    savedCountBadge.hidden = sessions.length === 0;
    clearAllSessionsBtn.hidden = sessions.length === 0;

    if (store.isUnavailable()) {
      savedSessionsSummary.textContent = 'Browser storage is unavailable in this window. Sessions stay here until you reload.';
    } else if (store.memoryOnlyCount()) {
      const n = store.memoryOnlyCount();
      savedSessionsSummary.textContent = `${n} ${n === 1 ? 'session' : 'sessions'} could not be fully stored. Anything you haven’t saved is lost on reload.`;
    } else {
      savedSessionsSummary.textContent = sessions.length
        ? `${sessions.length} recent ${sessions.length === 1 ? 'session' : 'sessions'} kept privately in this browser (up to ${MAX_LOCAL_SESSIONS}).`
        : 'Recent sessions stay in this browser so you can save them later.';
    }

    savedSessionsList.replaceChildren();
    if (!sessions.length) {
      const empty = document.createElement('p');
      empty.className = 'saved-empty';
      empty.textContent = 'No sessions saved on this device yet. Finished strips and GIFs will appear here automatically.';
      savedSessionsList.appendChild(empty);
      return;
    }

    for (const item of sessions) {
      const row = document.createElement('article');
      row.className = 'saved-session-row';

      const thumb = document.createElement('img');
      thumb.className = 'saved-session-thumb';
      thumb.alt = `Photo strip from ${item.eventName || 'session'}`;
      const thumbBlob = item.thumbBlob || item.stripBlob;
      if (thumbBlob) {
        const url = URL.createObjectURL(thumbBlob);
        savedThumbUrls.push(url);
        thumb.src = url;
      }

      const info = document.createElement('div');
      info.className = 'saved-session-info';
      const heading = document.createElement('strong');
      heading.textContent = sessionTimeFmt.format(new Date(item.createdAt));
      const meta = document.createElement('span');
      meta.textContent = `${item.eventName || 'Photobooth'}${item.gifBlob ? ' · Strip + GIF' : ' · Strip'}`;
      info.append(heading, meta);

      const actions = document.createElement('div');
      actions.className = 'saved-session-actions';

      const prefix = slugify(item.eventName || EVENT?.name || 'photobooth');
      const stamp = new Date(item.createdAt).toISOString().replace(/[:.]/g, '-').slice(0, 19);

      if (item.stripBlob) {
        const saveStripBtn = document.createElement('button');
        saveStripBtn.type = 'button';
        saveStripBtn.className = 'ghost btn-sm';
        saveStripBtn.textContent = 'Save strip';
        const stripName = `${prefix}-strip-${stamp}.jpg`;
        const stripFile = new File([item.stripBlob], stripName, { type: 'image/jpeg' });
        saveStripBtn.addEventListener('click', async () => {
          if (!hostHasAccess()) return;
          const res = await shareOrDownloadFile(stripFile, item.stripBlob, stripName, item.eventName || 'Photo strip');
          if (res.outcome === 'share-failed') triggerDownload(item.stripBlob, stripName);
        });
        actions.appendChild(saveStripBtn);
      }

      if (item.gifBlob) {
        const saveGifBtn = document.createElement('button');
        saveGifBtn.type = 'button';
        saveGifBtn.className = 'ghost btn-sm';
        saveGifBtn.textContent = 'Save GIF';
        const gifName = `${prefix}-replay-${stamp}.gif`;
        const gifFile = new File([item.gifBlob], gifName, { type: 'image/gif' });
        saveGifBtn.addEventListener('click', async () => {
          if (!hostHasAccess()) return;
          const res = await shareOrDownloadFile(gifFile, item.gifBlob, gifName, item.eventName || 'GIF replay');
          if (res.outcome === 'share-failed') triggerDownload(item.gifBlob, gifName);
        });
        actions.appendChild(saveGifBtn);
      }

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'ghost btn-sm btn-danger-text';
      removeBtn.textContent = 'Remove';
      const files = item.gifBlob ? 'strip and GIF' : 'strip';
      const removeLabel = `Remove ${files} from ${heading.textContent}`;
      removeBtn.setAttribute('aria-label', removeLabel);
      let removeTimer = null;
      function resetRemoveConfirmation() {
        clearTimeout(removeTimer);
        removeTimer = null;
        removeBtn.textContent = 'Remove';
        removeBtn.setAttribute('aria-label', removeLabel);
      }
      removeBtn.addEventListener('click', async () => {
        if (!hostHasAccess()) return;
        if (removeTimer === null) {
          removeBtn.textContent = `Tap again to remove ${files}`;
          removeBtn.setAttribute('aria-label', `Tap again to ${removeLabel.toLowerCase()}`);
          removeTimer = setTimeout(resetRemoveConfirmation, 4000);
          return;
        }
        resetRemoveConfirmation();
        removeBtn.disabled = true;
        await store.deleteSession(item.id);
        await renderSavedSessions();
      });
      actions.appendChild(removeBtn);

      row.append(thumb, info, actions);
      savedSessionsList.appendChild(row);
    }
  }

  // ============ On-device session finalization & save screen ============
  window.finalizeSession = async function finalizeSession(gifPromise, token, gifExpected) {
    state.isFinalizing = true;
    state.canDismiss = false;
    doneBtn.disabled = true;
    downloadBtn.disabled = true;
    downloadGifBtn.hidden = !gifExpected;
    downloadGifBtn.disabled = true;
    directDownloadRow.hidden = true;
    directGifBtn.hidden = true;
    saveFeedback.textContent = '';

    refreshStartBtn();
    window.refreshAppTabs();

    resultTitle.textContent = 'Printing your strip…';
    resultTitle.tabIndex = -1;
    resultNote.textContent = tryMode ? '' : 'Photos stay on this device.';
    handoffStatus.textContent = 'Preparing your strip…';
    handoffSection.classList.add('visible');
    document.querySelector('.app').inert = true;
    resultTitle.focus();

    printer.minMs = 2200;
    Object.assign(printer, { uploaded: 0.4, done: false });

    if (gifExpected) {
      gifOutput.classList.add('visible');
      encodingState.classList.add('active');
      gifPreview.style.display = 'none';
      encodingText.textContent = 'Preparing GIF…';
      progressFill.style.width = '0%';
      saveGifLabel.textContent = 'Preparing GIF…';
    } else {
      gifOutput.classList.remove('visible');
    }

    try {
      const { jpg, thumb } = await composeStrip();
      if (!jpg || !thumb) throw new Error('Photo composition failed.');

      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const prefix = EVENT?.filenamePrefix || 'photobooth';
      const stripName = `${prefix}-strip-${stamp}.jpg`;
      const stripFile = new File([jpg], stripName, { type: 'image/jpeg' });

      const session = {
        id: token,
        createdAt: Date.now(),
        eventName: EVENT?.name || 'Photobooth',
        styleId: sessionStyle()?.id || config.defaultStyle,
        stamp,
        prefix,
        stripName,
        stripBlob: jpg,
        stripFile,
        thumbBlob: thumb,
        gifName: `${prefix}-replay-${stamp}.gif`,
        gifBlob: null,
        gifFile: null,
      };
      activeSession = session;

      showResultStrip(jpg);
      printer.uploaded = 1;
      finishPrint();

      // Strip is ready to save immediately — do not wait for GIF encoding.
      const shareSupported = canShareFile(stripFile);
      state.isFinalizing = false;
      state.canDismiss = true;
      doneBtn.disabled = false;
      downloadBtn.disabled = false;
      saveStripLabel.textContent = shareSupported ? 'Save or AirDrop strip' : 'Save strip';
      handoffStatus.textContent = shareSupported
        ? 'Choose AirDrop or Save Image in the share sheet.'
        : '';
      directDownloadRow.hidden = !shareSupported;
      resultTitle.textContent = 'Your strip is ready';
      restartAutoReset();

      // Persist locally for the host's "Saved on this device" list (best effort).
      pendingSaves++;
      const saved = store.saveSession({
        id: session.id,
        createdAt: session.createdAt,
        eventName: session.eventName,
        styleId: session.styleId,
        stripBlob: jpg,
        thumbBlob: thumb,
        gifBlob: null,
      });

      void gifPromise.then((gifBlob) => {
        void saved.then(() => gifBlob && store.updateSessionGif(session.id, gifBlob)).finally(() => {
          pendingSaves--;
          refreshHeaderLinks();
        });
        if (state.sessionToken !== token || activeSession !== session) return;
        if (gifBlob) {
          session.gifBlob = gifBlob;
          session.gifFile = new File([gifBlob], session.gifName, { type: 'image/gif' });
          state.gifBlob = gifBlob;
          if (state.gifBlobUrl) URL.revokeObjectURL(state.gifBlobUrl);
          state.gifBlobUrl = URL.createObjectURL(gifBlob);
          gifPreview.src = state.gifBlobUrl;
          gifPreview.hidden = false;
          gifPreview.style.display = 'block';
          encodingState.classList.remove('active');
          downloadGifBtn.hidden = false;
          downloadGifBtn.disabled = false;
          const canShareGif = canShareFile(session.gifFile);
          saveGifLabel.textContent = canShareGif ? 'Save or AirDrop GIF' : 'Save GIF';
          directGifBtn.hidden = !canShareGif;
        } else if (gifExpected) {
          encodingState.classList.remove('active');
          gifOutput.classList.remove('visible');
          downloadGifBtn.hidden = true;
          resultNote.textContent = 'Your photo strip is ready. GIF replay was unavailable for this session.';
        }
      }).catch((err) => {
        console.error('Local GIF encoding failed:', err);
        if (state.sessionToken !== token || activeSession !== session) return;
        encodingState.classList.remove('active');
        gifOutput.classList.remove('visible');
        downloadGifBtn.hidden = true;
      });
    } catch (err) {
      console.error('Preparing strip failed:', err);
      state.isFinalizing = false;
      state.canDismiss = true;
      doneBtn.disabled = false;
      resultTitle.textContent = 'Couldn’t prepare your strip.';
      resultNote.textContent = 'Tap Done and try another session.';
      handoffStatus.textContent = '';
    }

    window.refreshAppTabs();
    refreshStartBtn();
  };

  // Focus trap inside result dialog
  handoffSection.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const controls = [...handoffSection.querySelectorAll('button:not(:disabled), a[href]')].filter((el) => el.getClientRects().length);
    if (!controls.length) { event.preventDefault(); return; }
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === resultTitle)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  // The kiosk timer would throw away a visitor's unsaved photos.
  function restartAutoReset() {
    if (!tryMode) scheduleAutoReset(RESULT_RESET_S);
  }

  // Save & Share button handlers
  async function shareFromResult(...args) {
    const token = state.sessionToken;
    clearAutoReset();
    const res = await shareOrDownloadFile(...args);
    if (state.sessionToken !== token) return null;
    restartAutoReset();
    return res;
  }

  handoffAutoReset.addEventListener('click', restartAutoReset);

  downloadBtn.addEventListener('click', async () => {
    if (!activeSession?.stripBlob) return;
    downloadBtn.disabled = true;
    saveFeedback.textContent = '';
    const res = await shareFromResult(
      activeSession.stripFile,
      activeSession.stripBlob,
      activeSession.stripName,
      activeSession.eventName,
    );
    if (!res) return;
    downloadBtn.disabled = false;
    if (res.outcome === 'shared') {
      saveFeedback.textContent = 'Strip shared.';
    } else if (res.outcome === 'downloaded') {
      saveFeedback.textContent = 'Strip downloaded to this device.';
    } else if (res.outcome === 'share-failed') {
      directDownloadRow.hidden = false;
      saveFeedback.textContent = 'Couldn’t open the share sheet. Use Download strip file below.';
    }
  });

  downloadGifBtn.addEventListener('click', async () => {
    if (!activeSession?.gifBlob) return;
    downloadGifBtn.disabled = true;
    saveFeedback.textContent = '';
    const res = await shareFromResult(
      activeSession.gifFile,
      activeSession.gifBlob,
      activeSession.gifName,
      `${activeSession.eventName} GIF`,
    );
    if (!res) return;
    downloadGifBtn.disabled = false;
    if (res.outcome === 'shared') {
      saveFeedback.textContent = 'GIF shared.';
    } else if (res.outcome === 'downloaded') {
      saveFeedback.textContent = 'GIF downloaded to this device.';
    } else if (res.outcome === 'share-failed') {
      directDownloadRow.hidden = false;
      directGifBtn.hidden = false;
      saveFeedback.textContent = 'Couldn’t open the share sheet. Use Download GIF file below.';
    }
  });

  directStripBtn.addEventListener('click', () => {
    if (!activeSession?.stripBlob) return;
    triggerDownload(activeSession.stripBlob, activeSession.stripName);
    restartAutoReset();
    saveFeedback.textContent = 'Strip downloaded to this device.';
  });

  directGifBtn.addEventListener('click', () => {
    if (!activeSession?.gifBlob) return;
    triggerDownload(activeSession.gifBlob, activeSession.gifName);
    restartAutoReset();
    saveFeedback.textContent = 'GIF downloaded to this device.';
  });

  startBtn.addEventListener('click', () => {
    if (customiseDialog.open || hostAuthDialog.open || editingArt || (!tryMode && !hasHostPasscode())) return;
    startSession();
  });
  resetBtn.addEventListener('click', () => {
    activeSession = null;
    resetSession();
  });
  doneBtn.addEventListener('click', () => {
    activeSession = null;
    resetSession();
  });

  window.addEventListener('beforeunload', (e) => {
    if (state.isCapturing || state.isFinalizing || replayEncoding || replayQueue.length) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // ============ Header links ============
  const headerLinks = document.querySelectorAll('.privacy-link');
  const refreshCaptureControls = window.refreshStartBtn;
  function refreshHeaderLinks() {
    const unsaved = Boolean(state.photos.length || replayEncoding || replayQueue.length || pendingSaves || store.memoryOnlyCount());
    headerLinks.forEach((link) => { link.hidden = unsaved; });
  }
  window.refreshStartBtn = () => {
    refreshCaptureControls();
    refreshHeaderLinks();
  };

  // ============ Boot ============
  async function initPublicMode() {
    config = tryMode ? tryConfig() : loadSavedConfig();
    buildCustomiseOptions();
    bindCustomiseInputs();
    if (!tryMode && !hasHostPasscode()) requestHostAccess('setup');
    // Back/forward can restore this page with the last visitor's photos in memory.
    if (tryMode) window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

    // Load persisted custom art from IndexedDB (if any) before first paint of strip.
    const savedAssets = await store.loadAssets();
    for (const asset of savedAssets) {
      if (['bg', 'fg', 'logo'].includes(asset.key) && asset.blob) {
        artUrls[asset.key] = URL.createObjectURL(asset.blob);
        if (asset.name) config.artNames[asset.key] = asset.name;
      }
    }

    applyPublicConfig({ save: false });

    refreshStartBtn();
    initCameraLifecycle();
    startCamera('init');
    preloadGifWorker();
  }

  void initPublicMode();
})();
