// ============ Active event ============
// The server combines the configured event folder and saved organiser settings.
let EVENT = null;
// The strip style the picker has selected (one of EVENT.styles). A session
// freezes its own copy in state.sessionStyle at Start — see sessionStyle().
let STYLE = null;
const pendingArt = new Set();

// An event either lists guest-pickable `styles` (each with its own layout
// and art), or has a single top-level `layout` + `art`. Both are
// normalized to EVENT.styles here. A style's layout/art are merged over the
// top-level ones, so shared keys (W/H, icon, scrim...) can live at the top.
async function loadEvent() {
  const r = await fetch('/event/config.json', { cache: 'no-cache' });
  if (!r.ok) throw Object.assign(new Error(`event config fetch failed: ${r.status}`), { status: r.status });
  return normalizeEvent(await r.json());
}

function normalizeEvent(cfg) {
  const list = cfg.styles?.length ? cfg.styles : [{ id: 'default', label: '', designs: cfg.designs }];
  cfg.styles = list.map((s) => {
    const L = { ...cfg.layout, ...s.layout };
    if (cfg.strip?.text?.plain) Object.assign(L, plainStripLayout(L.COUNT));
    L.COLS = L.COLS || 1;
    L.COUNT = L.COUNT || 3;
    L.ROWS = Math.ceil(L.COUNT / L.COLS);
    const total = L.HEADER_H + L.PHOTO_H * L.ROWS + L.PHOTO_GAP * (L.ROWS - 1) + L.FOOTER_H;
    if (total !== L.H) {
      // The bands must tile the strip exactly, or the photos won't land in the
      // artwork's windows. Loud, because it's always a config typo.
      console.error(`style "${s.id}" layout bands add up to ${total}, not H=${L.H} — check events/${cfg.slug}/config.json`);
    }
    L.PHOTO_W = (L.W - L.SIDE_PAD * 2 - L.PHOTO_GAP * (L.COLS - 1)) / L.COLS;
    const art = { ...cfg.art, ...s.art };
    const pack = findArtPack(art.preset);
    if (pack) {
      if (L.W * 16 !== L.H * 9) {
        console.error(`style "${s.id}" uses artwork pack "${art.preset}" but its layout is ${L.W}×${L.H}, not 9:16 — the pack will be cropped; check events/${cfg.slug}/config.json`);
      }
      Object.assign(art, { bg: pack.bg, fg: pack.fg, bgZoom: 1, scrimTone: pack.scrimTone });
      L.headerTextColor = L.footerTextColor = pack.ink;
    } else if (art.preset) {
      console.warn(`Unknown artwork pack "${art.preset}" for style "${s.id}"`);
      delete art.preset;
    }
    const designs = !pack && s.designs?.length > 1
      ? s.designs.map((d) => ({ ...art, id: d.id, bg: d.bg || null, fg: d.fg || null }))
      : null;
    const normalized = { ...s, layout: L, art: designs ? designs[0] : art };
    if (designs) normalized.designs = designs;
    else delete normalized.designs;
    return normalized;
  });
  const { W, H } = cfg.styles[0].layout;
  if (cfg.styles.some((s) => s.layout.W * H !== s.layout.H * W)) {
    // The wall, the print screen and --strip-ratio assume one aspect ratio.
    console.error(`event styles have different W×H ratios — check events/${cfg.slug}/config.json`);
  }
  return cfg;
}

// Photo windows in strip pixels, row-major. composeStrip() draws into these
// and the live preview positions its slots from them — one source of truth.
function photoRects(L) {
  const rects = [];
  for (let i = 0; i < L.COUNT; i++) {
    const row = Math.floor(i / L.COLS), col = i % L.COLS;
    rects.push({
      x: L.SIDE_PAD + col * (L.PHOTO_W + L.PHOTO_GAP),
      y: L.HEADER_H + row * (L.PHOTO_H + L.PHOTO_GAP),
      w: L.PHOTO_W,
      h: L.PHOTO_H,
    });
  }
  return rects;
}

// The style a composite should use: the session's frozen copy while one is
// running or its photos are still around, else the picker's.
function sessionStyle() {
  return state.sessionStyle || STYLE;
}

function resolveArtUrl(src) {
  if (!src) return null;
  return /^(data:|blob:|https?:|\.\/|\/)/.test(src) ? src : `/event/${src}`;
}

function contrastInk(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#111114';
  const n = parseInt(m[1], 16);
  const chan = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * chan[0] + 0.7152 * chan[1] + 0.0722 * chan[2];
  const onWhite = 1.05 / (lum + 0.05);
  const onDark = (lum + 0.05) / 0.05;
  return onDark >= onWhite ? '#000000' : '#ffffff';
}

