// ============ Strip compositing ============
const PLAIN_BANDS = {
  2: { SIDE_PAD: 48, HEADER_H: 48, PHOTO_H: 780, PHOTO_GAP: 16, FOOTER_H: 296 },
  3: { SIDE_PAD: 48, HEADER_H: 48, PHOTO_H: 540, PHOTO_GAP: 16, FOOTER_H: 220 },
  4: { SIDE_PAD: 48, HEADER_H: 48, PHOTO_H: 760, PHOTO_GAP: 16, FOOTER_H: 336 },
};
const PLAIN_TYPE = { font: 'Bricolage Grotesque', weight: 700, ink: '#17161a' };

function plainStripLayout(count) {
  const COUNT = Object.hasOwn(PLAIN_BANDS, count) ? count : 3;
  return { W: 1080, H: 1920, COUNT, COLS: COUNT === 4 ? 2 : 1, ...PLAIN_BANDS[COUNT] };
}

let plainStripFonts;
function loadPlainStripFonts() {
  return plainStripFonts ??= Promise.all(
    [`${PLAIN_TYPE.weight} 80px "${PLAIN_TYPE.font}"`, '500 40px Figtree']
      .map((font) => document.fonts?.load(font))
  ).then(() => { if (STYLE && eventStripTextSettings()?.plain) syncPreview(); }, () => {});
}

function normalizeStripResolution(value) {
  return value === 'high' || value === 'print' ? value : 'standard';
}

function stripExportSize({ W, H }, resolution) {
  if (resolution === 'print') {
    const width = 600;
    const height = 1800;
    return { width, height, scale: Math.min(width / W, height / H) };
  }
  // Limit added pixels on iPad while preserving the native size of existing event artwork.
  const scale = resolution === 'high'
    ? Math.max(1, Math.min(4 / 3, 4096 / Math.max(W, H), Math.sqrt(4_000_000 / (W * H))))
    : 1;
  return { width: Math.floor(W * scale), height: Math.floor(H * scale), scale };
}

function refreshStripResolutionWarning() {
  const warning = document.getElementById('stripResolutionWarning');
  if (!warning) return;
  const layout = sessionStyle()?.layout;
  let message = '';
  if (layout && isCameraLive() && video.videoHeight > 0) {
    const { scale } = stripExportSize(layout, EVENT.strip?.resolution);
    if (video.videoWidth < Math.ceil(layout.PHOTO_W * scale) || video.videoHeight < Math.ceil(layout.PHOTO_H * scale)) {
      message = 'Camera resolution is low for this setting. Photos may look soft.';
    }
  }
  if (warning.textContent !== message) warning.textContent = message;
}

// The preview and export share the selected layout's dimensions. Returns
// { jpg, thumb, print } Blobs: jpg is the strip at the selected resolution (or
// Standard for party guest copies in Print mode), thumb is the small wall copy,
// and print is the full-resolution host-only JPEG, non-null only for party
// guest copies in Print mode. The layout stays in artwork coordinates, so
// export size doesn't move the photo windows.
async function composeStrip({ guestCopy = false } = {}) {
  const style = sessionStyle();
  const { W, H } = style.layout;
  const resolution = normalizeStripResolution(EVENT.strip?.resolution);
  const thumbCanvas = document.createElement('canvas');

  try {
    const exportImage = await renderStrip(style, resolution);
    const print = guestCopy && resolution === 'print' ? exportImage.jpg : null;
    const { jpg, left, top, artworkWidth, artworkHeight } = print
      ? await renderStrip(style, 'standard')
      : exportImage;

    // The live wall and saved sessions need only a small copy.
    thumbCanvas.width = 240;
    thumbCanvas.height = Math.max(1, Math.round(240 * H / W));
    thumbCanvas.getContext('2d').drawImage(stripCanvas, left, top, artworkWidth, artworkHeight,
      0, 0, thumbCanvas.width, thumbCanvas.height);
    const thumb = await new Promise(resolve => thumbCanvas.toBlob(resolve, 'image/jpeg', 0.8));
    return { jpg, thumb, print };
  } finally {
    // Shrink the backing stores as soon as the blobs are ready, including on failure.
    stripCanvas.width = stripCanvas.height = 1;
    thumbCanvas.width = thumbCanvas.height = 1;
  }
}

