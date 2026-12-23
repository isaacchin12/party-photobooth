import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// Register pack IDs here and resolve their artwork in eventConfig. The form
// and validator share this list so the browser never supplies filenames.
export const ART_CHOICES = new Map([['folder', 'Event artwork'], ['paper', 'Solid colour']]);
export const GENERATED_EVENT_SLUG_RE = /^party-[a-f0-9]{24}$/;
const fields = new Set(['action', 'current', 'name', 'date', 'theme', 'accent', 'art', 'paperColor', 'frame']);
const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

function validSettings({ name, date, theme, accent, art, paperColor, frame }) {
  return typeof name === 'string' && name.trim() && name.length <= 60 && !/[\x00-\x1f\x7f]/.test(name)
    && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !date.startsWith('0000')
    && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date
    && ['light', 'dark'].includes(theme) && hex(accent) && hex(paperColor)
    && ART_CHOICES.has(art) && ['minimal', 'bold', 'double', 'none'].includes(frame);
}

// Without a base slug (a Google organiser's list) there is no starting event.
export async function readEvents(file, baseSlug) {
  let data;
  try { data = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return baseSlug ? { active: baseSlug, events: [{ slug: baseSlug }] } : { active: null, events: [] };
  }
  const validEvent = event => {
    if (typeof event?.slug !== 'string') return false;
    if (event.slug === baseSlug) return Object.keys(event).length === 1 || validSettings(event);
    return GENERATED_EVENT_SLUG_RE.test(event.slug) && validSettings(event);
  };
  const empty = !baseSlug && data?.active === null && data.events?.length === 0;
  if (!Array.isArray(data?.events) || !data.events.every(validEvent)
    || !(empty || data.events.some(e => e.slug === data.active))) {
    throw new Error('Invalid saved event settings');
  }
  return data;
}

export function updateEvents({ events, active }, input) {
  if (input.action === 'switch') {
    if (Object.keys(input).length !== 3 || !events.some(e => e.slug === input.target)) return null;
    return { active: input.target, events };
  }
  if (!['create', 'edit'].includes(input.action) || !validSettings(input)
    || Object.keys(input).some(key => !fields.has(key))) return null;
  const slug = input.action === 'create' ? `party-${crypto.randomBytes(12).toString('hex')}` : active;
  const { action, current, ...settings } = input;
  const event = { ...settings, name: settings.name.trim(), slug };
  return { active: slug, events: [...events.filter(e => e.slug !== slug), event] };
}

export async function saveEvents(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
}

function luminance(hex) {
  const [r, g, b] = hex.slice(1).match(/../g).map(pair => {
    const c = parseInt(pair, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function eventConfig(base, baseSlug, settings) {
  const { slug, name, date, theme, accent, frame, art, paperColor } = settings;
  if (!name) return base;
  const config = structuredClone(base);
  Object.assign(config, { slug, name, date, theme, accent });
  const isBaseEvent = slug === baseSlug;
  if (!isBaseEvent || name !== base.name) {
    const namePrefix = name.toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-/, '')
      .slice(0, 32)
      .replace(/-$/, '');
    config.filenamePrefix = namePrefix || slug;
    if (isBaseEvent) {
      config.page = { ...config.page, headline: [name] };
      delete config.page.tag;
      delete config.page.host;
      config.strip = { ...config.strip, title: name };
    } else {
      config.page = { headline: [name] };
      if (base.page?.background) config.page.background = base.page.background;
      config.strip = { title: name, showDate: base.strip?.showDate ?? true };
    }
  }
  if (art === 'paper') {
    config.strip = { ...config.strip, frame, showDate: true };
    if (config.page) delete config.page.background;
    const paper = luminance(paperColor), ink = luminance(accent);
    const contrast = (Math.max(paper, ink) + 0.05) / (Math.min(paper, ink) + 0.05);
    const footerTextColor = paper > 0.179 ? '#000000' : '#ffffff';
    const headerTextColor = contrast >= 3 ? accent : footerTextColor;
    for (const style of [config, ...(config.styles || [])]) {
      // Per-style artwork wins over the top-level settings in loadEvent().
      if (style.art) {
        delete style.art.bg;
        delete style.art.fg;
        delete style.art.paperColor;
        delete style.art.preset;
      }
      if (style.layout) {
        delete style.layout.headerTextColor;
        delete style.layout.footerTextColor;
      }
    }
    config.art = { ...config.art, paperColor };
    config.layout = { ...config.layout, headerTextColor, footerTextColor };
  }
  return config;
}