function formatStripDate(isoStr) {
  if (!isoStr) return '';
  const d = new Date(`${isoStr}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd} · ${mm} · ${d.getFullYear()}`;
}

function syncStripDate() {
  stripDate.textContent = EVENT?.strip?.showDate === false ? '' : formatStripDate(inputDate.value);
}

// Pushes the config into the page chrome and the (hidden) branding inputs that
// syncPreview()/composeStrip() read from, then selects the starting strip
// style (the last one picked on this device, else config.defaultStyle).
function applyEvent(cfg) {
  EVENT = cfg;
  const root = document.documentElement;

  document.title = `${cfg.name} — Photobooth`;
  root.style.setProperty('--accent', cfg.accent);
  root.style.setProperty('--accent-ink', contrastInk(cfg.accent));
  root.style.setProperty('--page-bg', cfg.page?.background || '');
  root.dataset.theme = cfg.theme === 'dark' ? 'dark' : 'light';
  try { localStorage.setItem('booth-theme', root.dataset.theme); } catch (_) {}

  const page = cfg.page || {};
  const pageTagEl = document.getElementById('pageTag');
  if (pageTagEl) {
    pageTagEl.textContent = page.tag || '';
    pageTagEl.hidden = !page.tag;
  }
  const pageHostEl = document.getElementById('pageHost');
  if (pageHostEl) pageHostEl.textContent = page.host || '';
  const headline = document.getElementById('pageHeadline');
  headline.textContent = (page.headline || [cfg.name]).join(' ');

  const strip = cfg.strip || {};
  inputTag.value = strip.tag || '';
  inputTitle.value = strip.title || cfg.name;
  inputSubtitle.value = strip.subtitle || '';
  inputFooter.value = strip.caption || '';
  inputDate.value = cfg.date;
  frameStyle.value = strip.frame || 'minimal';
  accentColor.value = cfg.accent;
  accentHex.value = cfg.accent;

  const art = cfg.art || {};
  // White header/footer scrim baked into the export. Only for art that needs
  // it behind dark text; it washes out white footer text on dark art.
  bgScrimToggle.checked = art.scrim ?? true;

  buildStylePicker(cfg.styles);
  applyStyle(startingStyle(cfg));

  if (art.emojiIcon) setEmojiIcon(art.emojiIcon);
  refreshStartBtn();
}

function startingStyle(cfg) {
  const saved = (() => { try { return localStorage.getItem(`booth-style:${cfg.slug}`); } catch (_) { return null; } })();
  return cfg.styles.find((s) => s.id === saved)
    || cfg.styles.find((s) => s.id === cfg.defaultStyle)
    || cfg.styles[0];
}

function savedDesign(slug, styleId) {
  try { return localStorage.getItem(`booth-design:${slug}:${styleId}`); } catch (_) { return null; }
}

// Points the preview, the camera box and the art at one strip style (and optional design).
// The preview's slot positions and band sizes are computed from the same layout
// numbers composeStrip() draws with.
function applyStyle(style, designId) {
  const baseStyle = EVENT?.styles?.find((s) => s.id === style.id) || style;
  const wanted = designId ?? style.designId ?? (EVENT ? savedDesign(EVENT.slug, baseStyle.id) : null);
  const design = baseStyle.designs?.find((d) => d.id === wanted) || baseStyle.designs?.[0] || null;
  const art = design || style.art || {};
  STYLE = design ? { ...baseStyle, designId: design.id, art } : { ...baseStyle, art };
  const root = document.documentElement;
  const L = STYLE.layout;
  const pct = (n, of) => `${(n / of) * 100}%`;

  state.bgDataUrl = resolveArtUrl(art.bg);
  state.fgDataUrl = resolveArtUrl(art.fg);

  root.style.setProperty('--strip-ratio', `${L.W} / ${L.H}`);
  root.style.setProperty('--strip-header', pct(L.HEADER_H, L.H));
  root.style.setProperty('--strip-footer', pct(L.FOOTER_H, L.H));
  // Preview footer text sits where composeStrip() draws it: the date's
  // baseline is dateY into the footer. Padding % is of the strip's width.
  root.style.setProperty('--strip-footer-pad', pct(Math.max(0, L.FOOTER_H - (L.dateY ?? 260) - 6), L.W));
  // Must match drawZoomedCover()'s zoom: inset% = -(zoom-1)/2*100.
  root.style.setProperty('--strip-bg-inset', `${-((art.bgZoom ?? 1) - 1) / 2 * 100}%`);
  root.style.setProperty('--strip-footer-text', L.footerTextColor || (art.bg || art.fg ? '#ffffff' : 'var(--accent)'));
  root.style.setProperty('--strip-paper', art.paperColor || '#ffffff');
  root.style.setProperty('--strip-header-text', L.headerTextColor || '');
  // The live camera is cropped to the photo's shape, so what a guest sees
  // framed is exactly what lands in the strip (drawCoveredImage center-crops
  // the same way the camera box's object-fit: cover does).
  root.style.setProperty('--cam-ratio', String(L.PHOTO_W / L.PHOTO_H));

  const rects = photoRects(L);
  slots.forEach((slot, i) => {
    const r = rects[i];
    slot.hidden = !r;
    dots[i].hidden = !r;
    if (!r) return;
    slot.style.left = pct(r.x, L.W);
    slot.style.top = pct(r.y, L.H);
    slot.style.width = pct(r.w, L.W);
    slot.style.height = pct(r.h, L.H);
  });

  stylePicker.querySelectorAll('.style-choice').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.style === baseStyle.id));
  });
  syncDesignPicker(baseStyle, design?.id);
  try {
    localStorage.setItem(`booth-style:${EVENT.slug}`, baseStyle.id);
    if (design) localStorage.setItem(`booth-design:${EVENT.slug}:${baseStyle.id}`, design.id);
  } catch (_) {}
  syncPreview();
  refreshStripResolutionWarning();
}