async function renderStrip(style, resolution) {
  if (eventStripTextSettings()?.plain) {
    let timeout;
    await Promise.race([loadPlainStripFonts(), new Promise((resolve) => { timeout = setTimeout(resolve, 3000); })]);
    clearTimeout(timeout);
  }
  const { W, H } = style.layout;
  const { width, height, scale } = stripExportSize(style.layout, resolution);
  const isPrint = resolution === 'print';
  const artworkWidth = isPrint ? W * scale : width;
  const artworkHeight = isPrint ? H * scale : height;
  const left = (width - artworkWidth) / 2;
  const top = (height - artworkHeight) / 2;

  stripCanvas.width = width;
  stripCanvas.height = height;
  if (isPrint) {
    stripCtx.fillStyle = 'white';
    stripCtx.fillRect(0, 0, width, height);
    stripCtx.translate(left, top);
  }
  stripCtx.scale(scale, scale);
  if (isPrint) {
    stripCtx.beginPath();
    stripCtx.rect(0, 0, W, H);
    stripCtx.clip();
  }
  await drawStrip(style, scale);

  const encoded = await new Promise(resolve => stripCanvas.toBlob(resolve, 'image/jpeg', 0.92));
  if (!encoded) throw new Error('Could not encode the strip.');
  const jpg = isPrint ? await withPrintDensity(encoded) : encoded;
  return { jpg, left, top, artworkWidth, artworkHeight };
}

// Canvas encoders supply their own default density. Set the JPEG's JFIF
// density to 300 dpi without decoding the image or copying its pixel data.
async function withPrintDensity(jpg) {
  const header = new Uint8Array(await jpg.slice(0, 20).arrayBuffer());
  if (header[0] !== 0xff || header[1] !== 0xd8) throw new Error('Expected a JPEG strip.');
  const density = Uint8Array.of(1, 0x01, 0x2c, 0x01, 0x2c); // dpi units, then 300 × 300
  const jfif = Uint8Array.of(0x4a, 0x46, 0x49, 0x46, 0);
  if (header[2] === 0xff && header[3] === 0xe0 && jfif.every((byte, i) => byte === header[6 + i])) {
    return new Blob([jpg.slice(0, 13), density, jpg.slice(18)], { type: 'image/jpeg' });
  }
  const app0 = Uint8Array.of(0xff, 0xe0, 0x00, 0x10, ...jfif, 1, 1, ...density, 0, 0);
  return new Blob([jpg.slice(0, 2), app0, jpg.slice(2)], { type: 'image/jpeg' });
}

async function drawStripBackground(ctx, style, bgUrl, useScrim) {
  const { W, H, HEADER_H, FOOTER_H } = style.layout;
  const art = style.art;
  if (!bgUrl || art?.paperUnderlay) {
    ctx.fillStyle = art?.paperColor || 'white';
    ctx.fillRect(0, 0, W, H);
  }
  if (bgUrl) {
    const bg = await loadImage(bgUrl);
    drawZoomedCover(ctx, bg, 0, 0, W, H, art?.bgZoom ?? 1);
    if (useScrim) drawScrim(ctx, W, H, HEADER_H, FOOTER_H, art?.scrimTone);
  }
}

const STRIP_NAME_FONT = '700 40px "Space Grotesk", sans-serif';
const STRIP_CAPTION_FONT = '600 30px "Space Grotesk", sans-serif';
const STRIP_DATE_FONT = '500 18px "JetBrains Mono", monospace';
const LINEAR_CHANNEL = Array.from({ length: 256 }, (_, value) => {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
});

