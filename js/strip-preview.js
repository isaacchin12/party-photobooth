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

window.renderStripPreview = async (input, styleId) => {
  applyEvent(previewEvent(input));
  const style = EVENT.styles.find((s) => s.id === styleId) || STYLE;
  applyStyle(style);
  await Promise.all(['700 40px "Space Grotesk"', '700 22px "JetBrains Mono"', '500 16px "JetBrains Mono"']
    .map((font) => document.fonts.load(font)));
  const { layout } = style;
  state.photos = Array.from({ length: layout.COUNT }, (_, i) =>
    placeholderPhoto(Math.round(layout.PHOTO_W), Math.round(layout.PHOTO_H), i + 1));
  const { jpg } = await renderStrip(style, 'standard');
  // An overlay of the event's own carries the title, so the name never prints over it.
  const overlayHasName = EVENT.styles.every((s) => s.art.fg && !s.art.preset);
  return { jpg, styleId: style.id, overlayHasName, styles: EVENT.styles.map((s) => ({ id: s.id, label: s.label || s.id })) };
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