// Small design thumbnails appear only when the active strip size has more than one design.
function syncDesignPicker(style, activeDesignId) {
  const existing = [...stylePicker.querySelectorAll('.design-picker')];
  const designs = style.designs;
  if (!designs || designs.length < 2) {
    existing.forEach((el) => el.remove());
    return;
  }
  let row = existing[0];
  if (!row) {
    row = document.createElement('div');
    row.className = 'design-picker';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Choose a design');
    stylePicker.appendChild(row);
  }
  if (row.dataset.forStyle !== style.id || row.children?.length !== designs.length) {
    row.dataset.forStyle = style.id;
    row.replaceChildren();
    const L = style.layout;
    const rects = photoRects(L);
    designs.forEach((d, index) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'design-choice';
      b.dataset.design = d.id;
      const sizeName = style.label || 'Strip';
      b.setAttribute('aria-label', `${sizeName} design ${index + 1} of ${designs.length}`);
      b.title = `Design ${index + 1}`;

      const thumb = document.createElement('span');
      thumb.className = 'design-thumb';
      thumb.style.aspectRatio = `${L.W} / ${L.H}`;
      thumb.style.backgroundColor = d.paperColor || '#ffffff';

      if (d.bg) {
        const bg = document.createElement('span');
        bg.className = 'design-thumb-bg';
        thumb.appendChild(bg);
      }
      for (const r of rects) {
        const w = document.createElement('i');
        w.style.left = `${(r.x / L.W) * 100}%`;
        w.style.top = `${(r.y / L.H) * 100}%`;
        w.style.width = `${(r.w / L.W) * 100}%`;
        w.style.height = `${(r.h / L.H) * 100}%`;
        thumb.appendChild(w);
      }
      if (d.fg) {
        const fg = document.createElement('img');
        fg.className = 'design-thumb-fg';
        fg.alt = '';
        thumb.appendChild(fg);
      }
      b.appendChild(thumb);
      b.addEventListener('click', () => {
        if (state.isCapturing || state.photos.length) return;
        applyStyle(style, d.id);
      });
      row.appendChild(b);
    });
  }
  stylePicker.querySelectorAll('.design-choice').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.design === activeDesignId));
  });
  paintDesignThumbs();
  refreshStylePicker();
}

function paintDesignThumbs() {
  stylePicker.querySelectorAll('.design-choice').forEach((b) => {
    const design = STYLE.designs?.find((d) => d.id === b.dataset.design);
    const bg = b.querySelector('.design-thumb-bg');
    const fg = b.querySelector('.design-thumb-fg');
    const bgUrl = resolveArtUrl(design?.bg);
    const fgUrl = resolveArtUrl(design?.fg);
    if (bg && bgUrl && !pendingArt.has(bgUrl)) bg.style.backgroundImage = `url(${bgUrl})`;
    if (fg && fgUrl && !pendingArt.has(fgUrl) && fg.getAttribute('src') !== fgUrl) fg.src = fgUrl;
  });
}