// White when `ink` would be hard to read on what is already drawn behind `text`.
function lightInk(ctx, ink, text, font, width, baseline) {
  ctx.font = font;
  const { width: advance, actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent } = ctx.measureText(text);
  if (ascent + descent <= 0 || !advance) return;
  const halfWidth = Math.min(advance, width * 0.92) / 2;
  // Pixel reads use backing-store coordinates, including the print margins.
  const { a, d, e, f } = ctx.getTransform();
  const left = Math.floor((width / 2 - halfWidth) * a + e);
  const right = Math.ceil((width / 2 + halfWidth) * a + e);
  const top = Math.floor((baseline - ascent) * d + f);
  const bottom = Math.ceil((baseline + descent) * d + f);
  const { data } = ctx.getImageData(left, top, right - left, bottom - top);
  const luminances = new Float64Array(data.length / 4);
  for (let i = 0; i < data.length; i += 4) {
    luminances[i / 4] = 0.2126 * LINEAR_CHANNEL[data[i]] + 0.7152 * LINEAR_CHANNEL[data[i + 1]] + 0.0722 * LINEAR_CHANNEL[data[i + 2]];
  }
  const backdrop = luminances.sort()[luminances.length >> 1];
  const [r, g, b] = ink.match(/[\da-f]{2}/gi).map((channel) => LINEAR_CHANNEL[parseInt(channel, 16)]);
  const inkLuminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const contrast = (Math.max(backdrop, inkLuminance) + 0.05) / (Math.min(backdrop, inkLuminance) + 0.05);
  if (contrast < 3 && 1.05 / (backdrop + 0.05) > contrast) return '#ffffff';
}

function canAdjustInk(style) {
  return style.art?.autoNameColor === true && !style.art.preset && state.bgDataUrl;
}

function canAdjustHeader(style, eventText) {
  return canAdjustInk(style) && !state.fgDataUrl && !eventText && stripShowsName() && inputTitle.value.trim();
}

// The caption and date, each judged against the backdrop at its own position.
function stripFooterLines(ctx, style) {
  const L = style.layout;
  const top = L.HEADER_H + (L.PHOTO_H * L.ROWS) + (L.PHOTO_GAP * (L.ROWS - 1));
  const ink = L.footerTextColor || (state.bgDataUrl || state.fgDataUrl ? '#ffffff' : accentColor.value);
  return [
    { text: inputFooter.value, font: STRIP_CAPTION_FONT, y: top + (L.captionY ?? 210) },
    { text: stripDate.textContent, font: STRIP_DATE_FONT, y: top + (L.dateY ?? 260) },
  ].map((line) => {
    const light = canAdjustInk(style) ? lightInk(ctx, ink, line.text, line.font, L.W, line.y) : undefined;
    return { ...line, light, fill: light || ink };
  });
}

async function drawStrip(style, scale) {
  const L = style.layout;
  const { W, H } = L;
  const accent = accentColor.value;
  const hasBg = !!state.bgDataUrl;
  const hasFg = !!state.fgDataUrl;
  const eventText = eventStripText();

  await drawStripBackground(stripCtx, style, state.bgDataUrl, hasBg && bgScrimToggle.checked);

  // Frame
  const frame = frameStyle.value;
  if (frame === 'bold') {
    stripCtx.strokeStyle = accent;
    stripCtx.lineWidth = 16;
    stripCtx.strokeRect(8, 8, W - 16, H - 16);
  } else if (frame === 'double') {
    stripCtx.strokeStyle = accent;
    stripCtx.lineWidth = 4;
    stripCtx.strokeRect(16, 16, W - 32, H - 32);
    stripCtx.strokeRect(32, 32, W - 64, H - 64);
  } else if (frame === 'minimal') {
    stripCtx.strokeStyle = 'rgba(0,0,0,0.1)';
    stripCtx.lineWidth = 2;
    stripCtx.strokeRect(1, 1, W - 2, H - 2);
  }

  stripCtx.textAlign = 'center';
  // Custom overlays carry their own title. Preset stickers leave room for text.
  if (!hasFg || style.art?.preset) {
    await drawStripHeader(stripCtx, L, eventText, canAdjustHeader(style, eventText));
  }

  // ---- Photo band ----
  const rects = photoRects(L);
  for (let i = 0; i < rects.length; i++) {
    const img = await loadImage(state.photos[i]);
    const r = rects[i];
    drawCoveredImage(stripCtx, img, r.x, r.y, r.w, r.h);
  }

  // ---- Foreground overlay (drawn ON TOP of the photos) ----
  if (hasFg) {
    const fg = await loadImage(state.fgDataUrl);
    stripCtx.drawImage(fg, 0, 0, W, H);
  }

  // ---- Footer text ----
  // Both lines are judged before either is drawn, so neither samples the other.
  const [caption, date] = stripFooterLines(stripCtx, style);
  if (hasBg || hasFg) {
    stripCtx.shadowColor = 'rgba(0,0,0,0.35)';
    stripCtx.shadowBlur = 10 * scale;
  }

  stripCtx.fillStyle = caption.fill;
  stripCtx.font = caption.font;
  stripCtx.fillText(caption.text, W / 2, caption.y);

  if (!eventText) {
    stripCtx.font = date.font;
    stripCtx.fillStyle = date.fill;
    stripCtx.globalAlpha = 0.85;
    stripCtx.fillText(date.text, W / 2, date.y);
    stripCtx.globalAlpha = 1;
  }
  stripCtx.shadowBlur = 0;

  if (eventText) drawEventStripText(stripCtx, eventText, stripTextArea(L, eventText.placement, rects), W);
}

