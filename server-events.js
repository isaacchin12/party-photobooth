import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ART_FILE_RE, ART_ROLES, DESIGN_ID_RE, MAX_ART_DESIGNS } from './server-artwork.js';

export { eventConfig } from './public/js/event-config.js';

// Register pack IDs here and resolve their artwork in eventConfig. The form
// and validator share this list so the browser never supplies filenames.
export const ART_CHOICES = new Map([
  ['folder', 'Event artwork'], ['paper', 'Solid colour'], ['plain', 'Plain white'], ['own', 'Your own artwork'],
]);
export const GENERATED_EVENT_SLUG_RE = /^party-[a-f0-9]{24}$/;
const fields = new Set(['action', 'current', 'name', 'date', 'theme', 'accent', 'art', 'paperColor', 'frame', 'showName']);
const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

function validSettings({ name, date, theme, accent, art, paperColor, frame, showName }) {
  return typeof name === 'string' && name.trim() && name.length <= 60 && !/[\x00-\x1f\x7f]/.test(name)
    && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !date.startsWith('0000')
    && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date
    && ['light', 'dark'].includes(theme) && hex(accent) && hex(paperColor)
    && ART_CHOICES.has(art) && ['minimal', 'bold', 'double', 'none'].includes(frame)
    // Absent on events saved before the switch existed, which print the name.
    && (showName === undefined || typeof showName === 'boolean');
}

function validArtworkPair(pair) {
  return pair !== null && typeof pair === 'object' && !Array.isArray(pair)
    && Object.entries(pair).every(([role, name]) => ART_ROLES.includes(role)
      && typeof name === 'string' && ART_FILE_RE.test(name) && name.startsWith(`art-${role}-`));
}

function validSizeEntry(entry) {
  if (!Array.isArray(entry) || !entry.length || entry.length > MAX_ART_DESIGNS) return false;
  const ids = new Set();
  return entry.every((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const { id, ...pair } = item;
    if (typeof id !== 'string' || !DESIGN_ID_RE.test(id) || ids.has(id)) return false;
    ids.add(id);
    return validArtworkPair(pair) && Object.keys(pair).length > 0;
  });
}

// Set only by the artwork routes, never by the setup form.
function validArtwork(artwork) {
  if (artwork === undefined) return true;
  if (artwork === null || typeof artwork !== 'object' || Array.isArray(artwork)) return false;
  const { sizes, ...all } = artwork;
  if (!validArtworkPair(all)) return false;
  if (sizes === undefined) return true;
  if (sizes === null || typeof sizes !== 'object' || Array.isArray(sizes)) return false;
  return Object.values(sizes).every(validSizeEntry);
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
    if (typeof event?.slug !== 'string' || !validArtwork(event.artwork)) return false;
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
  if (input.action === 'replaceLink') {
    if (!active || Object.keys(input).length !== 2) return null;
    const linkVersion = crypto.randomBytes(16).toString('hex');
    return { active, events: events.map(e => e.slug === active ? { ...e, linkVersion } : e) };
  }
  if (input.action === 'switch') {
    if (Object.keys(input).length !== 3 || !events.some(e => e.slug === input.target)) return null;
    return { active: input.target, events };
  }
  if (!['create', 'edit'].includes(input.action) || !validSettings(input)
    || Object.keys(input).some(key => !fields.has(key))) return null;
  const slug = input.action === 'create' ? `party-${crypto.randomBytes(12).toString('hex')}` : active;
  const { action, current, ...settings } = input;
  const event = { ...settings, name: settings.name.trim(), slug };
  const previous = events.find(e => e.slug === slug);
  if (input.action === 'edit' && previous?.artwork) event.artwork = previous.artwork;
  if (previous?.linkVersion) event.linkVersion = previous.linkVersion;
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
