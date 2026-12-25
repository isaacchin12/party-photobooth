// Runs inside strip-preview.html. /admin calls these through the frame.
import { eventConfig } from './event-config.js';

// The parts of the booth that applyEvent() pokes and this page doesn't have.
window.refreshStartBtn = () => {};
window.isCameraLive = () => false;
Storage.prototype.setItem = () => {};

// A plain stand-in for a guest photo: two shoulders-and-head shapes on grey.
function placeholderPhoto(width, height, number) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const g = c.getContext('2d');
  g.fillStyle = '#b9b9be';
  g.fillRect(0, 0, width, height);
  g.fillStyle = '#8b8b93';
  const r = Math.min(width, height) * 0.14;
  for (const x of [0.33, 0.67]) {
    g.beginPath();
    g.arc(width * x, height * 0.46, r, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.ellipse(width * x, height, r * 1.7, height * 0.38, 0, Math.PI, 0);
    g.fill();
  }
  g.fillStyle = '#3f3f46';
  g.font = `700 ${r}px "Space Grotesk", sans-serif`;
  g.textAlign = 'center';
  g.fillText(String(number), width / 2, r * 1.3);
  return c.toDataURL('image/png');
}

// Folder artwork is named in the config; /admin serves it to signed-in hosts.
const folderUrl = (src) => (src && /^[\w.-]+\.\w+$/.test(src) ? `/admin/folder-art/${src}` : src);

function previewEvent({ base, baseSlug, settings }) {
  const config = eventConfig(base, baseSlug, settings);
  for (const art of [config.art, ...(config.styles || []).map((s) => s.art)]) {
    for (const role of ['bg', 'fg']) if (art?.[role]) art[role] = folderUrl(art[role]);
  }
  // Its own slug, so the preview ignores the layout a booth here remembers.
  return normalizeEvent({ ...config, slug: 'setup-preview' });
}