async function drawStripHeader(ctx, L, eventText, adjustInk) {
  const { W, HEADER_H } = L;
  const textInHeader = eventText?.placement === 'top';
  let hy = state.logoDataUrl ? 20 : 90;
  if (textInHeader) hy = Math.min(hy, HEADER_H * 0.18);

  if (state.logoDataUrl) {
    const logo = await loadImage(state.logoDataUrl);
    const maxLogoH = textInHeader ? Math.min(110, HEADER_H * 0.23) : 110;
    const maxLogoW = W * 0.5;
    let lw = logo.width, lh = logo.height;
    const s = Math.min(maxLogoW / lw, maxLogoH / lh);
    lw *= s; lh *= s;
    ctx.drawImage(logo, (W - lw) / 2, hy, lw, lh);
    hy += lh + 16;
  }

  const name = inputTitle.value.toUpperCase();
  const maxWidth = W * 0.92;
  const ink = L.headerTextColor || accentColor.value;
  const light = adjustInk ? lightInk(ctx, ink, name, STRIP_NAME_FONT, W, hy + 38 + 32) : undefined;
  const headerColor = light || ink;
  ctx.fillStyle = headerColor;
  ctx.font = '700 22px "JetBrains Mono", monospace';
  ctx.fillText(inputTag.value.toUpperCase(), W / 2, hy + 18, W * 0.92);
  hy += 38;

  if (!eventText && stripShowsName()) {
    ctx.font = STRIP_NAME_FONT;
    ctx.fillText(name, W / 2, hy + 32, maxWidth);
    hy += 48;
  }

  ctx.font = '500 16px "JetBrains Mono", monospace';
  ctx.fillStyle = headerColor;
  ctx.globalAlpha = 0.78;
  ctx.fillText(inputSubtitle.value, W / 2, hy + 14);
  ctx.globalAlpha = 1;
  return light;
}

let previewInkVersion = 0;

async function syncStripInk(preview, style, eventText) {
  const version = ++previewInkVersion;
  const root = document.documentElement.style;
  const configured = style.layout.headerTextColor || '';
  const setFooter = ([caption, date] = []) => {
    root.setProperty('--strip-caption-ink', caption?.light || '');
    root.setProperty('--strip-date-ink', date?.light || '');
  };
  const header = canAdjustHeader(style, eventText) && preview.querySelector('.strip-header');
  const footer = canAdjustInk(style) && preview.querySelector('.strip-footer');
  if (!header) root.setProperty('--strip-header-text', configured);
  if (!footer) setFooter();
  if (!header && !footer) return;

  const canvas = document.createElement('canvas');
  canvas.width = style.layout.W;
  canvas.height = style.layout.H;
  const ctx = canvas.getContext('2d');
  ctx.textAlign = 'center';
  try {
    await drawStripBackground(ctx, style, state.bgDataUrl, bgScrimToggle.checked);
    if (version !== previewInkVersion) return;
    if (header) {
      const ink = await drawStripHeader(ctx, style.layout, eventText, true);
      if (version !== previewInkVersion) return;
      root.setProperty('--strip-header-text', ink || configured);
    }
    if (footer) {
      if (state.fgDataUrl) {
        const fg = await loadImage(state.fgDataUrl);
        if (version !== previewInkVersion) return;
        ctx.drawImage(fg, 0, 0, style.layout.W, style.layout.H);
      }
      setFooter(stripFooterLines(ctx, style));
    }
  } catch {
    // Keep the configured ink if the live preview cannot read the artwork.
    if (version !== previewInkVersion) return;
    root.setProperty('--strip-header-text', configured);
    setFooter();
  }
}

const EVENT_TEXT_PAPER = '#141318';