function buildStylePicker(styles) {
  stylePicker.replaceChildren();
  if (styles.length < 2) return;
  for (const s of styles) {
    const L = s.layout;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'style-choice';
    b.dataset.style = s.id;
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
    label.textContent = s.label || s.id;
    b.append(icon, label);
    b.addEventListener('click', () => {
      if (state.isCapturing || state.photos.length) return;
      applyStyle(s);
    });
    stylePicker.appendChild(b);
  }
  refreshStylePicker();
}

// Locked while a session runs or its photos are still on screen: switching
// then would strand a half-taken session (the camera-error resume path
// keeps partial photos for the next Start).
function refreshStylePicker() {
  const locked = state.isCapturing || state.photos.length > 0;
  stylePicker.querySelectorAll('button').forEach((b) => { b.disabled = locked; });
}

// Draws the emoji with the device's own emoji font (Apple Color Emoji on the
// iPad/Mac) and uses it as the tab + home-screen icon. The art.icon PNG in
// <head> is the fallback until this runs, or if the canvas draws nothing.
function setEmojiIcon(emoji) {
  const size = 180;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `${size * 0.82}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  g.fillText(emoji, size / 2, size * 0.54);
  if (!g.getImageData(size / 2, size / 2, 1, 1).data[3]) return; // no emoji font
  const url = c.toDataURL('image/png');
  document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]').forEach((l) => { l.href = url; });
}

// ============ Customization handlers ============
function syncPreview() {
  stripTag.textContent = inputTag.value;
  stripTitle.textContent = inputTitle.value;
  stripSubtitle.textContent = inputSubtitle.value;
  stripFooter.textContent = inputFooter.value;
  syncStripDate();

  // Frame style
  stripPreview.className = `photo-strip frame-${frameStyle.value}`;

  // Accent color
  stripPreview.style.setProperty('--strip-text', accentColor.value);
  document.documentElement.style.setProperty('--accent', accentColor.value);
  document.documentElement.style.setProperty('--accent-ink', contrastInk(accentColor.value));
  accentHex.value = accentColor.value;

  // Background image — set on the dedicated zoom layer, not the strip
  // itself (see .strip-bg-layer / drawZoomedCover in composeStrip()).
  if (state.bgDataUrl) {
    stripBgLayer.style.backgroundImage = `url(${state.bgDataUrl})`;
    stripPreview.classList.add('has-bg');
  } else {
    stripBgLayer.style.backgroundImage = '';
    stripPreview.classList.remove('has-bg');
  }
  stripPreview.classList.toggle('has-scrim', !!state.bgDataUrl && bgScrimToggle.checked);
  stripPreview.classList.toggle('scrim-dark', STYLE?.art?.scrimTone === 'dark');

  // Custom overlays carry their own title. Preset stickers leave room for text.
  if (state.fgDataUrl) {
    fgOverlayImg.src = state.fgDataUrl;
    fgOverlayImg.hidden = false;
    fgOverlayImg.style.display = 'block';
  } else {
    fgOverlayImg.hidden = true;
    fgOverlayImg.style.display = 'none';
  }
  stripPreview.classList.toggle('has-fg', !!state.fgDataUrl && !STYLE?.art?.preset);

  const eventText = eventStripText();
  stripTitle.hidden = !!eventText || !stripShowsName();
  stripDate.style.visibility = eventText ? 'hidden' : '';
  if (STYLE) syncEventTextPreview(stripPreview, STYLE.layout, eventText);
  window.onBoothPreviewSync?.();
}

[inputTag, inputTitle, inputSubtitle, inputFooter, inputDate, frameStyle, accentColor, bgScrimToggle].forEach(el => {
  el.addEventListener('input', syncPreview);
});

accentHex.addEventListener('change', () => {
  if (/^#[0-9A-Fa-f]{6}$/.test(accentHex.value)) {
    accentColor.value = accentHex.value;
    syncPreview();
  }
});

// Public mode decodes, saves and applies uploads itself (public-mode.js); a
// second writer here could put an unreadable file back into state.
const isPublicBooth = document.body.classList.contains('public-booth');

logoUpload.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file || isPublicBooth) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    state.logoDataUrl = ev.target.result;
    logoImg.src = state.logoDataUrl;
    logoImg.hidden = false;
    logoImg.style.display = 'block';
  };
  reader.readAsDataURL(file);
});

bgUpload.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file || isPublicBooth) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    state.bgDataUrl = ev.target.result;
    syncPreview();
  };
  reader.readAsDataURL(file);
});

fgUpload.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file || isPublicBooth) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    state.fgDataUrl = ev.target.result;
    syncPreview();
  };
  reader.readAsDataURL(file);
});