const STRIP_FONTS = ['700 40px "Space Grotesk"', '700 22px "JetBrains Mono"', '500 16px "JetBrains Mono"'];
const loadStripFonts = () => Promise.all(STRIP_FONTS.map((font) => document.fonts.load(font)));
const canvasBlob = (c, type = 'image/png', quality) => new Promise((resolve, reject) =>
  c.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Couldn’t draw the preview.'))), type, quality));

window.renderStripPreview = async (input, styleId) => {
  applyEvent(previewEvent(input));
  const style = EVENT.styles.find((s) => s.id === styleId) || STYLE;
  applyStyle(style);
  await loadStripFonts();
  const { layout } = style;
  state.photos = Array.from({ length: layout.COUNT }, (_, i) =>
    placeholderPhoto(Math.round(layout.PHOTO_W), Math.round(layout.PHOTO_H), i + 1));
  const { jpg } = await renderStrip(style, 'standard');
  // An overlay of the event's own carries the title, so the name never prints over it.
  const overlayHasName = Boolean(style.art.fg && !style.art.preset);
  const hasMultipleLayouts = EVENT.styles.length > 1;
  const styles = EVENT.styles.map((s) => ({ id: s.id, label: s.label || (hasMultipleLayouts ? s.id : '') }));
  return { jpg, styleId: style.id, overlayHasName, styles };
};

const DEMO_SHOTS = [
  ['#f0cfa0', '#7c3626', '#2c1d1a'],
  ['#c4dcc7', '#1f4d3b', '#253337'],
  ['#ebc2bd', '#5a2338', '#2a2229'],
  ['#c3d6ea', '#244673', '#1c2636'],
];

function demoShot(width, height, index) {
  const [backdrop, leftInk, rightInk] = DEMO_SHOTS[index % DEMO_SHOTS.length];
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const g = c.getContext('2d');
  g.fillStyle = backdrop;
  g.fillRect(0, 0, width, height);
  const r = Math.min(width, height) * 0.145;
  const shift = (index % 2 ? -1 : 1) * height * 0.025;
  for (const [x, dy, ink] of [[0.35, shift, leftInk], [0.66, -shift, rightInk]]) {
    g.fillStyle = ink;
    g.beginPath();
    g.arc(width * x, height * 0.44 + dy, r, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.ellipse(width * x, height * 1.02, r * 1.72, height * 0.4 - dy * 0.4, 0, Math.PI, 0);
    g.fill();
  }
  const badge = Math.max(24, Math.round(Math.min(width, height) * 0.18));
  g.fillStyle = 'rgba(22, 33, 48, 0.78)';
  g.fillRect(width * 0.05, height * 0.06, badge * 1.25, badge * 1.15);
  g.fillStyle = '#fbf8f1';
  g.font = `700 ${Math.round(badge * 0.78)}px "Space Grotesk", sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(index + 1), width * 0.05 + badge * 0.625, height * 0.06 + badge * 0.59);
  return c;
}

function demoBackgroundCanvas(layout, rects) {
  const { W, H, HEADER_H, FOOTER_H } = layout;
  const u = W / 1080;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const base = g.createLinearGradient(0, 0, 0, H);
  base.addColorStop(0, '#182435');
  base.addColorStop(1, '#101824');
  g.fillStyle = base;
  g.fillRect(0, 0, W, H);

  g.fillStyle = '#d95836';
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(W, 0);
  g.lineTo(W, HEADER_H * 0.72);
  g.lineTo(0, HEADER_H * 0.96);
  g.closePath();
  g.fill();

  g.fillStyle = '#eab85c';
  g.fillRect(44 * u, H - FOOTER_H + 22 * u, W - 88 * u, 10 * u);

  g.strokeStyle = 'rgba(245, 239, 228, 0.34)';
  g.lineWidth = Math.max(2, 12 * u);
  g.strokeRect(30 * u, 30 * u, W - 60 * u, H - 60 * u);

  g.fillStyle = 'rgba(245, 239, 228, 0.12)';
  g.strokeStyle = 'rgba(245, 239, 228, 0.36)';
  g.lineWidth = Math.max(2, 6 * u);
  for (const r of rects) {
    g.fillRect(r.x, r.y, r.w, r.h);
    g.strokeRect(r.x, r.y, r.w, r.h);
  }
  return c;
}

function demoPhotosCanvas(layout, rects, shots) {
  const { W, H } = layout;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#eceae4';
  g.fillRect(0, 0, W, H);
  rects.forEach((r, i) => g.drawImage(shots[i], r.x, r.y, r.w, r.h));
  return c;
}

function demoOverlayCanvas(layout, rects) {
  const { W, H, HEADER_H } = layout;
  const u = W / 1080;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');

  const plateW = W * 0.76;
  const plateH = Math.min(HEADER_H * 0.48, 152 * u);
  const plateX = (W - plateW) / 2;
  const plateY = Math.max(48 * u, (HEADER_H - plateH) * 0.5);
  g.fillStyle = '#162130';
  g.fillRect(plateX, plateY, plateW, plateH);
  g.strokeStyle = '#eab85c';
  g.lineWidth = Math.max(2, 10 * u);
  g.strokeRect(plateX, plateY, plateW, plateH);

  g.fillStyle = '#fbf8f1';
  g.font = `700 ${Math.round(Math.min(78 * u, plateH * 0.52))}px "Space Grotesk", sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('NIGHT OUT', W / 2, plateY + plateH * 0.52, plateW * 0.9);

  // Corner tape marks crossing the outer photo edges show why the overlay sits above photos.
  const left = Math.min(...rects.map((r) => r.x));
  const right = Math.max(...rects.map((r) => r.x + r.w));
  const top = Math.min(...rects.map((r) => r.y));
  const bottom = Math.max(...rects.map((r) => r.y + r.h));
  const arm = 84 * u;
  const out = 20 * u;
  g.strokeStyle = '#eab85c';
  g.lineWidth = Math.max(3, 22 * u);
  g.lineCap = 'square';
  for (const [cx, cy, dx, dy] of [
    [left - out, top - out, 1, 1],
    [right + out, top - out, -1, 1],
    [left - out, bottom + out, 1, -1],
    [right + out, bottom + out, -1, -1],
  ]) {
    g.beginPath();
    g.moveTo(cx + dx * arm, cy);
    g.lineTo(cx, cy);
    g.lineTo(cx, cy + dy * arm);
    g.stroke();
  }
  return c;
}

// Draws background, photos, overlay and the finished composite with the booth's own renderer.
window.renderArtworkDemo = async (base, styleId) => {
  await loadStripFonts();
  const clean = structuredClone(base);
  for (const target of [clean, ...(clean.styles || [])]) delete target.art;
  const probe = normalizeEvent({ ...clean, slug: 'setup-demo' });
  const target = probe.styles.find((s) => s.id === styleId)
    || probe.styles.find((s) => s.id === probe.defaultStyle)
    || probe.styles[0];
  const { layout } = target;
  const rects = photoRects(layout);
  const shots = Array.from({ length: layout.COUNT }, (_, i) =>
    demoShot(Math.round(layout.PHOTO_W), Math.round(layout.PHOTO_H), i));
  const bgCanvas = demoBackgroundCanvas(layout, rects);
  const photosCanvas = demoPhotosCanvas(layout, rects, shots);
  const fgCanvas = demoOverlayCanvas(layout, rects);

  const [bgBlob, photosBlob, fgBlob] = await Promise.all([
    canvasBlob(bgCanvas, 'image/jpeg', 0.9),
    canvasBlob(photosCanvas, 'image/jpeg', 0.9),
    canvasBlob(fgCanvas, 'image/png'),
  ]);
  const bgUrl = URL.createObjectURL(bgBlob);
  const fgUrl = URL.createObjectURL(fgBlob);
  try {
    const demoEvent = normalizeEvent({
      ...clean,
      slug: 'setup-demo',
      name: 'Night Out',
      date: '2026-08-15',
      accent: '#d95836',
      strip: { title: 'Night Out', caption: '', showDate: true, frame: 'none' },
      art: { bg: bgUrl, fg: fgUrl, bgZoom: 1, scrim: false, paperUnderlay: true, paperColor: '#162130' },
      layout: { ...clean.layout, footerTextColor: '#fbf8f1' },
    });
    applyEvent(demoEvent);
    const active = EVENT.styles.find((s) => s.id === target.id) || STYLE;
    applyStyle(active);
    state.photos = shots.map((shot) => shot.toDataURL('image/jpeg', 0.9));
    const { jpg: stripBlob } = await renderStrip(active, 'standard');
    return { styleId: active.id, bg: bgBlob, photos: photosBlob, fg: fgBlob, strip: stripBlob };
  } finally {
    URL.revokeObjectURL(bgUrl);
    URL.revokeObjectURL(fgUrl);
  }
};

// One layout's guide, or with no id a guide to every layout at once.
window.renderArtworkGuide = async (input, styleId) => {
  await document.fonts.load('700 40px "Space Grotesk"');
  const event = previewEvent(input);
  const styles = event.styles.filter((s) => !styleId || s.id === styleId);
  return new Promise((resolve, reject) => drawArtworkGuide(styles, event.strip)
    .toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Couldn’t draw the template.'))), 'image/png'));
};

window.prepareArtwork = (file, role, size) => PublicBooth.prepareArtwork(file, role, size);