function stripShowsName() {
  return EVENT?.strip?.showName !== false;
}

function eventStripTextSettings() {
  const text = EVENT?.strip?.text;
  return text && typeof text === 'object' && !Array.isArray(text) ? text : null;
}

function stripTextPlacement(settings) {
  return ['bottom', 'photo'].includes(settings.placement) ? settings.placement : 'top';
}

function eventStripText() {
  const settings = eventStripTextSettings();
  if (!settings || (state.fgDataUrl && !sessionStyle()?.art?.preset)) return null;
  const plain = settings.plain ? PLAIN_TYPE : undefined;
  const name = stripShowsName() ? inputTitle.value.trim().slice(0, plain ? 60 : 40) : '';
  const formatDate = plain ? longStripDate : formatStripDate;
  const date = EVENT.strip.showDate === false ? '' : formatDate(inputDate.value);
  const hashtag = typeof settings.hashtag === 'string' ? settings.hashtag.trim().slice(0, 32) : '';
  const details = [date, hashtag].filter(Boolean).join('  ');
  if (!name && !details) return null;
  return {
    name,
    details,
    placement: stripTextPlacement(settings),
    alignment: ['left', 'right'].includes(settings.alignment) ? settings.alignment : 'center',
    plain,
  };
}

function longStripDate(iso) {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

// The name and date set straight on the paper, with no box behind them.
function drawPlainStripText(ctx, { name, details, plain }, { x, y, w, h }) {
  const size = Math.min(w * 0.074, h * 0.36);
  const centre = x + w / 2;
  const middle = y + h / 2;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = plain.ink;
  const maxWidth = w * 0.86;
  const fontFamily = `"${plain.font}", sans-serif`;
  ctx.font = `${plain.weight} ${size}px ${fontFamily}`;
  const nameWidth = ctx.measureText(name).width;
  if (nameWidth > maxWidth) ctx.font = `${plain.weight} ${size * maxWidth / nameWidth}px ${fontFamily}`;
  ctx.fillText(name, centre, details ? middle - size * 0.36 : middle);
  ctx.font = `500 ${size * 0.48}px Figtree, sans-serif`;
  ctx.fillText(details, centre, name ? middle + size * 0.66 : middle, maxWidth);
  ctx.restore();
}

function stripTextArea(L, placement, rects = photoRects(L)) {
  if (placement === 'top' && L.HEADER_H > 0) return { x: 0, y: 0, w: L.W, h: L.HEADER_H };
  if (placement === 'bottom' && L.FOOTER_H > 0) {
    return { x: 0, y: L.H - L.FOOTER_H, w: L.W, h: L.FOOTER_H };
  }
  const last = rects.at(-1);
  const firstInRow = rects.find((rect) => rect.y === last.y);
  return { x: firstInRow.x, y: last.y, w: last.x + last.w - firstInRow.x, h: last.h };
}

function eventTextMetrics(text, area, outputWidth) {
  const { w, h } = area;
  const margin = Math.min(w * 0.045, h * 0.08);
  const size = Math.min(outputWidth * 0.05, w * 0.08, (h - 2 * margin) / 2.7);
  const padX = size * 0.42;
  const padY = size * 0.2;
  const lines = [];
  if (text.name) lines.push({ value: text.name, font: `700 ${size}px "Space Grotesk", sans-serif`, height: size * 1.2 });
  if (text.details) lines.push({ value: text.details, font: `500 ${size * 0.7}px "JetBrains Mono", monospace`, height: size * 0.9 });
  const height = lines.reduce((sum, line) => sum + line.height, padY * 2);
  return { margin, padX, padY, maxWidth: w - 2 * (margin + padX), lines, height };
}

function drawEventStripText(ctx, text, area, outputWidth) {
  if (text.plain) return drawPlainStripText(ctx, text, area);
  const { x, y, w, h } = area;
  const { margin, padX, padY, maxWidth, lines, height } = eventTextMetrics(text, area, outputWidth);

  ctx.save();
  let contentWidth = 0;
  for (const line of lines) {
    ctx.font = line.font;
    contentWidth = Math.max(contentWidth, Math.min(ctx.measureText(line.value).width, maxWidth));
  }
  const width = contentWidth + padX * 2;
  let left = x + (w - width) / 2;
  if (text.alignment === 'left') left = x + margin;
  if (text.alignment === 'right') left = x + w - margin - width;
  const top = y + h - margin - height;
  ctx.fillStyle = EVENT_TEXT_PAPER;
  ctx.fillRect(left, top, width, height);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = text.alignment;
  ctx.textBaseline = 'middle';
  let penX = left + width / 2;
  if (text.alignment === 'left') penX = left + padX;
  if (text.alignment === 'right') penX = left + width - padX;
  let penY = top + padY;
  for (const line of lines) {
    ctx.font = line.font;
    ctx.fillText(line.value, penX, penY + line.height / 2, maxWidth);
    penY += line.height;
  }
  ctx.restore();
}

function syncEventTextPreview(preview, layout, text, rects) {
  if (text?.plain) void loadPlainStripFonts();
  let canvas = preview.querySelector('.strip-event-text');
  const area = text && stripTextArea(layout, text.placement, rects);
  const inHeader = text?.placement === 'top' && layout.HEADER_H > 0;
  preview.classList.toggle('event-text-top', inHeader);
  if (inHeader) {
    const { margin, height } = eventTextMetrics(text, area, layout.W);
    preview.style.setProperty('--event-text-band', `${(margin + height) / layout.W * 100}cqw`);
    preview.style.setProperty('--event-text-logo', `${Math.min(110, layout.HEADER_H * 0.23) / layout.W * 100}cqw`);
  } else {
    preview.style.removeProperty('--event-text-band');
    preview.style.removeProperty('--event-text-logo');
  }
  if (!text) {
    canvas?.remove();
    return;
  }
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.className = 'strip-event-text';
    canvas.setAttribute('role', 'img');
    preview.append(canvas);
  }
  canvas.setAttribute('aria-label', [text.name, text.details].filter(Boolean).join(', '));
  const scale = Math.min(1, 540 / layout.W);
  const width = Math.round(layout.W * scale);
  const height = Math.round(layout.H * scale);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(width / layout.W, 0, 0, height / layout.H, 0, 0);
  ctx.clearRect(0, 0, layout.W, layout.H);
  drawEventStripText(ctx, text, area, layout.W);
}

document.fonts?.ready.then(() => {
  if (STYLE && (eventStripTextSettings() || STYLE.art?.autoNameColor)) syncPreview();
});

// Soft white (or dark, per `tone`) gradient behind the header/footer bands so arbitrary background
// art doesn't fight the branding text (used for the plain-text fallback path;
// event art normally relies on layout.footerTextColor instead).
function drawScrim(ctx, W, H, headerH, footerH, tone = 'light') {
  const rgb = tone === 'dark' ? '10,10,12' : '255,255,255';
  const alpha = tone === 'dark' ? 0.72 : 0.85;
  const g1 = ctx.createLinearGradient(0, 0, 0, headerH);
  g1.addColorStop(0, `rgba(${rgb},${alpha})`);
  g1.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, W, headerH);

  const g2 = ctx.createLinearGradient(0, H - footerH, 0, H);
  g2.addColorStop(0, `rgba(${rgb},0)`);
  g2.addColorStop(1, `rgba(${rgb},${alpha})`);
  ctx.fillStyle = g2;
  ctx.fillRect(0, H - footerH, W, footerH);
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function drawCoveredImage(ctx, img, x, y, w, h) {
  const imgRatio = img.width / img.height;
  const boxRatio = w / h;
  let sw, sh, sx, sy;
  if (imgRatio > boxRatio) {
    sh = img.height;
    sw = sh * boxRatio;
    sx = (img.width - sw) / 2;
    sy = 0;
  } else {
    sw = img.width;
    sh = sw / boxRatio;
    sx = 0;
    sy = (img.height - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

// Same as drawCoveredImage, but scaled up around the center by `zoom`
// before cropping — a tighter "zoomed in" cover instead of an exact one.
// Mirrors the live preview's .strip-bg-layer inset% = (zoom-1)/2*100.
// zoom=1 is a plain exact cover (used by BG_ZOOM in composeStrip()).
function drawZoomedCover(ctx, img, x, y, w, h, zoom) {
  const zw = w * zoom, zh = h * zoom;
  const ox = x - (zw - w) / 2;
  const oy = y - (zh - h) / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  drawCoveredImage(ctx, img, ox, oy, zw, zh);
  ctx.restore();
}
