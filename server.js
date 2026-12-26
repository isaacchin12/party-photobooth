// Party photobooth server.
//
// Serves the booth app itself (single origin, no CORS needed — see
// CLAUDE.md "Architecture: Railway, single origin") and
// handles the guest handoff: create a session, accept the uploaded strip
// JPEG + replay GIF, and serve a mobile-friendly landing page at /s/:id.
//
// Zero runtime dependencies on purpose — Node.js built-ins only, matching
// the project's no-build/no-node_modules character.
//
// EVENT selects the base artwork and layout. Browser settings live in DATA_DIR.

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ART_CHOICES, GENERATED_EVENT_SLUG_RE, eventConfig, readEvents, saveEvents, updateEvents } from './server-events.js';
import { ART_DIR, ART_FILE_RE, ART_ROLES, DESIGN_ID_RE, MAX_ART_DESIGNS, MAX_ART_UPLOAD_BYTES, artName, inspectArtwork, usedArtworkFiles } from './server-artwork.js';
import { bearer, clientIp, cookie, passwordMatches, positiveInt, rateCounter, setCookie } from './server-access.js';
import { googleSignIn } from './server-google.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8000;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'output'));
const PUBLIC_DIR = path.join(__dirname, 'public');
const SERVER_PAGES = new Map([
  ['/', 'party.html'],
  ['/party.html', 'party.html'],
  ['/home.html', 'home.html'],
  ['/join.html', 'join.html'],
  ['/strip-preview.html', 'strip-preview.html'],
]);

// ============ Events ============
// Each event's sessions live in DATA_DIR/<slug>/, so two parties' photos never
// mix. The operator (ADMIN_TOKEN) has one active event at a time; every event
// of every Google organiser is live at once. Sessions from before the
// per-event split sit directly in DATA_DIR/<id> — see findSession().
const BASE_SLUG = process.env.EVENT || 'example';
const EVENT_DIR = path.join(__dirname, 'events', BASE_SLUG);
const SETTINGS_FILE = path.join(DATA_DIR, '.events', BASE_SLUG + '.json');
const ORGANISERS_DIR = path.join(DATA_DIR, '.organisers');
const EVENT_SLUG_RE = /^[a-z0-9][a-z0-9-]{2,40}$/;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{8}$/;
// Every event accepting uploads, by slug: the operator's active event (`party`)
// plus all organiser events.
const events = new Map();
// Google organisers by id: { id, file, registry: { email, active, events } }.
const organisers = new Map();
let baseConfig, party, BASE_ART_FILES, VALID_SIZE_IDS;
try {
  if (!EVENT_SLUG_RE.test(BASE_SLUG)) throw new Error('slug must be lowercase letters, digits and dashes');
  if (SESSION_ID_RE.test(BASE_SLUG)) throw new Error('event slug must not be exactly 8 characters');
  baseConfig = JSON.parse(await fsp.readFile(path.join(EVENT_DIR, 'config.json'), 'utf8'));
  BASE_ART_FILES = artFiles(baseConfig);
  VALID_SIZE_IDS = new Set(baseConfig.styles?.length ? baseConfig.styles.map(s => s.id) : ['default']);
  party = activeParty(await readEvents(SETTINGS_FILE, BASE_SLUG));
} catch (err) {
  console.error(`can't load event "${BASE_SLUG}" from ${EVENT_DIR}: ${err.message}`);
  process.exit(1);
}

// The artwork filenames a config names.
function artFiles(config) {
  return new Set([
    config.art,
    ...(config.designs || []),
    ...(config.styles || []).flatMap(s => [s.art, ...(s.designs || [])]),
  ]
    .flatMap(art => Object.values(art || {}))
    .filter(v => typeof v === 'string' && /^[\w.-]+\.\w+$/.test(v)));
}

function eventFields(slug, settings) {
  const config = eventConfig(baseConfig, BASE_SLUG, settings);
  return {
    settings, config, files: artFiles(config),
    name: escapeHtml(config.name),
    prefix: String(config.filenamePrefix || slug).replace(/[^A-Za-z0-9_-]/g, ''),
    accent: /^#[0-9A-Fa-f]{6}$/.test(config.accent || '') ? config.accent : '#ff2e93',
  };
}

// An event plus its session index. owner is the organiser id, or null for the operator's event.
function liveEvent(slug, settings, owner = null) {
  return {
    slug, owner, dir: path.join(DATA_DIR, slug), ...eventFields(slug, settings),
    ids: new Set(), clientSessions: new Map(), tokens: new Map(), creating: new Map(), pending: new Set(),
    count: 0, allocating: 0, bytes: 0, wall: { at: 0, items: [], keyToId: new Map() },
  };
}

function activeParty(registry) {
  const settings = registry.events.find(e => e.slug === registry.active);
  return { ...liveEvent(registry.active, settings), registry };
}

// The sweep uses session directory mtime so a late upload can extend retention.
const RETENTION_DAYS = process.env.RETENTION_DAYS === undefined
  ? 30
  : Number(process.env.RETENTION_DAYS);
if (!Number.isFinite(RETENTION_DAYS) || RETENTION_DAYS < 0) {
  console.error(`invalid RETENTION_DAYS: ${process.env.RETENTION_DAYS}`);
  process.exit(1);
}
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;
const MAX_UPLOAD_BYTES = positiveInt('MAX_UPLOAD_BYTES', 25 * 1024 * 1024);
const MAX_STORAGE_BYTES = positiveInt('MAX_STORAGE_BYTES', 2 * 1024 * 1024 * 1024);
const MAX_SESSIONS = positiveInt('MAX_SESSIONS', 4096);
const MAX_PENDING_SESSIONS = positiveInt('MAX_PENDING_SESSIONS', 128);
const MAX_CONCURRENT_WRITES = positiveInt('MAX_CONCURRENT_WRITES', 32);
const MAX_ORGANISER_WRITES = Math.min(positiveInt('MAX_ORGANISER_WRITES', 12), Math.max(1, MAX_CONCURRENT_WRITES - 1));
const WRITE_REQUESTS_PER_MINUTE = positiveInt('WRITE_REQUESTS_PER_MINUTE', 600);
const IP_WRITE_REQUESTS_PER_MINUTE = positiveInt('IP_WRITE_REQUESTS_PER_MINUTE', 300);
const IP_REJECTED_WRITES_PER_MINUTE = Math.min(120, IP_WRITE_REQUESTS_PER_MINUTE);
const WRITE_TIMEOUT_MS = positiveInt('WRITE_TIMEOUT_MS', 300000);
const PENDING_SESSION_MS = positiveInt('PENDING_SESSION_MS', 24 * 60 * 60 * 1000);
const SESSION_STORAGE_BYTES = 4096; // Reserve room for the directory and two copies of its metadata.
const BOOTH_TOKEN = process.env.BOOTH_TOKEN || '';

// The operator's event setup and bulk retrieval. Unset, with Google sign-in
// also off, means the /admin routes don't exist at all (they 404 like any
// other unknown path) — fail closed, so a deploy that forgets the variable
// can't accidentally expose every guest's photos.
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
if (BOOTH_TOKEN && BOOTH_TOKEN === ADMIN_TOKEN) throw new Error('BOOTH_TOKEN and ADMIN_TOKEN must differ');

// Google sign-in lets anyone with a Google account become an organiser with
// their own events. It is on only when all three variables are set.
const BASE_URL = (process.env.BASE_URL || '').replace(/\/+$/, '');
const { GOOGLE_CLIENT_ID = '', GOOGLE_CLIENT_SECRET = '' } = process.env;
let google = null;
if (GOOGLE_CLIENT_ID || GOOGLE_CLIENT_SECRET) {
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !/^https?:\/\/[^/]+$/.test(BASE_URL)) {
    console.error('Google sign-in needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and BASE_URL (such as https://booth.example.com)');
    process.exit(1);
  }
  google = googleSignIn({
    clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET, baseUrl: BASE_URL,
    discoveryUrl: process.env.NODE_ENV === 'test' ? process.env.GOOGLE_DISCOVERY_URL || undefined : undefined,
  });
}
// Per organiser, across all their events. A photo is one guest session.
const ORGANISER_MAX_PHOTOS = positiveInt('ORGANISER_MAX_PHOTOS', 300);
const ORGANISER_MAX_STORAGE_BYTES = positiveInt('ORGANISER_MAX_STORAGE_BYTES', 1024 * 1024 * 1024);
const ORGANISER_DISK_RESERVE_BYTES = positiveInt('ORGANISER_DISK_RESERVE_BYTES', 1024 * 1024 * 1024);
const TYPICAL_SESSION_BYTES = 4 * 1024 * 1024;
// Signs event links, booth codes and booth cookies; kept in DATA_DIR so they survive restarts.
let SECRET = null;

const GUEST_FILENAMES = new Set(['strip.jpg', 'replay.gif']);
const PRINT_FILENAME = 'print.jpg';
const ADMIN_FILENAMES = new Set([...GUEST_FILENAMES, PRINT_FILENAME]);
const UPLOAD_FILENAMES = new Set([...ADMIN_FILENAMES, 'thumb.jpg']);
const STALE_TEMP_RE = new RegExp(
  `^\\.(?:(?:${[...UPLOAD_FILENAMES].map((name) => name.replace(/\./g, '\\.')).join('|')})\\.[a-f0-9]{12}\\.upload|delivery\\.json\\.[a-f0-9]{12}\\.tmp)$`
);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

// ============ Storage helpers ============
function sessionEvent(id) {
  for (const ev of events.values()) if (ev.ids.has(id)) return ev;
  return null;
}

// Read-side lookup for guest links. Checks the live events first, then the
// pre-multi-event layout (DATA_DIR/<id>) so QR codes handed out at earlier
// parties keep working. Never written to or swept — read-only fallback, so
// ev is null there and no deletion date applies.
async function findSession(id) {
  const ev = sessionEvent(id);
  for (const [owner, dir] of [[ev, ev && path.join(ev.dir, id)], [null, path.join(DATA_DIR, id)]]) {
    const stat = dir && await fsp.stat(dir).catch(() => null);
    if (stat?.isDirectory()) return { ev: owner, dir, mtimeMs: stat.mtimeMs };
  }
  return null;
}

// Match the retention sweep's cutoff when displaying its date.
function deletionDate(mtimeMs) {
  return new Date(mtimeMs + RETENTION_MS).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ============ HTTP helpers ============
function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
  });
  res.end(data);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
  });
  res.end(html);
}

function notFound(res) {
  sendJson(res, 404, { error: 'not found' });
}

async function sendFile(res, filePath, { download, cache } = {}) {
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    return notFound(res);
  }
  if (!stat.isFile()) return notFound(res);

  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
  };
  if (download) {
    headers['Content-Disposition'] = `attachment; filename="${download}"`;
  }
  if (cache) headers['Cache-Control'] = cache;
  res.writeHead(200, headers);
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

async function readBody(req, maxBytes) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

function rejectWrite(res, status, error, retryAfter) {
  res.setHeader('Connection', 'close');
  res.setHeader('Cache-Control', 'no-store');
  if (retryAfter) res.setHeader('Retry-After', retryAfter);
  sendJson(res, status, { error });
}

// Serves a SERVER_PAGES entry, or else a path under public/, refusing to escape
// it, so server.js, events/ and the data dir are never reachable.
async function serveStatic(req, res, urlPath) {
  const page = SERVER_PAGES.get(urlPath);
  if (page) return sendFile(res, path.join(__dirname, 'server-pages', page));
  const rel = urlPath.replace(/^\/+/, '');
  const resolved = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!resolved.startsWith(PUBLIC_DIR + path.sep)) return notFound(res); // path traversal guard
  return sendFile(res, resolved);
}

// /event/<file> — the booth's event config and art, whitelisted by name.
async function serveEventFile(req, res, ev, name) {
  res.setHeader('Cache-Control', google ? 'no-store' : 'no-cache');
  if (name === 'config.json') return sendJson(res, 200, ev.config);
  if (!ev.files.has(name)) return notFound(res);
  return sendFile(res, path.join(ART_FILE_RE.test(name) ? path.join(ev.dir, ART_DIR) : EVENT_DIR, name));
}

// ============ Guest landing page ============
// Only live, retention-managed sessions get a deletion notice.
function guestPageHtml(id, status, current, deleteAt = null) {
  const theme = current.config.theme === 'dark' ? 'dark' : 'light';
  const pageBackground = current.config.page?.background
    ? `--page-bg: ${escapeHtml(current.config.page.background)};`
    : '';
  const media = (kind, url, label) => `<section class="guest-media" id="${kind}Section" ${url ? '' : 'hidden'}>
    <h2>${label}</h2><img id="${kind}Image" ${url ? `src="${url}"` : ''} alt="${label}">
  </section>`;
  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${current.name} — Your photos</title>
  ${google || status.missing ? '' : `<link rel="icon" href="/event/${escapeHtml(current.config.art?.icon || 'icon.png')}">`}
<link rel="stylesheet" href="/css/theme.css">
<link rel="stylesheet" href="/css/guest.css">
<style>:root { --accent: ${current.accent}; ${pageBackground} }</style>
<script src="/js/guest.js" defer></script>
</head>
<body data-session="${id}" data-prefix="${current.prefix}" data-gif="${status.gif}" data-missing="${!!status.missing}">
<main class="guest-wrap">
  <header class="guest-header">
    <p class="event-name">${current.name}</p>
    ${google || status.missing ? '' : '<a class="touch-link" href="/"><span aria-hidden="true">←</span> Back to booth</a>'}
  </header>
  <div class="delivery-heading">
    <h1 id="deliveryTitle" aria-live="polite">${status.missing ? 'Photos unavailable.' : status.strip === 'ready' ? (status.gif === 'ready' ? 'Your photo strip and GIF are ready.' : 'Your photo strip is ready.') : 'Your photos are on their way.'}</h1>
    <p id="deliveryStatus" role="status">${status.missing ? 'Scan the photo QR again or ask the host to open your strip in Gallery.' : status.gif === 'pending' ? 'Your GIF will appear here when it finishes.' : status.gif === 'unavailable' ? 'A replay isn’t available for this session.' : ''}</p>
  </div>
  <div id="photoContent" ${status.missing ? 'hidden' : ''}>
  <div class="save-actions" aria-label="Save your photos">
    <button id="saveStrip" disabled>Preparing strip…</button>
    <button id="saveGif" class="ghost" disabled ${status.gif === 'not_requested' ? 'hidden' : ''}>${status.gif === 'unavailable' ? 'Replay unavailable' : 'Preparing GIF…'}</button>
  </div>
  <p id="saveStatus" class="save-status" role="status"></p>
  <button id="checkAgain" class="ghost" hidden>Check again</button>
  <p class="save-hint">On iPhone, choose Save Image in the share sheet. You can also touch and hold the image.</p>
  ${deleteAt ? `<p class="save-hint" id="deletionNotice">These photos are deleted from the booth server on ${deleteAt}. Save them to keep them.</p>` : ''}
  <div class="fallback-links" id="fallbackLinks" hidden>
    <a class="touch-link" id="stripDownload" href="/s/${id}/strip.jpg" download hidden>Download strip directly</a>
    <a class="touch-link" id="gifDownload" href="/s/${id}/replay.gif" download hidden>Download GIF directly</a>
  </div>
  <div class="guest-prints">
    ${media('strip', status.stripUrl, 'Photo strip')}
    ${media('gif', status.gifUrl, 'GIF replay')}
  </div>
  </div>
  <footer class="guest-footer"><a class="touch-link privacy-link" href="/privacy.html">Privacy policy</a></footer>
</main>
</body></html>`;
}

// Delivery metadata is private, written atomically, and indexed again after
// restart so a lost create response cannot create a second guest session.
const DELIVERY_META = '.delivery.json';
const WRITE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const activeArtifacts = new Set();
const organiserWrites = new Map();
let activeWrites = 0;
const artworkOwners = [];
let diskBytesInFlight = 0;
let sweeping = false;

const writeRates = rateCounter(60000);
const globalWriteRate = rateCounter(60000);
const rejectedWriteRates = rateCounter(60000);

// Operator booths sign with BOOTH_TOKEN, so changing it signs them out.
function boothSignature(ev, scope) {
  return crypto.createHmac('sha256', ev.owner ? SECRET : BOOTH_TOKEN).update(`${ev.slug}/${scope}`).digest('base64url');
}

// What an organiser types at /booth/login to tie a booth to one event.
function boothCode(slug) {
  const hex = crypto.createHmac('sha256', SECRET).update(`booth-code/${slug}`).digest('hex');
  return hex.slice(0, 12).toUpperCase().match(/.{4}/g).join('-');
}

function codeEvent(offered) {
  const code = String(offered || '').toUpperCase().replace(/[^0-9A-F]/g, '');
  if (code.length !== 12) return null;
  for (const ev of events.values()) {
    if (ev.owner && passwordMatches(code, boothCode(ev.slug).replace(/-/g, ''))) return ev;
  }
  return null;
}

// The link and the device cookie use separate HMAC scopes. A replacement
// invalidates link devices without disturbing iPads signed in by code.
function eventToken(ev) {
  return boothSignature(ev, `invite/${ev.settings.linkVersion || ''}`);
}

function linkEvent(offered) {
  let match = null;
  for (const ev of events.values()) {
    if (ev.owner && passwordMatches(offered, eventToken(ev))) match = ev;
  }
  return match;
}

function deviceSignature(ev, expires, nonce, link) {
  const scope = link ? `link/${ev.settings.linkVersion || ''}` : 'device';
  return boothSignature(ev, `${scope}/${expires}/${nonce}`);
}

const BOOTH_COOKIE = 'booth_writer';
const BOOTH_SESSION_SECONDS = 7 * 24 * 60 * 60;
const ORGANISER_BOOTH_COOKIE_SECONDS = 400 * 24 * 60 * 60;

// The event this device signed in to as a booth, while it still accepts uploads.
function boothEvent(value) {
  const match = /^([a-z0-9-]{3,41})\.(\d{1,16})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})(\.link)?$/.exec(value);
  if (!match) return null;
  const [, slug, expires, nonce, signature, link] = match;
  const ev = events.get(slug);
  if (!ev || (!ev.owner && !BOOTH_TOKEN) || Number(expires) <= Date.now()) return null;
  return passwordMatches(signature, deviceSignature(ev, expires, nonce, link)) ? ev : null;
}

function withShownEvent(req, res, run) {
  const value = cookie(req, BOOTH_COOKIE);
  const ev = boothEvent(value);
  const slug = value.split('.', 1)[0];
  const stale = !ev && GENERATED_EVENT_SLUG_RE.test(slug) && !party.registry.events.some(event => event.slug === slug);
  const expected = req.headers['x-event-slug'];
  if (stale || (google && (!ev || (expected && expected !== ev.slug)))) {
    return rejectWrite(res, 401, 'Booth sign-in required.');
  }
  return run(ev || party);
}

function writableEvent(req, id) {
  const ev = SESSION_ID_RE.test(id) && sessionEvent(id);
  const offered = bearer(req);
  return ev && WRITE_TOKEN_RE.test(offered) && passwordMatches(offered, ev.tokens.get(id)) ? ev : null;
}

// Organiser totals across all their events, from the counters the limits use.
function usage(organiser) {
  const list = organiser.registry.events.map(e => events.get(e.slug)).filter(Boolean);
  return { list, photos: list.reduce((n, ev) => n + ev.count, 0), bytes: list.reduce((n, ev) => n + ev.bytes, 0) };
}

// Why an organiser's event can't take `bytes` more (or one more photo), or ''.
function organiserLimit(ev, bytes, photo = false) {
  if (!ev.owner) return '';
  const used = usage(organisers.get(ev.owner));
  if (photo && used.photos >= ORGANISER_MAX_PHOTOS) {
    return `Photo limit reached: this organiser has used all ${ORGANISER_MAX_PHOTOS} photos.`;
  }
  if (used.bytes + bytes > ORGANISER_MAX_STORAGE_BYTES) {
    return `Storage limit reached: this organiser has used its ${formatBytes(ORGANISER_MAX_STORAGE_BYTES)}.`;
  }
  return '';
}

function diskLimit(ev, bytes) {
  if (!ev.owner) return '';
  const { bavail, bsize } = fs.statfsSync(DATA_DIR);
  return bavail * bsize - diskBytesInFlight - bytes < ORGANISER_DISK_RESERVE_BYTES ? 'Storage limit reached.' : '';
}

// resolve() returns the authorized event, or null.
async function withSessionWrite(req, res, resolve, run) {
  if (!BOOTH_TOKEN && !google) return rejectWrite(res, 503, 'Booth uploads are disabled.');
  const ip = clientIp(req);
  const ev = resolve();
  if (!ev) {
    const retry = rejectedWriteRates.wait(ip, IP_REJECTED_WRITES_PER_MINUTE);
    if (retry) return rejectWrite(res, 429, 'Too many unauthorized write requests.', retry);
    rejectedWriteRates.hit(ip);
    return rejectWrite(res, 401, 'Booth write authorization required.');
  }
  return await limitedWrite(req, res, ev, run);
}

// The concurrency, rate and time limits every stored write shares.
async function limitedWrite(req, res, ev, run) {
  const ip = clientIp(req);
  const ownerWrites = organiserWrites.get(ev.owner) ?? 0;
  if (sweeping || activeWrites >= MAX_CONCURRENT_WRITES || ownerWrites >= MAX_ORGANISER_WRITES) {
    return rejectWrite(res, 429, 'Booth is busy. Retry shortly.', 1);
  }
  const retry = globalWriteRate.wait('all', WRITE_REQUESTS_PER_MINUTE) || writeRates.wait(ip, IP_WRITE_REQUESTS_PER_MINUTE);
  if (retry) return rejectWrite(res, 429, 'Too many write requests.', retry);
  globalWriteRate.hit('all');
  writeRates.hit(ip);
  activeWrites++;
  if (ev.owner) organiserWrites.set(ev.owner, ownerWrites + 1);
  const timeout = setTimeout(() => req.destroy(), WRITE_TIMEOUT_MS);
  req.once('end', () => clearTimeout(timeout));
  res.setHeader('Cache-Control', 'no-store');
  try { return await run(ev); }
  finally {
    clearTimeout(timeout);
    activeWrites--;
    if (ev.owner) {
      const remaining = organiserWrites.get(ev.owner) - 1;
      if (remaining) organiserWrites.set(ev.owner, remaining);
      else organiserWrites.delete(ev.owner);
    }
  }
}

async function readDelivery(dir) {
  try { return JSON.parse(await fsp.readFile(path.join(dir, DELIVERY_META), 'utf8')); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}
async function writeDelivery(dir, metadata) {
  const target = path.join(dir, DELIVERY_META);
  const temporary = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try { await fsp.writeFile(temporary, JSON.stringify(metadata)); await fsp.rename(temporary, target); }
  finally { await fsp.rm(temporary, { force: true }); }
}
async function storedBytes(dir, root) {
  let total = 0;
  const session = path.dirname(dir) === root && SESSION_ID_RE.test(path.basename(dir));
  if (session) total += SESSION_STORAGE_BYTES;
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await storedBytes(file, root);
    if (entry.isFile() && !(session && entry.name === DELIVERY_META)) total += (await fsp.lstat(file)).size;
  }
  return total;
}

// Sweeps one event directory and rebuilds its delivery index if the event is live.
async function indexEvent(root, startup, ev) {
  const now = Date.now();
  const ids = new Set();
  const keys = new Map();
  const tokens = new Map();
  const pending = new Set();
  for (const entry of await fsp.readdir(root, { withFileTypes: true })) {
    const id = entry.name;
    if (!entry.isDirectory() || !SESSION_ID_RE.test(id)) continue;
    const dir = path.join(root, id);
    const stat = await fsp.lstat(dir);
    if (startup) {
      for (const name of await fsp.readdir(dir)) {
        if (STALE_TEMP_RE.test(name)) {
          await fsp.rm(path.join(dir, name), { force: true });
        }
      }
    }
    if (RETENTION_MS && now - stat.mtimeMs > RETENTION_MS) {
      await fsp.rm(dir, { recursive: true, force: true });
      ev?.tokens.delete(id);
      ev?.ids.delete(id);
      if (ev) ev.wall.at = 0;
      console.log(`swept expired session: ${id}`);
      continue;
    }
    if (!ev) continue;
    const meta = await readDelivery(dir);
    // Incomplete sessions leave the pending quota after a day by default.
    // Keep the directory and its key for late retries and retention.
    if (meta && now - (meta.createdAt ?? stat.mtimeMs) < PENDING_SESSION_MS && !(await artifactExists(dir, 'strip.jpg'))) {
      pending.add(id);
    }
    ids.add(id);
    if (typeof meta?.writeToken === 'string' && WRITE_TOKEN_RE.test(meta.writeToken)) tokens.set(id, meta.writeToken);
    if (meta?.clientSessionId && keys.size < MAX_SESSIONS) keys.set(meta.clientSessionId, id);
  }
  if (!ev) return;
  if (startup) await removeUnusedArtwork(ev);
  const bytes = await storedBytes(root, root);
  Object.assign(ev, { ids, tokens, clientSessions: keys, pending, count: ids.size, bytes });
}

// A crash between writing artwork and saving its name can leave a file behind.
async function removeUnusedArtwork(ev) {
  const dir = path.join(ev.dir, ART_DIR);
  const used = usedArtworkFiles(ev.settings?.artwork);
  for (const name of await fsp.readdir(dir).catch(() => [])) {
    if (!used.has(name)) await fsp.rm(path.join(dir, name), { force: true });
  }
}

// Sweeps every stored event. With `next`, instead indexes the operator's next
// event before publishing it.
async function maintainStorage({ startup = false, next } = {}) {
  if (activeWrites || sweeping) return false;
  sweeping = true;
  try {
    if (!next) {
      const directories = new Set(events.keys());
      if (RETENTION_MS) {
        const baseSlugs = new Set(await fsp.readdir(path.dirname(EVENT_DIR)));
        for (const name of await fsp.readdir(path.dirname(SETTINGS_FILE)).catch(err => {
          if (err.code !== 'ENOENT') throw err;
          return [];
        })) {
          if (name.endsWith('.json')) baseSlugs.add(name.slice(0, -5));
        }
        for (const entry of await fsp.readdir(DATA_DIR, { withFileTypes: true })) {
          const slug = entry.name;
          if (!entry.isDirectory() || !EVENT_SLUG_RE.test(slug) || SESSION_ID_RE.test(slug)) continue;
          if (baseSlugs.has(slug) || GENERATED_EVENT_SLUG_RE.test(slug)) directories.add(slug);
        }
      }
      for (const slug of directories) {
        try { await indexEvent(path.join(DATA_DIR, slug), startup, events.get(slug)); }
        catch (err) {
          if (startup) throw err;
          console.error(`storage maintenance failed for ${slug}:`, err);
        }
      }
      return true;
    }
    await fsp.mkdir(next.dir, { recursive: true });
    if (!(await fsp.lstat(next.dir)).isDirectory()) throw new Error('Invalid event directory');
    await indexEvent(next.dir, startup, next);
    await saveEvents(SETTINGS_FILE, next.registry);
    events.delete(party.slug);
    party = next;
    events.set(party.slug, party);
    return true;
  } finally { sweeping = false; }
}
async function artifactExists(dir, name) {
  const stat = await fsp.lstat(path.join(dir, name)).catch(() => null);
  return !!stat?.isFile() && stat.size > 0;
}
async function deliveryStatus(id, dir) {
  const [meta, strip, gif] = await Promise.all([
    readDelivery(dir), artifactExists(dir, 'strip.jpg'), artifactExists(dir, 'replay.gif'),
  ]);
  return {
    strip: strip ? 'ready' : 'pending',
    gif: gif ? 'ready' : meta?.gifUnavailable ? 'unavailable' : meta?.gifExpected ? 'pending' : 'not_requested',
    stripUrl: strip ? `/s/${id}/strip.jpg` : null,
    gifUrl: gif ? `/s/${id}/replay.gif` : null,
  };
}
function eventMatches(req, res, ev, slug = req.headers['x-event-slug']) {
  if (slug && slug !== ev.slug) {
    rejectWrite(res, 409, 'This session belongs to a different event.');
    return false;
  }
  return true;
}
// ev is the authorized event for a PATCH; GET looks the session up.
async function handleSessionStatus(req, res, id, ev) {
  if (!SESSION_ID_RE.test(id)) return notFound(res);
  res.setHeader('Cache-Control', 'no-store');
  const dir = ev ? path.join(ev.dir, id) : (await findSession(id))?.dir;
  if (!dir || !(await fsp.lstat(dir).catch(() => null))?.isDirectory()) return notFound(res);
  if (req.method === 'PATCH') {
    if (!eventMatches(req, res, ev)) return;
    const artifact = `${id}/status`;
    if (activeArtifacts.has(artifact)) return rejectWrite(res, 429, 'Status update in progress.', 1);
    activeArtifacts.add(artifact);
    try {
      let input;
      try { input = JSON.parse(await readBody(req, 4096)); }
      catch { return rejectWrite(res, 400, 'Invalid status update.'); }
      if (input?.gif !== 'unavailable') return sendJson(res, 400, { error: 'Only unavailable may be set.' });
      const meta = await readDelivery(dir);
      if (!meta) return notFound(res);
      if (!meta.gifUnavailable) await writeDelivery(dir, { ...meta, gifUnavailable: true });
    } finally { activeArtifacts.delete(artifact); }
  }
  sendJson(res, 200, await deliveryStatus(id, dir));
}

// ============ Route handlers ============
async function handleCreateSession(req, res, ev) {
  let input;
  try { const body = await readBody(req, 4096); input = body.length ? JSON.parse(body) : {}; }
  catch { return rejectWrite(res, 400, 'Invalid session request.'); }
  if (!input || Array.isArray(input) || typeof input !== 'object') return sendJson(res, 400, { error: 'Invalid session request.' });
  if (!eventMatches(req, res, ev, input.eventSlug)) return;
  const key = input.clientSessionId;
  if (key !== undefined && (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(key))) {
    return sendJson(res, 400, { error: 'Invalid client session ID.' });
  }
  if (input.gifExpected !== undefined && typeof input.gifExpected !== 'boolean') {
    return sendJson(res, 400, { error: 'Invalid GIF expectation.' });
  }
  const previousId = input.remoteId;
  if (previousId !== undefined && (typeof previousId !== 'string' || !SESSION_ID_RE.test(previousId))) {
    return sendJson(res, 400, { error: 'Invalid remote session ID.' });
  }
  if (input.createdAt !== undefined && (!Number.isSafeInteger(input.createdAt) || input.createdAt <= 0)) {
    return sendJson(res, 400, { error: 'Invalid creation time.' });
  }
  const sessionDir = (id) => path.join(ev.dir, id);
  const create = async () => {
    const known = key ? ev.clientSessions.get(key) : undefined;
    if (known) {
      const dir = sessionDir(known);
      if (!(await fsp.lstat(dir).catch(() => null))?.isDirectory()) return null;
      const meta = await readDelivery(dir);
      if (meta?.clientSessionId !== key) return null;
      let writeToken = meta.writeToken;
      if (typeof writeToken !== 'string' || !WRITE_TOKEN_RE.test(writeToken)) {
        writeToken = crypto.randomBytes(32).toString('base64url');
        await writeDelivery(dir, { ...meta, writeToken });
      }
      ev.tokens.set(known, writeToken);
      return { id: known, writeToken };
    }
    if (previousId || (RETENTION_MS && Date.now() - input.createdAt > RETENTION_MS)) return null;
    if (ev.pending.size + ev.allocating >= MAX_PENDING_SESSIONS) return false;
    if (ev.count >= MAX_SESSIONS || ev.bytes + SESSION_STORAGE_BYTES > MAX_STORAGE_BYTES) return false;
    const limit = organiserLimit(ev, SESSION_STORAGE_BYTES, true) || diskLimit(ev, SESSION_STORAGE_BYTES);
    if (limit) return { limit };
    ev.count++;
    ev.allocating++;
    ev.bytes += SESSION_STORAGE_BYTES;
    if (ev.owner) diskBytesInFlight += SESSION_STORAGE_BYTES;
    let id;
    try {
      for (;;) {
        // Guest links search all live events, so check the other live indexes too.
        const candidate = crypto.randomBytes(6).toString('base64url');
        if (sessionEvent(candidate)) continue;
        try { await fsp.mkdir(sessionDir(candidate)); id = candidate; break; }
        catch (err) { if (err.code !== 'EEXIST') throw err; }
      }
      ev.ids.add(id);
      const writeToken = crypto.randomBytes(32).toString('base64url');
      await writeDelivery(sessionDir(id), { clientSessionId: key, gifExpected: !!input.gifExpected, createdAt: Date.now(), writeToken });
      ev.tokens.set(id, writeToken);
      if (key) ev.clientSessions.set(key, id);
      ev.pending.add(id);
      return { id, writeToken };
    } catch (err) {
      if (id) {
        await fsp.rm(sessionDir(id), { recursive: true, force: true });
        ev.ids.delete(id);
      }
      ev.count--;
      ev.bytes -= SESSION_STORAGE_BYTES;
      throw err;
    } finally {
      if (ev.owner) diskBytesInFlight -= SESSION_STORAGE_BYTES;
      ev.allocating--;
    }
  };
  // An old outbox asking for a specific remote ID can recover only that ID.
  if (previousId && ev.clientSessions.get(key) !== previousId) return sendJson(res, 410, { error: 'Session expired.' });
  let pending = key && ev.creating.get(key);
  if (!pending) {
    pending = create();
    if (key) ev.creating.set(key, pending);
  }
  try {
    const session = await pending;
    if (session === null) return sendJson(res, 410, { error: 'Session expired.' });
    if (!session?.id) return rejectWrite(res, 507, session?.limit || 'Session storage or pending delivery limit reached.', 60);
    sendJson(res, 200, session);
  }
  finally { if (key && ev.creating.get(key) === pending) ev.creating.delete(key); }
}

async function handleUpload(req, res, ev, id, filename) {
  if (!eventMatches(req, res, ev)) return;
  if (!SESSION_ID_RE.test(id) || !UPLOAD_FILENAMES.has(filename)) return rejectWrite(res, 404, 'not found');

  const dir = path.join(ev.dir, id);
  const artifact = `${id}/${filename}`;
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MAX_UPLOAD_BYTES) return rejectWrite(res, 413, 'Payload too large.');
  const limit = organiserLimit(ev, declared) || diskLimit(ev, declared || 1);
  if (ev.bytes + declared > MAX_STORAGE_BYTES || limit) return rejectWrite(res, 507, limit || 'Storage limit reached.', 60);
  if (activeArtifacts.has(artifact)) return rejectWrite(res, 429, 'Upload in progress.', 1);
  activeArtifacts.add(artifact);

  const dest = path.join(dir, filename);
  const temporary = path.join(dir, `.${filename}.${crypto.randomBytes(6).toString('hex')}.upload`);
  let handle;
  let reserved = 0;
  let rejection;
  try {
    const stat = await fsp.lstat(dir).catch(() => null);
    if (!stat?.isDirectory()) return rejectWrite(res, 404, 'not found');
    handle = await fsp.open(temporary, 'wx');
    const hash = crypto.createHash('sha256');
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      if (reserved + chunk.length > MAX_UPLOAD_BYTES) {
        rejection = [413, 'Payload too large.'];
        break;
      }
      const full = organiserLimit(ev, chunk.length) || diskLimit(ev, chunk.length);
      if (ev.bytes + chunk.length > MAX_STORAGE_BYTES || full) {
        rejection = [507, full || 'Storage limit reached.', 60];
        break;
      }
      ev.bytes += chunk.length;
      reserved += chunk.length;
      hash.update(chunk);
      if (ev.owner) diskBytesInFlight += chunk.length;
      try { await handle.writeFile(chunk); }
      finally { if (ev.owner) diskBytesInFlight -= chunk.length; }
    }
    await handle.close();
    if (!reserved && !rejection) rejection = [400, 'Empty artifact.'];
    if (!rejection) {
      const previous = await fsp.lstat(dest).catch((err) => {
        if (err.code !== 'ENOENT') throw err;
        return null;
      });
      let identical = false;
      if (previous?.isFile() && previous.size === reserved) {
        const existing = crypto.createHash('sha256');
        for await (const chunk of fs.createReadStream(dest)) existing.update(chunk);
        identical = existing.digest('hex') === hash.digest('hex');
      }
      if (!identical) {
        // Publish only complete files, keeping the temporary file on the same filesystem.
        await fsp.rename(temporary, dest);
        ev.bytes -= previous?.isFile() ? previous.size : 0;
        reserved = 0;
        if (filename === 'strip.jpg') ev.pending.delete(id);
        if (filename === 'thumb.jpg') ev.wall.at = 0;
      }
    }
  } catch (err) {
    if (!req.destroyed || req.complete) throw err;
    return;
  } finally {
    try {
      if (handle) {
        await handle.close();
        await fsp.rm(temporary, { force: true });
      }
      ev.bytes -= reserved;
    } finally { activeArtifacts.delete(artifact); }
  }
  if (rejection) return rejectWrite(res, ...rejection);
  sendJson(res, 200, { ok: true });
}

async function handleGuestPage(req, res, id) {
  const session = SESSION_ID_RE.test(id) ? await findSession(id) : null;
  res.setHeader('Cache-Control', 'no-store');
  const anonymous = { name: 'Photobooth', prefix: 'photobooth', config: {}, accent: '#ff2e93' };
  if (!session) return sendHtml(res, 404, guestPageHtml('', { missing: true, strip: 'unavailable', gif: 'unavailable' }, anonymous));

  const { ev, dir, mtimeMs } = session;
  const deleteAt = ev && RETENTION_MS ? deletionDate(mtimeMs) : null;
  sendHtml(res, 200, guestPageHtml(id, await deliveryStatus(id, dir), ev || (google ? anonymous : party), deleteAt));
}

async function handleGuestFile(req, res, id, filename) {
  if (!SESSION_ID_RE.test(id)) return notFound(res);
  if (!GUEST_FILENAMES.has(filename)) return notFound(res);
  const session = await findSession(id);
  if (!session) return notFound(res);
  const prefix = session.ev?.prefix || (google ? 'photobooth' : party.prefix);
  const { dir } = session;
  const filePath = path.join(dir, filename);
  const downloadName = filename === 'strip.jpg' ? `${prefix}-strip.jpg` : `${prefix}-replay.gif`;
  await sendFile(res, filePath, { download: downloadName });
}

// ============ Booth wall: tonight's strips ============
// The decorative wall uses opaque keys (HMAC of the id with a secret made
// at boot) and only its small thumb.jpg is reachable, at /wall/<key>.jpg.
// The separate event gallery below intentionally exposes full guest links.
// Keys change on restart; the booth just re-fetches the list.
const WALL_SECRET = crypto.randomBytes(32);
const WALL_MAX = 120;
const WALL_TTL_MS = 10 * 1000;

function wallKey(id) {
  return crypto.createHmac('sha256', WALL_SECRET).update(id).digest('hex').slice(0, 16);
}

async function loadWall(ev) {
  if (Date.now() - ev.wall.at < WALL_TTL_MS) return ev.wall;
  const { dir } = ev;
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !SESSION_ID_RE.test(entry.name)) continue;
    const stat = await fsp.stat(path.join(dir, entry.name, 'thumb.jpg')).catch(() => null);
    if (stat?.isFile()) found.push({ id: entry.name, t: stat.mtimeMs });
  }
  found.sort((a, b) => b.t - a.t);
  const keyToId = new Map();
  const items = found.slice(0, WALL_MAX).map(({ id, t }) => {
    const key = wallKey(id);
    keyToId.set(key, id);
    return { key, t: Math.round(t) };
  });
  ev.wall = { at: Date.now(), items, keyToId };
  return ev.wall;
}

async function handleWallList(req, res, ev) {
  const { items } = await loadWall(ev);
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, { items });
}

async function handleWallThumb(req, res, ev, key) {
  if (!/^[0-9a-f]{16}$/.test(key)) return notFound(res);
  let id = ev.wall.keyToId.get(key);
  if (!id) id = (await loadWall(ev)).keyToId.get(key);
  if (!id) return notFound(res);
  await sendFile(res, path.join(ev.dir, id, 'thumb.jpg'), { cache: google ? 'no-store' : 'public, max-age=86400, immutable' });
}

// ============ Gallery ============
// Unlike the decorative wall, the gallery intentionally exposes guest links
// so anyone browsing this event can view its replays and scan a download QR.
// No legacy lookup and no WALL_MAX limit; a missing thumbnail is fine.
async function handleGalleryList(req, res, ev) {
  const sessions = await listSessions(GUEST_FILENAMES, ev.dir);
  const items = sessions.flatMap((session) => {
    const strip = session.files.find((file) => file.name === 'strip.jpg' && file.size > 0);
    if (!strip) return [];
    const guestUrl = `/s/${session.id}`;
    return [{
      id: session.id,
      uploadedAt: new Date(strip.mtimeMs).toISOString(),
      thumbnailUrl: `/api/gallery/${session.id}/thumbnail`,
      stripUrl: `${guestUrl}/strip.jpg`,
      gifUrl: session.files.some((file) => file.name === 'replay.gif' && file.size > 0)
        ? `${guestUrl}/replay.gif` : null,
      guestUrl,
    }];
  });
  items.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt) || a.id.localeCompare(b.id));
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, { items, retentionDays: RETENTION_DAYS });
}

async function handleGalleryThumbnail(req, res, ev, id) {
  if (!SESSION_ID_RE.test(id)) return notFound(res);
  // Reject symlink directories, as listSessions does, rather than following
  // an entry out of this event's storage.
  const dir = path.join(ev.dir, id);
  const entry = await fsp.lstat(dir).catch(() => null);
  if (!entry?.isDirectory()) return notFound(res);
  const strip = await fsp.lstat(path.join(dir, 'strip.jpg')).catch(() => null);
  if (!strip?.isFile() || !strip.size) return notFound(res);
  const thumb = await fsp.lstat(path.join(dir, 'thumb.jpg')).catch(() => null);
  const filename = thumb?.isFile() && thumb.size ? 'thumb.jpg' : 'strip.jpg';
  await sendFile(res, path.join(dir, filename), { cache: google ? 'no-store' : 'no-cache' });
}

// ============ Admin: event setup, listing + bulk download ============
// The event gallery supports individual browsing; these organiser-only
// routes also surface incomplete uploads and provide bulk retrieval.

const AUTH_MAX_FAILURES = 10;
const AUTH_LOCKOUT_MS = 15 * 60 * 1000;
const adminFailures = rateCounter(AUTH_LOCKOUT_MS);
const boothFailures = rateCounter(AUTH_LOCKOUT_MS);
const ADMIN_COOKIE = 'booth_admin';
const ADMIN_SESSION_SECONDS = positiveInt('ADMIN_SESSION_SECONDS', 12 * 60 * 60);
const MAX_ADMIN_SESSIONS = 128;
// Separate so open Google sign-ups can't evict the operator's sessions.
const MAX_ORGANISER_SESSIONS = 4096;
const adminSessions = new Map();
const organiserSessions = new Map();
let activeLogins = 0;

// status is 'ok', 'bad' or 'none'; organiser is unset for the operator.
function adminAuth(req) {
  const offered = bearer(req);
  if (offered) return { status: passwordMatches(offered, ADMIN_TOKEN) ? 'ok' : 'bad' };
  const id = cookie(req, ADMIN_COOKIE);
  if (adminSessions.get(id)?.expires > Date.now()) return { status: 'ok' };
  // An organiser session never falls back to operator access.
  const session = organiserSessions.get(id);
  const organiser = session?.expires > Date.now() && organisers.get(session.organiser);
  if (organiser) return { status: 'ok', organiser };
  adminSessions.delete(id);
  organiserSessions.delete(id);
  return { status: 'none' };
}

function startAdminSession(req, res, organiser) {
  const now = Date.now();
  const sessions = organiser ? organiserSessions : adminSessions;
  adminSessions.delete(cookie(req, ADMIN_COOKIE));
  organiserSessions.delete(cookie(req, ADMIN_COOKIE));
  for (const [id, { expires }] of sessions) if (expires <= now) sessions.delete(id);
  if (sessions.size >= (organiser ? MAX_ORGANISER_SESSIONS : MAX_ADMIN_SESSIONS)) sessions.delete(sessions.keys().next().value);
  const id = crypto.randomBytes(32).toString('base64url');
  sessions.set(id, { expires: now + ADMIN_SESSION_SECONDS * 1000, organiser: organiser?.id });
  // Lax so the cookie arrives on the redirect back from Google.
  setCookie(req, res, ADMIN_COOKIE, id, '/admin', ADMIN_SESSION_SECONDS, organiser ? 'Lax' : 'Strict');
}

function startBoothSession(req, res, ev, link = false) {
  const expires = Date.now() + BOOTH_SESSION_SECONDS * 1000;
  const nonce = crypto.randomBytes(16).toString('base64url');
  const signature = deviceSignature(ev, expires, nonce, link);
  // Path=/ so the booth page also loads this event's config, wall and gallery.
  const cookieSeconds = ev.owner ? ORGANISER_BOOTH_COOKIE_SECONDS : BOOTH_SESSION_SECONDS;
  setCookie(req, res, BOOTH_COOKIE, `${ev.slug}.${expires}.${nonce}.${signature}${link ? '.link' : ''}`, '/', cookieSeconds);
}

function redirect(res, location) {
  res.writeHead(303, { Location: location });
  res.end();
}

function wantsHtml(req) {
  return (req.headers.accept || '').includes('text/html');
}

function loginPageHtml(error, booth, googleError = false) {
  const title = google ? 'Party photobooth' : party.name;
  const role = booth ? 'Sign in to the booth' : 'Organiser sign-in';
  const label = booth ? (google ? 'Booth code' : 'Booth token') : 'Admin token';
  const withGoogle = !booth && google;
  const tokenError = googleError ? '' : error;
  const alert = (text) => text ? `<p class="warning" id="signInError" role="alert">${text}</p>` : '';
  return `<!DOCTYPE html>
<html lang="en" data-theme="${party.config.theme === 'dark' ? 'dark' : 'light'}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${role} — ${title}</title>
<link rel="stylesheet" href="/css/theme.css">
<link rel="stylesheet" href="/css/account.css">
<style>:root { --accent: ${party.accent}; }</style>
</head>
<body class="sign-in">
<main>
  ${withGoogle ? `<form method="GET" action="/auth/google">
    <p class="event-name">${title}</p>
    <h1>${role}</h1>
    <p>Sign in with your Google account to set up your own events and download their photos.</p>
    ${alert(googleError ? error : '')}
    <button class="account-primary" type="submit">Sign in with Google</button>
  </form>` : ''}
  ${booth || ADMIN_TOKEN ? `<form method="POST" action="${booth ? '/booth/login' : '/admin/login'}">
    ${withGoogle ? '<h2>Server operator</h2>' : `<p class="event-name">${title}</p>
    <h1>${role}</h1>`}
    <p id="signInPurpose">${booth ? (google ? 'Joining a party? Open the latest event invitation. Setting up a booth device? Enter the code from event setup.' : 'Sign in to upload photos from this booth.') : 'Sign in to set up your event and download photos.'}</p>
    <div class="token-field">
      <label for="token">${label}</label>
      <input id="token" type="password" name="token" ${withGoogle ? '' : 'autofocus '}required autocomplete="current-password"
        aria-describedby="signInPurpose${tokenError ? ' signInError' : ''}"${tokenError ? ' aria-invalid="true"' : ''}>
      ${alert(tokenError)}
    </div>
    <button class="${withGoogle ? 'ghost' : 'account-primary'}" type="submit">Sign in</button>
  </form>` : ''}
  <a class="touch-link privacy-link" href="/privacy.html">Privacy policy</a>
</main>
</body>
</html>`;
}

async function handleLogin(req, res, url, { booth = false, link = false } = {}) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    const error = url.searchParams.get('error');
    if (error === 'google') return sendHtml(res, 200, loginPageHtml('Google sign-in didn’t finish. Try again.', booth, true));
    return sendHtml(res, 200, loginPageHtml(error !== null ? (booth && google ? 'Incorrect booth code.' : 'Incorrect token.') : '', booth));
  }
  if (req.method !== 'POST') return notFound(res);

  if (link && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
    return rejectWrite(res, 403, 'Open the event link directly.');
  }
  const failures = link ? null : booth ? boothFailures : adminFailures;
  const ip = clientIp(req);
  const wait = failures?.wait(ip, AUTH_MAX_FAILURES);
  if (wait) return rejectWrite(res, 429, 'Too many failed attempts.', wait);
  if (activeLogins >= MAX_CONCURRENT_WRITES) return rejectWrite(res, 429, 'Sign-in is busy. Retry shortly.', 1);

  activeLogins++;
  try {
    let body;
    try { body = await readBody(req, 4096); }
    catch { return rejectWrite(res, 413, 'Payload too large.'); }
    const offered = new URLSearchParams(body.toString('utf8')).get('token');
    const boothFor = link ? linkEvent(offered)
      : booth && (passwordMatches(offered, BOOTH_TOKEN) ? party : codeEvent(offered));
    if (booth ? !boothFor : !passwordMatches(offered, ADMIN_TOKEN)) {
      failures?.hit(ip);
      if (link) return rejectWrite(res, 401, 'Invalid event link.');
      return sendHtml(res, 401, loginPageHtml(booth && google ? 'Incorrect booth code.' : 'Incorrect token.', booth));
    }
    if (!boothFor?.owner) failures.reset(ip);
    if (booth) startBoothSession(req, res, boothFor, link);
    else startAdminSession(req, res);
    if (link) { res.writeHead(204); return res.end(); }
    redirect(res, booth ? '/' : '/admin');
  } finally { activeLogins--; }
}

// ============ Google sign-in ============
// The state and nonce ride in a short-lived cookie: the callback must come
// back to the browser that started it, with the nonce Google signed.
const OAUTH_COOKIE = 'booth_oauth';

async function handleGoogleStart(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const state = crypto.randomBytes(32).toString('base64url');
  const nonce = crypto.randomBytes(32).toString('base64url');
  let location;
  try { location = await google.authorizationUrl(state, nonce); }
  catch (err) {
    console.error('Google sign-in unavailable:', err.message);
    return redirect(res, '/admin/login?error=google');
  }
  setCookie(req, res, OAUTH_COOKIE, `${state}.${nonce}`, '/auth/google', 600, 'Lax');
  redirect(res, location);
}

async function handleGoogleCallback(req, res, url) {
  res.setHeader('Cache-Control', 'no-store');
  const [state, nonce] = cookie(req, OAUTH_COOKIE).split('.');
  setCookie(req, res, OAUTH_COOKIE, '', '/auth/google', 0, 'Lax');
  // No lockout here: the random state can't be guessed, and behind a proxy
  // a cancelled sign-in would count against everyone sharing its address.
  if (activeLogins >= MAX_CONCURRENT_WRITES) return rejectWrite(res, 429, 'Sign-in is busy. Retry shortly.', 1);
  activeLogins++;
  try {
    let claims;
    try {
      const code = url.searchParams.get('code');
      if (!code || !passwordMatches(url.searchParams.get('state'), state)) throw new Error('state did not match');
      claims = await google.claims(code, nonce);
    } catch (err) {
      console.warn('Google sign-in failed:', err.message);
      return redirect(res, '/admin/login?error=google');
    }
    startAdminSession(req, res, await organiserFor(claims));
    redirect(res, '/admin');
  } finally { activeLogins--; }
}

// Organisers are keyed by Google's stable subject ID; the email is for display.
async function organiserFor({ sub, email }) {
  const id = crypto.createHash('sha256').update(sub).digest('hex').slice(0, 32);
  const address = typeof email === 'string' ? email.slice(0, 254) : '';
  let organiser = organisers.get(id);
  if (organiser?.registry.email === address) return organiser;
  organiser ??= { id, file: path.join(ORGANISERS_DIR, `${id}.json`), registry: { active: null, events: [] } };
  // A concurrent email update must not restore an older link version.
  if (organiser.saving) return organiser;
  const registry = { ...organiser.registry, email: address };
  organiser.saving = true;
  try { await saveEvents(organiser.file, registry); }
  finally { organiser.saving = false; }
  organiser.registry = registry;
  organisers.set(id, organiser);
  return organiser;
}

let savingEvent = false;

// No cross-origin forms or simple requests may mutate the cookie-authenticated event.
function crossSite(req) {
  const site = req.headers['sec-fetch-site'];
  return !!site && site !== 'same-origin';
}

// Artwork belongs to one event: an organiser's own, or the operator's active one.
function adminEvent(organiser, slug) {
  if (!organiser) return slug === party.slug ? party : null;
  const ev = events.get(slug);
  return ev?.owner === organiser.id ? ev : null;
}

function parseArtworkWrite(pathname, method) {
  if ((method !== 'PUT' && method !== 'DELETE') || !pathname.startsWith('/admin/artwork/')) return null;
  const parts = pathname.slice('/admin/artwork/'.length).split('/');
  if (parts.some(p => !p)) return null;
  if (parts.length === 2 && ART_ROLES.includes(parts[1])) {
    return { slug: parts[0], sizeId: 'all', designId: null, role: parts[1] };
  }
  if (parts.length === 3) {
    const [slug, sizeId, third] = parts;
    if (method === 'DELETE' && VALID_SIZE_IDS.has(sizeId) && DESIGN_ID_RE.test(third)) {
      return { slug, sizeId, designId: third, role: null };
    }
    return null;
  }
  if (parts.length === 4) {
    const [slug, sizeId, designId, role] = parts;
    if (VALID_SIZE_IDS.has(sizeId) && DESIGN_ID_RE.test(designId) && ART_ROLES.includes(role)) {
      return { slug, sizeId, designId, role };
    }
  }
  return null;
}

async function limitedArtwork(req, res, organiser, ev, target) {
  if (artworkOwners.length >= 8 || (ev.owner && artworkOwners.filter(owner => owner === ev.owner).length >= 2)) {
    return rejectWrite(res, 429, 'Booth is busy. Retry shortly.', 1);
  }
  artworkOwners.push(ev.owner);
  try { return await handleArtwork(req, res, organiser, ev, target); }
  finally { artworkOwners.splice(artworkOwners.indexOf(ev.owner), 1); }
}

// PUT replaces one image and DELETE removes an image or a whole design. Files are
// outside the session folders, so the photo clean-up never touches them.
async function handleArtwork(req, res, organiser, ev, { sizeId, designId, role }) {
  let data = null, image;
  if (req.method === 'PUT') {
    if (Number(req.headers['content-length'] || 0) > MAX_ART_UPLOAD_BYTES) return rejectWrite(res, 413, 'Artwork can be up to 20 MB.');
    try { data = await readBody(req, MAX_ART_UPLOAD_BYTES); }
    catch (err) {
      if (err.message !== 'Payload too large') throw err;
      return rejectWrite(res, 413, 'Artwork can be up to 20 MB.');
    }
    const { W, H } = layoutSize(sizeId);
    image = inspectArtwork(data, role, Math.max(W, H));
    if (typeof image === 'string') return sendJson(res, 415, { error: image });
  }
  if (organiser ? organiser.saving : savingEvent) return sendJson(res, 409, { error: 'Another change is saving. Try again in a moment.' });
  if (organiser) organiser.saving = true;
  else savingEvent = true;
  try {
    // Read after the upload arrived: the event may have changed meanwhile.
    if (adminEvent(organiser, ev.slug) !== ev) return sendJson(res, 409, { error: 'The active event changed. Reload this page.' });
    const registry = (organiser || party).registry;
    const settings = registry.events.find(e => e.slug === ev.slug);
    if (!settings?.name) return sendJson(res, 409, { error: 'Save the event before adding artwork.' });
    const dir = path.join(ev.dir, ART_DIR);
    const nextName = data ? artName(role, image.ext) : null;
    const artwork = structuredClone(settings.artwork || {});
    const previousFiles = [];
    if (sizeId === 'all') {
      if (artwork[role]) previousFiles.push(artwork[role]);
      if (nextName) artwork[role] = nextName;
      else delete artwork[role];
    } else {
      const sizes = { ...artwork.sizes };
      const list = sizes[sizeId] || [];
      const idx = list.findIndex(d => d.id === designId);
      const extra = designId !== 'd1' && list.some(d => d.id !== designId);
      if (extra && ((role === 'fg' && nextName && idx === -1)
        || (role === 'bg' && !nextName && list[idx]?.fg))) {
        return sendJson(res, 400, { error: 'Each additional design needs a background.' });
      }
      if (role === null) {
        if (idx !== -1) {
          for (const r of ART_ROLES) if (list[idx][r]) previousFiles.push(list[idx][r]);
          list.splice(idx, 1);
        }
      } else if (idx === -1) {
        if (nextName) {
          if (list.length >= MAX_ART_DESIGNS) {
            return sendJson(res, 400, { error: `Each strip size can have up to ${MAX_ART_DESIGNS} designs.` });
          }
          list.push({ id: designId, [role]: nextName });
        }
      } else {
        if (list[idx][role]) previousFiles.push(list[idx][role]);
        if (nextName) list[idx][role] = nextName;
        else delete list[idx][role];
        if (!list[idx].bg && !list[idx].fg) list.splice(idx, 1);
      }
      if (list.length) sizes[sizeId] = list;
      else delete sizes[sizeId];
      if (Object.keys(sizes).length) artwork.sizes = sizes;
      else delete artwork.sizes;
    }
    const stillUsed = usedArtworkFiles(artwork);
    const removing = [...new Set(previousFiles)].filter(f => !stillUsed.has(f));
    const removedSizes = await Promise.all(removing.map(async f => (await fsp.stat(path.join(dir, f)).catch(() => null))?.size ?? 0));
    const previousBytes = removedSizes.reduce((sum, n) => sum + n, 0);
    const added = (data?.length ?? 0) - previousBytes;
    const reserved = Math.max(added, 0);
    const writing = ev.owner ? data?.length ?? 0 : 0;
    if (data) {
      const full = (added > 0 && organiserLimit(ev, added)) || diskLimit(ev, data.length)
        || (ev.bytes + added > MAX_STORAGE_BYTES ? 'Storage limit reached.' : '');
      if (full) return rejectWrite(res, 507, full);
    }
    const updated = { ...settings };
    if (Object.keys(artwork).length) updated.artwork = artwork;
    else delete updated.artwork;
    const next = { ...registry, events: registry.events.map(e => e === settings ? updated : e) };
    ev.bytes += reserved;
    diskBytesInFlight += writing;
    try {
      if (data) {
        await fsp.mkdir(dir, { recursive: true });
        await fsp.writeFile(path.join(dir, nextName), data, { flag: 'wx' });
      }
      await saveEvents(organiser ? organiser.file : SETTINGS_FILE, next);
    } catch (err) {
      ev.bytes -= reserved;
      if (data) await fsp.rm(path.join(dir, nextName), { force: true });
      throw err;
    } finally { diskBytesInFlight -= writing; }
    if (organiser) organiser.registry = next;
    Object.assign(ev, eventFields(ev.slug, updated), organiser ? {} : { registry: next });
    ev.bytes += added - reserved;
    await Promise.all(removing.map(f => fsp.rm(path.join(dir, f), { force: true })));
    sendJson(res, 200, { name: nextName });
  } finally {
    if (organiser) organiser.saving = false;
    else savingEvent = false;
  }
}

async function handleEventSetup(req, res, organiser) {
  if (crossSite(req)) return rejectWrite(res, 403, 'Open setup on the booth server.');
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return rejectWrite(res, 415, 'Expected JSON.');
  }
  let body, input;
  try { body = await readBody(req, 4096); }
  catch { return rejectWrite(res, 413, 'Settings too large.'); }
  try { input = JSON.parse(body); }
  catch { return sendJson(res, 400, { error: 'Invalid settings.' }); }
  if (!input || typeof input.current !== 'string') return sendJson(res, 400, { error: 'Missing current event.' });
  if (input.account !== undefined && input.account !== (organiser?.id ?? 'operator')) {
    return sendJson(res, 409, { stale: 'account', error: 'The signed-in account changed. Reload this page.' });
  }
  delete input.account;
  if (organiser) return handleOrganiserSetup(res, organiser, input);
  if (input.action === 'replaceLink') return notFound(res);
  if (input.current !== party.slug) return sendJson(res, 409, { stale: 'event', error: 'The active event changed. Reload this page.' });
  const registry = updateEvents(party.registry, input);
  if (!registry) return sendJson(res, 400, { error: 'Check the event details and colours.' });
  const busy = () => sendJson(res, 409, { error: 'The booth is busy. Try again in a moment.' });
  if (savingEvent) return busy();
  savingEvent = true;
  try {
    if (registry.active === party.slug) {
      await saveEvents(SETTINGS_FILE, registry);
      // Edit in place: the session index belongs to the same live event.
      Object.assign(party, eventFields(party.slug, registry.events.find(e => e.slug === party.slug)), { registry });
    } else if (!await maintainStorage({ next: activeParty(registry) })) return busy();
    sendJson(res, 200, { slug: party.slug, name: party.config.name });
  } finally { savingEvent = false; }
}

// An organiser's events all stay live; `active` only picks the one /admin shows.
async function handleOrganiserSetup(res, organiser, input) {
  const { registry } = organiser;
  if (input.current !== (registry.active ?? '')) return sendJson(res, 409, { stale: 'event', error: 'Your events changed. Reload this page.' });
  const next = (input.action === 'create' || registry.active) && updateEvents(registry, input);
  if (!next) return sendJson(res, 400, { error: 'Check the event details and colours.' });
  if (organiser.saving) return sendJson(res, 409, { error: 'Another change is saving. Try again in a moment.' });
  organiser.saving = true;
  try {
    const settings = next.events.find(e => e.slug === next.active);
    const ev = events.get(settings.slug) || liveEvent(settings.slug, settings, organiser.id);
    await fsp.mkdir(ev.dir, { recursive: true });
    const updated = { ...registry, ...next };
    await saveEvents(organiser.file, updated);
    organiser.registry = updated;
    Object.assign(ev, eventFields(ev.slug, settings));
    events.set(ev.slug, ev);
    sendJson(res, 200, eventAccess(ev));
  } finally { organiser.saving = false; }
}

// Every session in an event's directory, newest first.
async function listSessions(filenames, root) {
  const entries = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
  const sessions = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !SESSION_ID_RE.test(entry.name)) continue;
    const dir = path.join(root, entry.name);
    const files = [];
    for (const name of filenames) {
      const stat = await fsp.lstat(path.join(dir, name)).catch(() => null);
      if (stat?.isFile()) files.push({ name, size: stat.size, mtimeMs: stat.mtimeMs });
    }
    // Keep sessions with missing strips in the list so organisers can spot
    // incomplete deliveries.
    const dirStat = await fsp.stat(dir).catch(() => null);
    sessions.push({
      id: entry.name,
      files,
      complete: files.some((f) => f.name === 'strip.jpg'),
      bytes: files.reduce((sum, f) => sum + f.size, 0),
      mtimeMs: files.length
        ? Math.max(...files.map((f) => f.mtimeMs))
        : (dirStat?.mtimeMs ?? 0),
      // The retention sweep goes by the directory's time.
      dirMtimeMs: dirStat?.mtimeMs ?? 0,
    });
  }
  sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return sessions;
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${+(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

// --- Minimal ustar tar writer (zero deps, streamed) ---
function tarHeader(name, size, mtimeSec) {
  const buf = Buffer.alloc(512);
  buf.write(name, 0, 100, 'utf8');
  buf.write('0000644\0', 100, 8, 'ascii'); // mode
  buf.write('0000000\0', 108, 8, 'ascii'); // uid
  buf.write('0000000\0', 116, 8, 'ascii'); // gid
  buf.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  buf.write(`${Math.floor(mtimeSec).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii');
  buf.write('        ', 148, 8, 'ascii'); // checksum is spaces while summing
  buf.write('0', 156, 1, 'ascii'); // typeflag: regular file
  buf.write('ustar\0', 257, 6, 'ascii');
  buf.write('00', 263, 2, 'ascii');

  let sum = 0;
  for (const byte of buf) sum += byte;
  buf.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return buf;
}

// tar pads every entry's payload out to a 512-byte boundary.
function tarPadding(size) {
  const rem = size % 512;
  return rem === 0 ? Buffer.alloc(0) : Buffer.alloc(512 - rem);
}

function buildManifestCsv(sessions) {
  const rows = ['id,uploaded_at,has_strip,has_gif,bytes']
    .concat(sessions.map((s) => [
      s.id,
      s.mtimeMs ? new Date(s.mtimeMs).toISOString() : '',
      s.files.some((f) => f.name === 'strip.jpg'),
      s.files.some((f) => f.name === 'replay.gif'),
      s.bytes,
    ].join(',')));
  return Buffer.from(`${rows.join('\n')}\n`, 'utf8');
}

// Exact size of the tar tarStream() will produce. tar is fully deterministic —
// a 512-byte header per entry plus its payload padded to a 512 boundary, and
// two zero blocks at the end — so the uncompressed archive can carry a real
// Content-Length. That gives the browser a progress bar and makes a truncated
// download detectable instead of silently short.
function tarByteLength(sessions, manifestLen) {
  const padded = (n) => n + ((512 - (n % 512)) % 512);
  let total = 512 + padded(manifestLen);
  for (const session of sessions) {
    for (const file of session.files) total += 512 + padded(file.size);
  }
  return total + 1024;
}

// Yields a complete tar byte stream. File bodies are piped through chunk by
// chunk rather than buffered, so this can be asked for the entire night at once.
async function* tarStream(sessions, manifestBuf, nowSec, root) {
  yield tarHeader('manifest.csv', manifestBuf.length, nowSec);
  yield manifestBuf;
  yield tarPadding(manifestBuf.length);

  for (const session of sessions) {
    for (const file of session.files) {
      yield tarHeader(`${session.id}/${file.name}`, file.size, file.mtimeMs / 1000);
      const stream = fs.createReadStream(path.join(root, session.id, file.name));
      for await (const chunk of stream) yield chunk;
      yield tarPadding(file.size);
    }
  }

  yield Buffer.alloc(1024); // two zero blocks terminate the archive
}

const layoutSize = (sizeId) => {
  const style = sizeId && sizeId !== 'all' ? baseConfig.styles?.find(s => s.id === sizeId) : baseConfig.styles?.[0];
  return { ...baseConfig.layout, ...style?.layout };
};

function organiserBase() {
  const { layout, styles, art, defaultStyle, theme, accent, page, strip } = baseConfig;
  return { layout, styles, art, defaultStyle, theme, accent,
    page: { background: page?.background }, strip: { showDate: strip?.showDate, frame: strip?.frame } };
}

// slug is '' for an organiser with no events yet, which opens the form to create one.
function eventSetupHtml({ config, slug, settings, name, accent }, registry, organiser) {
  const alternatives = registry.events.filter(e => e.slug !== slug).map(e =>
    `<option value="${escapeHtml(e.slug)}">${escapeHtml(e.name || baseConfig.name)} · ${escapeHtml(e.date || baseConfig.date || '')}</option>`
  );
  const artOptions = Array.from(ART_CHOICES, ([id, label]) =>
    `<option value="${id}" ${id === settings.art ? 'selected' : ''}>${escapeHtml(label)}</option>`
  );
  const { W, H } = layoutSize();
  const divisor = (a, b) => b ? divisor(b, a % b) : a;
  const ratio = `${W / divisor(W, H)}:${H / divisor(W, H)}`;
  // `<` is escaped so no saved name can close the script element.
  const shownBase = organiser ? organiserBase() : baseConfig;
  const previewData = JSON.stringify({ base: shownBase, baseSlug: organiser ? undefined : BASE_SLUG, artwork: settings?.artwork || {}, maxDesigns: MAX_ART_DESIGNS, size: { W, H } }).replace(/</g, '\\u003c');
  const styles = shownBase.styles?.length ? shownBase.styles : [{ id: 'default', label: '' }];
  const savedAll = Boolean(settings?.artwork?.bg || settings?.artwork?.fg);
  const savedDesignsFor = (id) => settings?.artwork?.sizes?.[id] || [];
  const artRow = (sizeId, designId, role, title, note, accept) => {
    const inputId = designId ? `art-${escapeHtml(sizeId)}-${escapeHtml(designId)}-${role}` : `art-${escapeHtml(sizeId)}-${role}`;
    const designAttr = designId ? ` data-design="${escapeHtml(designId)}"` : '';
    return `<div class="art-row" data-size="${escapeHtml(sizeId)}"${designAttr} data-role="${role}">
          <label for="${inputId}">${title} <span class="dim">${note}</span></label>
          <input type="file" id="${inputId}" accept="${accept}">
          <button class="ghost" type="button" hidden>Remove ${title.toLowerCase()}</button>
          <p class="art-note" role="status"></p>
        </div>`;
  };
  const artPair = (sizeId, designId = '') => `${artRow(sizeId, designId, 'bg', 'Background', 'behind the photos', 'image/jpeg,image/png,image/webp')}
        ${artRow(sizeId, designId, 'fg', 'Overlay', 'on top, optional', 'image/png,image/webp')}`;
  const designCard = (sizeId, designId, index, total) => `<div class="art-design" data-design="${escapeHtml(designId)}">
                <div class="art-design-head"${total < 2 ? ' hidden' : ''}>
                  <span class="art-design-title">Design ${index + 1}</span>
                  <button class="ghost art-remove-design" type="button">Remove design</button>
                </div>
                ${artPair(sizeId, designId)}
              </div>`;
  const sizeDesignsHtml = (sizeId) => {
    const savedList = savedDesignsFor(sizeId);
    const list = savedList.length ? savedList : [{ id: 'd1' }];
    return `<div class="art-designs">${list.map((d, i) => designCard(sizeId, d.id, i, list.length)).join('')}</div>
              <template>${designCard(sizeId, 'd1', 0, 1)}</template>
              <p class="art-group-note dim" role="status"></p>
              <button class="ghost art-add-design" type="button"${savedList.length ? '' : ' hidden'}${list.length >= MAX_ART_DESIGNS ? ' disabled' : ''}>Add design</button>`;
  };
  const groupsHtml = `${styles.map(({ id, label }) => {
    const title = label || 'Strip artwork';
    return `<div class="art-group" data-size="${escapeHtml(id)}">
              <div class="art-group-head">
                <div>
                  <h3>${escapeHtml(title)}</h3>
                  <p class="art-using dim"></p>
                </div>
                <button class="ghost art-template" type="button" data-template="${escapeHtml(id)}" aria-label="Download template for ${escapeHtml(title)}">Download template</button>
              </div>
              ${sizeDesignsHtml(id)}
            </div>`;
  }).join('')}
            <details class="art-group art-fallback" data-size="all"${savedAll ? ' open' : ''}>
              <summary>
                <span class="art-group-title">All sizes fallback</span>
                <span class="art-using dim"></span>
              </summary>
              <div class="art-fallback-body">
                <div class="art-group-head">
                  <p class="dim">Used by any size with no artwork of its own.</p>
                  <button class="ghost art-template" type="button" data-template="" aria-label="Download template for all sizes">Download template</button>
                </div>
                ${artPair('all')}
              </div>
            </details>`;
  return `<section class="event-setup" aria-labelledby="setupTitle" style="--strip-aspect: ${W} / ${H}">
    <div class="setup-heading">
      <h1 id="setupTitle">Event setup</h1>
      ${alternatives.length ? `<form id="switchEvent" method="post" action="/admin/event">
        <select name="target" aria-label="Saved events" required>
          <option value="">Saved events</option>${alternatives.join('')}
        </select>
        <button class="ghost" type="submit">Switch event</button>
      </form>` : ''}
      <button class="ghost" id="newEvent" type="button">New event</button>
    </div>
    <div class="setup-layout">
    <aside class="setup-preview" aria-labelledby="previewTitle">
      <h2 id="previewTitle">Strip preview</h2>
      <div class="preview-strip"><img id="previewImage" alt="" hidden></div>
      <div id="previewLayouts" role="group" aria-label="Preview layout"></div>
      <p id="previewStatus" class="dim" role="status">Drawing preview…</p>
    </aside>
    <div class="setup-form">
    <form id="eventSetup" method="post" action="/admin/event" data-current="${escapeHtml(slug)}"
      data-account="${organiser?.id ?? 'operator'}"${organiser ? ' data-organiser' : ''}>
      <a class="touch-link template-link" id="ownArtLink" href="#ownArt">Designing your own strip? Get the ${W}&nbsp;×&nbsp;${H} template</a>
      <div class="setup-fields">
        <label>Event name<input name="name" type="text" value="${name}" required maxlength="60" pattern=".*\\S.*"></label>
        <label>Date<input name="date" type="date" required max="9999-12-31" value="${escapeHtml(config.date || '')}"></label>
        <div class="field">
          <label for="boothTheme">Booth theme</label>
          <select name="theme" id="boothTheme" aria-describedby="themeHelp">
            <option value="light">Light</option><option value="dark" ${config.theme === 'dark' ? 'selected' : ''}>Dark</option>
          </select>
          <p class="dim" id="themeHelp">Booth screens and guest photo pages. The strip doesn’t change.</p>
        </div>
        <div class="name-switch">
          <label><input name="showName" type="checkbox" role="switch" autocomplete="off" aria-describedby="showNameNote" ${config.strip?.showName === false ? '' : 'checked'}> Print event name on the strip</label>
          <p class="dim" id="showNameNote">Off keeps the date. The booth, gallery and guest pages still show the name.</p>
        </div>
      </div>
      <fieldset id="colourStyleField"><legend>Colour style</legend><div id="colourStyles"></div></fieldset>
      <div class="setup-fields">
        <fieldset aria-describedby="accentHelp"><legend>Accent</legend><div id="accentChoices">
          <input name="accent" type="color" aria-label="Custom accent" title="Custom accent" value="${accent}">
        </div><p class="dim" id="accentHelp">Also colours buttons on the booth and guest pages.</p></fieldset>
        <label>Strip art<select name="art">${artOptions.join('')}</select></label>
        <label>Paper colour<input name="paperColor" type="color" value="${escapeHtml(settings.paperColor || config.art?.paperColor || '#ffffff')}"></label>
      </div>
      <fieldset class="own-art" id="ownArt"><legend>Your own artwork</legend>
        <p class="dim own-art-lead">Export at ${W} × ${H} px (${ratio}) with the template hidden. Up to ${MAX_ART_DESIGNS} designs per size. An overlay replaces the printed event name.</p>
        <div class="own-art-body">
          <div class="art-groups" id="artGroups">
            ${groupsHtml}
            <p class="dim" id="templateNote" role="status"></p>
          </div>
          <aside class="art-demo" aria-labelledby="artDemoTitle">
            <div class="art-demo-head">
              <h2 id="artDemoTitle">How layers stack</h2>
              <p class="dim" id="artDemoSize"></p>
            </div>
            <ol class="art-demo-grid">
              <li><div class="art-demo-frame"><img id="demoBg" alt="Example background layer" hidden></div><span>1. Background</span></li>
              <li><div class="art-demo-frame"><img id="demoPhotos" alt="Example photos layer" hidden></div><span>2. Photos</span></li>
              <li><div class="art-demo-frame art-demo-checker"><img id="demoFg" alt="Example transparent overlay" hidden></div><span>3. Overlay</span></li>
              <li><div class="art-demo-frame"><img id="demoStrip" alt="Finished example strip" hidden></div><span>4. Finished strip</span></li>
            </ol>
          </aside>
        </div>
      </fieldset>
      <input type="hidden" name="frame" value="${escapeHtml(settings.frame || config.strip?.frame || 'minimal')}">
      <div class="setup-actions">
        <button class="account-primary" type="submit">Save changes</button>
        <p class="dim" id="setupHint"></p>
      </div>
    </form>
    <p id="setupStatus" role="status"></p>
    <div class="setup-actions" id="setupReauth" hidden>
      <a class="touch-link" href="/admin/login" target="_blank" rel="noopener">Sign in again in a new tab</a>
      <button class="ghost" id="setupCheckSignIn" type="button">Check sign-in</button>
      <button id="setupRetry" type="button" hidden>Retry</button>
    </div>
    </div>
    </div>
    <script type="application/json" id="setupData">${previewData}</script>
  </section>`;
}

const cell = (label, html) => `<td role="cell"><span class="mobile-label" aria-hidden="true">${label}</span>${html}</td>`;

// What an organiser has used against their limits, and when photos go.
async function usageHtml(organiser) {
  const { list, photos, bytes } = usage(organiser);
  const full = photos >= ORGANISER_MAX_PHOTOS
    || ORGANISER_MAX_STORAGE_BYTES - bytes < Math.min(TYPICAL_SESSION_BYTES, ORGANISER_MAX_STORAGE_BYTES);
  const near = photos >= ORGANISER_MAX_PHOTOS * 0.9 || bytes >= ORGANISER_MAX_STORAGE_BYTES * 0.9;
  const rows = await Promise.all(list.map(async (ev) => {
    const oldest = Math.min(...(await listSessions([], ev.dir)).map((s) => s.dirMtimeMs));
    return `<tr role="row"><th scope="row" role="rowheader"><span class="mobile-label" aria-hidden="true">Event</span>${ev.name}</th>
      ${cell('Photos', ev.count)}${cell('Storage', formatBytes(ev.bytes))}
      ${cell('Next deletion', RETENTION_MS && Number.isFinite(oldest) ? deletionDate(oldest) : '—')}</tr>`;
  }));
  const html = `<section class="session-summary usage" aria-labelledby="usageTitle">
    <h2 id="usageTitle">Your photos and storage</h2>
    <div class="usage-meters">
      <label for="photoUsage">Photos: <strong>${photos} of ${ORGANISER_MAX_PHOTOS}</strong> used</label>
      <meter id="photoUsage" min="0" max="${ORGANISER_MAX_PHOTOS}" value="${photos}" high="${ORGANISER_MAX_PHOTOS * 0.9}" optimum="0"></meter>
      <label for="storageUsage">Storage: <strong>${formatBytes(bytes)} of ${formatBytes(ORGANISER_MAX_STORAGE_BYTES)}</strong> used</label>
      <meter id="storageUsage" min="0" max="${ORGANISER_MAX_STORAGE_BYTES}" value="${bytes}" high="${ORGANISER_MAX_STORAGE_BYTES * 0.9}" optimum="0"></meter>
    </div>
    ${full ? '<p class="warning">You’ve reached your limit. If a photo can’t upload, the booth keeps it in this browser so guests can still save it.</p>'
      : near ? '<p class="warning">You’re approaching your photo or storage limit.</p>' : ''}
    <p>${RETENTION_MS ? `Photos are deleted automatically ${RETENTION_DAYS} day${RETENTION_DAYS === 1 ? '' : 's'} after the last upload. Download anything you want to keep before then.` : 'This server doesn’t delete photos automatically.'}</p>
    <p class="dim">Each guest session counts as one photo, including its strip and GIF. The limits cover all your events together.</p>
    ${rows.length ? `<table role="table" aria-labelledby="usageTitle">
      <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Event</th><th scope="col" role="columnheader">Photos</th><th scope="col" role="columnheader">Storage</th><th scope="col" role="columnheader">Next deletion</th></tr></thead>
      <tbody role="rowgroup">${rows.join('')}</tbody>
    </table>` : ''}
  </section>`;
  return { html, urgent: full || near };
}

function eventAccess(ev) {
  return { slug: ev.slug, name: ev.config.name, link: `${BASE_URL}/e#${eventToken(ev)}`, code: boothCode(ev.slug) };
}

const boothLoginLink = () => `<a class="touch-link" id="boothLogin" href="/booth/login" target="_blank" rel="noopener">${escapeHtml(BASE_URL)}/booth/login</a>`;

function operatorBoothHtml() {
  return `<section class="session-summary" aria-labelledby="boothTitle">
    <h2 id="boothTitle">Sign in to the booth</h2>
    <p>On the booth device, open ${boothLoginLink()} and enter the booth token${google ? ' in the Booth code field' : ''}.</p>
  </section>`;
}

function boothHtml(ev) {
  const { link, code } = ev ? eventAccess(ev) : { link: '', code: '' };
  const name = ev?.name || '';
  return `<div id="eventAccess"${ev ? '' : ' hidden'}>
  <section class="session-summary event-share" aria-labelledby="shareTitle">
    <div>
      <h2 id="shareTitle">Event link</h2>
      <p>Anyone with this link can take photos and see this event’s gallery.</p>
      <input type="text" id="eventLink" aria-label="Event link" readonly value="${escapeHtml(link)}">
      <div class="archive-actions">
        <button id="copyLink" type="button">Copy link</button>
        <button id="replaceLink" type="button" class="ghost">Replace link</button>
        <span role="status" id="linkStatus"></span>
      </div>
      <p class="dim">Replacing the link signs out devices that joined through it. Photo links already opened or shared keep working until the photos are deleted.</p>
    </div>
    <div id="eventQr" role="img" aria-label="Scan to join ${name}"></div>
  </section>
  <section class="session-summary" aria-labelledby="boothTitle">
    <h2 id="boothTitle">Sign in to the booth</h2>
    <p>On the booth device, open ${boothLoginLink()} and enter the booth code for <span id="boothName">${name}</span>.</p>
    <p class="booth-code"><code id="boothCode">${code}</code></p>
    <p class="dim">Keep this code private. It also gives access to the gallery.</p>
  </section></div>`;
}

// The operator's view of how much the Google organisers store in total.
function organisersHtml() {
  const totals = [...organisers.values()].map(usage);
  return `<section class="session-summary" aria-labelledby="organisersTitle">
    <h2 id="organisersTitle">Google organisers</h2>
    <ul class="session-stats">
      <li>${totals.length} account${totals.length === 1 ? '' : 's'}</li>
      <li>${totals.reduce((n, u) => n + u.photos, 0)} photos</li>
      <li>${formatBytes(totals.reduce((n, u) => n + u.bytes, 0))} on disk</li>
    </ul>
  </section>`;
}

async function handleAdminIndex(req, res, organiser) {
  const current = organiser ? events.get(organiser.registry.active) : party;
  const sessions = current ? await listSessions(ADMIN_FILENAMES, current.dir) : [];
  const totalBytes = sessions.reduce((sum, s) => sum + s.bytes, 0);
  const incomplete = sessions.filter((s) => !s.complete).length;
  // An organiser with no events yet gets the base theme and an empty create form.
  const shown = current || { ...eventFields('', {}), config: organiserBase(), slug: '', name: '' };
  const rows = sessions.map((s) => {
    const links = s.files.map((f) => {
      const prefix = f.name === PRINT_FILENAME ? '/admin' : '';
      return `<li><a class="touch-link" href="${prefix}/s/${s.id}/${f.name}">${f.name}</a> <span class="dim">${formatBytes(f.size)}</span></li>`;
    }).join('');
    const time = s.mtimeMs ? new Date(s.mtimeMs).toISOString() : '';
    return `<tr role="row">
      <th scope="row" role="rowheader"><span class="mobile-label" aria-hidden="true">Session</span>
        ${s.files.length ? `<a class="touch-link" href="/s/${s.id}">${s.id}</a>` : `<span class="dim">${s.id}</span>`}
      </th>
      <td role="cell"><span class="mobile-label" aria-hidden="true">Uploaded (UTC)</span>
        ${time ? `<time class="dim" datetime="${time}">${time.replace('T', ' ').slice(0, 19)}</time>` : '—'}
      </td>
      <td role="cell"><span class="mobile-label" aria-hidden="true">Files</span>
        ${links ? `<ul class="session-files">${links}</ul>` : ''}
        ${s.complete ? '' : '<p class="warning">Strip upload incomplete</p>'}
      </td>
      ${RETENTION_MS ? cell('Deleted on', deletionDate(s.dirMtimeMs)) : ''}
    </tr>`;
  }).join('\n');

  // Storage leads only when it needs action; otherwise the event comes first.
  const meters = organiser ? await usageHtml(organiser) : null;
  sendHtml(res, 200, `<!DOCTYPE html>
<html lang="en" data-theme="light">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Admin — ${current ? current.name : 'Your events'}</title>
<link rel="stylesheet" href="/css/theme.css">
<link rel="stylesheet" href="/css/account.css">
<script src="/js/public-mode.js" defer></script>
<script src="/js/admin.js" defer></script>
${organiser ? '<script src="/vendor/qrcode.min.js" defer></script><script src="/js/event-link.js" defer></script>' : ''}
</head>
<body>
<main class="admin">
  <header>
    <div>
      <p class="event-name" id="eventName">${current ? current.name : 'Your events'}</p>
      <p id="savedStatus" role="status"></p>
      ${organiser ? `<p class="dim">Signed in as ${escapeHtml(organiser.registry.email || 'a Google account')}</p>` : ''}
    </div>
    <form id="signOut" method="POST" action="/admin/logout">
      <button class="ghost" id="signOutButton" type="submit" aria-describedby="signOutNote">Sign out of event setup</button>
      <p class="dim" id="signOutNote" role="status">The booth stays signed in.</p>
    </form>
  </header>
  ${meters?.urgent ? meters.html : ''}
  ${organiser ? boothHtml(current) : BOOTH_TOKEN ? operatorBoothHtml() : ''}
  ${eventSetupHtml(shown, organiser ? organiser.registry : party.registry, organiser)}
  ${meters && !meters.urgent ? meters.html : ''}
  ${!organiser && google ? organisersHtml() : ''}
  <div id="eventRecords">
  <section class="session-summary" id="localPrints" hidden aria-labelledby="localPrintTitle">
    <h2 id="localPrintTitle">Print recovery</h2>
    <p id="localPrintStatus" role="status">Checking for pending prints saved in this browser…</p>
    <ul class="session-files" id="localPrintList"></ul>
  </section>
  ${current ? `<section class="session-summary" aria-labelledby="sessionsTitle">
    <h2 id="sessionsTitle">Sessions</h2>
    <ul class="session-stats">
      <li>${sessions.length} session${sessions.length === 1 ? '' : 's'}</li>
      <li>${incomplete} incomplete</li>
      <li>${formatBytes(totalBytes)} on disk</li>
      <li>${RETENTION_DAYS === 0 ? 'Retention off' : `Deleted ${RETENTION_DAYS} day${RETENTION_DAYS === 1 ? '' : 's'} after the last upload`}</li>
    </ul>
    ${sessions.length ? `<div class="archive-actions">
      <a class="button account-primary" href="/admin/archive.tar">Download all (.tar)</a>
      <a class="touch-link" href="/admin/archive.tar.gz">Compressed archive (.tar.gz)</a>
      <a class="touch-link" href="/admin/manifest.json">Session manifest (.json)</a>
    </div>` : ''}
  </section>` : ''}
  ${sessions.length ? `<table role="table" aria-labelledby="sessionsTitle">
    <thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">Session</th><th scope="col" role="columnheader">Uploaded (UTC)</th><th scope="col" role="columnheader">Files</th>${RETENTION_MS ? '<th scope="col" role="columnheader">Deleted on</th>' : ''}</tr></thead>
    <tbody role="rowgroup">${rows}</tbody>
  </table>` : current ? '<p class="empty">No sessions yet.</p>' : ''}
  </div>
</main>
<script src="/js/delivery.js" defer></script>
<script src="/js/admin-prints.js" defer></script>
</body>
</html>`);
}

async function handleAdminManifest(req, res, ev) {
  const sessions = await listSessions(ADMIN_FILENAMES, ev.dir);
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, {
    generated_at: new Date().toISOString(),
    retention_days: RETENTION_DAYS,
    session_count: sessions.length,
    complete_count: sessions.filter((s) => s.complete).length,
    incomplete_count: sessions.filter((s) => !s.complete).length,
    total_bytes: sessions.reduce((sum, s) => sum + s.bytes, 0),
    sessions: sessions.map((s) => ({
      id: s.id,
      uploaded_at: s.mtimeMs ? new Date(s.mtimeMs).toISOString() : null,
      complete: s.complete,
      bytes: s.bytes,
      files: s.files.map((f) => ({ name: f.name, size: f.size })),
    })),
  });
}

// `gzip` is opt-in via .tar.gz. The payload is JPEG and GIF — already
// compressed — so gzipping it buys ~nothing and costs the exact Content-Length
// that makes the download resumable and verifiable. Plain .tar is the default.
async function handleAdminArchive(req, res, ev, { gzip }) {
  const { dir, prefix } = ev;
  const sessions = await listSessions(ADMIN_FILENAMES, dir);
  const manifestBuf = buildManifestCsv(sessions);
  const stamp = new Date().toISOString().slice(0, 10);
  const ext = gzip ? 'tar.gz' : 'tar';

  const headers = {
    'Content-Type': gzip ? 'application/gzip' : 'application/x-tar',
    'Content-Disposition': `attachment; filename="${prefix}-photos-${stamp}.${ext}"`,
    'Cache-Control': 'no-store',
  };
  if (!gzip) headers['Content-Length'] = tarByteLength(sessions, manifestBuf.length);
  res.writeHead(200, headers);

  const source = Readable.from(tarStream(sessions, manifestBuf, Date.now() / 1000, dir));
  // A mid-stream read error can't be turned into an error status — headers are
  // already out — so drop the connection. With Content-Length set the client
  // then sees a short read and errors, rather than accepting a partial archive.
  const fail = (err) => {
    console.error('archive stream failed:', err);
    source.destroy();
    res.destroy();
  };
  source.on('error', fail);

  if (!gzip) return source.pipe(res);
  const gz = zlib.createGzip();
  gz.on('error', fail);
  source.pipe(gz).pipe(res);
}

// ============ Router ============
const server = http.createServer({
  requestTimeout: WRITE_TIMEOUT_MS,
  headersTimeout: Math.min(10000, WRITE_TIMEOUT_MS),
  connectionsCheckingInterval: 1000,
}, async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const p = url.pathname;

    if (google && p === '/e') {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      if (req.method === 'GET') return await serveStatic(req, res, '/join.html');
      return await handleLogin(req, res, url, { booth: true, link: true });
    }
    if (google && req.method === 'GET' && (p === '/' || p === '/party.html')) {
      res.setHeader('Cache-Control', 'no-store');
      if (!boothEvent(cookie(req, BOOTH_COOKIE))) return await serveStatic(req, res, '/home.html');
    }

    if (p === '/healthz') {
      return sendJson(res, 200, { ok: true });
    }

    if (p === '/booth/login') {
      if (!BOOTH_TOKEN && !google) return notFound(res);
      return await handleLogin(req, res, url, { booth: true });
    }

    if (google && req.method === 'GET') {
      if (p === '/auth/google') return await handleGoogleStart(req, res);
      if (p === '/auth/google/callback') return await handleGoogleCallback(req, res, url);
    }

    if (p === '/api/session' && req.method === 'GET') {
      if (!BOOTH_TOKEN && !google) return rejectWrite(res, 503, 'Booth uploads are disabled.');
      const ev = boothEvent(cookie(req, BOOTH_COOKIE));
      if (!ev || (req.headers['x-event-slug'] ?? ev.slug) !== ev.slug) return rejectWrite(res, 401, 'Booth sign-in required.');
      res.setHeader('Cache-Control', 'no-store');
      return sendJson(res, 200, { ok: true });
    }

    if (p === '/api/session' && req.method === 'POST') {
      return await withSessionWrite(req, res,
        () => (passwordMatches(bearer(req), BOOTH_TOKEN) ? party : boothEvent(cookie(req, BOOTH_COOKIE))),
        (ev) => handleCreateSession(req, res, ev));
    }

    if (p === '/api/wall' && req.method === 'GET') {
      return await withShownEvent(req, res, ev => handleWallList(req, res, ev));
    }

    if (p === '/api/gallery' && req.method === 'GET') {
      return await withShownEvent(req, res, ev => handleGalleryList(req, res, ev));
    }

    const galleryMatch = p.match(/^\/api\/gallery\/([^/]+)\/thumbnail$/);
    if (galleryMatch && req.method === 'GET') {
      return await withShownEvent(req, res, ev => handleGalleryThumbnail(req, res, ev, galleryMatch[1]));
    }

    let m = p.match(/^\/wall\/([^/]+)\.jpg$/);
    if (m && req.method === 'GET') {
      return await withShownEvent(req, res, ev => handleWallThumb(req, res, ev, m[1]));
    }

    m = p.match(/^\/api\/session\/([^/]+)\/status$/);
    if (m && req.method === 'GET') return await handleSessionStatus(req, res, m[1]);
    if (m && req.method === 'PATCH') {
      const id = m[1];
      return await withSessionWrite(req, res, () => writableEvent(req, id),
        (ev) => handleSessionStatus(req, res, id, ev));
    }

    m = p.match(/^\/api\/session\/([^/]+)\/([^/]+)$/);
    if (m && req.method === 'PUT') {
      const [, id, filename] = m;
      return await withSessionWrite(req, res, () => writableEvent(req, id),
        (ev) => handleUpload(req, res, ev, id, filename));
    }

    m = p.match(/^\/s\/([^/]+)\/([^/]+)$/);
    if (m && req.method === 'GET') {
      return await handleGuestFile(req, res, m[1], m[2]);
    }

    m = p.match(/^\/s(?:\/([^/]*))?\/?$/);
    if (m && req.method === 'GET') {
      return await handleGuestPage(req, res, m[1] ?? '');
    }

    if (p === '/admin' || p.startsWith('/admin/')) {
      if (!ADMIN_TOKEN && !google) return notFound(res); // routes don't exist unless configured

      res.setHeader('Cache-Control', 'no-store');
      if (p === '/admin/login') return await handleLogin(req, res, url);
      if (p === '/admin/logout' && req.method === 'POST') {
        adminSessions.delete(cookie(req, ADMIN_COOKIE));
        organiserSessions.delete(cookie(req, ADMIN_COOKIE));
        setCookie(req, res, ADMIN_COOKIE, '', '/admin', 0);
        return redirect(res, '/admin/login');
      }
      const save = p === '/admin/event' && req.method === 'POST';
      const artGet = req.method === 'GET' && p.match(/^\/admin\/artwork\/([^/]+)\/([^/]+)$/);
      const artWrite = parseArtworkWrite(p, req.method);
      if (!save && !artWrite && req.method !== 'GET') return notFound(res);

      const { status, organiser } = adminAuth(req);
      if (status !== 'ok') {
        const ip = clientIp(req);
        const wait = adminFailures.wait(ip, AUTH_MAX_FAILURES);
        if (wait) return rejectWrite(res, 429, 'Too many failed attempts.', wait);
        if (status === 'bad') adminFailures.hit(ip);
        if (req.method === 'GET' && wantsHtml(req)) {
          res.writeHead(303, { Location: status === 'bad' ? '/admin/login?error=1' : '/admin/login' });
          return res.end();
        }
        return sendJson(res, 401, { error: 'unauthorized' });
      }

      if (save) return await handleEventSetup(req, res, organiser);
      if (p === '/admin/event' && req.method === 'GET') {
        return sendJson(res, 200, {
          account: organiser?.id ?? 'operator',
          current: organiser ? organiser.registry.active ?? '' : party.slug,
        });
      }
      if (artWrite || artGet) {
        const slug = artWrite ? artWrite.slug : artGet[1];
        const ev = adminEvent(organiser, slug);
        if (!ev) return notFound(res);
        if (artWrite) {
          if (crossSite(req)) return rejectWrite(res, 403, 'Open setup on the booth server.');
          return await limitedWrite(req, res, ev, () => limitedArtwork(req, res, organiser, ev, artWrite));
        }
        if (!ART_FILE_RE.test(artGet[2])) return notFound(res);
        return await sendFile(res, path.join(ev.dir, ART_DIR, artGet[2]),
          { cache: google ? 'no-store' : 'private, max-age=31536000, immutable' });
      }
      if (p === '/admin' || p === '/admin/') return await handleAdminIndex(req, res, organiser);
      // The setup preview draws the event's own artwork before any booth sign-in.
      m = p.match(/^\/admin\/folder-art\/([^/]+)$/);
      if (m) {
        if (!BASE_ART_FILES.has(m[1])) return notFound(res);
        return await sendFile(res, path.join(EVENT_DIR, m[1]), { cache: 'private, max-age=300' });
      }
      // Organisers reach only the event their page shows; the operator, the active one.
      const current = organiser ? events.get(organiser.registry.active) : party;
      if (!current) return notFound(res);
      if (p === '/admin/manifest.json') return await handleAdminManifest(req, res, current);
      if (p === '/admin/archive.tar') return await handleAdminArchive(req, res, current, { gzip: false });
      if (p === '/admin/archive.tar.gz') return await handleAdminArchive(req, res, current, { gzip: true });
      m = p.match(/^\/admin\/s\/([^/]+)\/print\.jpg$/);
      if (m && SESSION_ID_RE.test(m[1])) {
        const { prefix } = current;
        const dir = path.join(current.dir, m[1]);
        const entry = await fsp.lstat(dir).catch(() => null);
        if (!entry?.isDirectory() || !await artifactExists(dir, PRINT_FILENAME)) return notFound(res);
        return await sendFile(res, path.join(dir, PRINT_FILENAME), { download: `${prefix}-print.jpg` });
      }
      return notFound(res);
    }

    m = p.match(/^\/event\/([^/]+)$/);
    if (m && req.method === 'GET') {
      return await withShownEvent(req, res, ev => serveEventFile(req, res, ev, m[1]));
    }

    if (req.method === 'GET') {
      return await serveStatic(req, res, p);
    }

    return notFound(res);
  } catch (err) {
    if (!res.destroyed) {
      console.error('request error:', err);
      if (res.headersSent) res.destroy();
      else sendJson(res, 500, { error: 'internal error' });
    }
  }
});

// ============ Startup ============
await fsp.mkdir(party.dir, { recursive: true });
events.set(party.slug, party);
if (google) {
  const secretFile = path.join(DATA_DIR, '.booth-secret');
  SECRET = await fsp.readFile(secretFile).catch(async (err) => {
    if (err.code !== 'ENOENT') throw err;
    const secret = crypto.randomBytes(32);
    await fsp.writeFile(secretFile, secret, { flag: 'wx', mode: 0o600 });
    return secret;
  });
  for (const name of await fsp.readdir(ORGANISERS_DIR).catch(() => [])) {
    const id = name.match(/^([a-f0-9]{32})\.json$/)?.[1];
    if (!id) continue;
    const file = path.join(ORGANISERS_DIR, name);
    const registry = await readEvents(file);
    organisers.set(id, { id, file, registry });
    for (const settings of registry.events) {
      const ev = liveEvent(settings.slug, settings, id);
      await fsp.mkdir(ev.dir, { recursive: true });
      events.set(ev.slug, ev);
    }
  }
}
await maintainStorage({ startup: true });
setInterval(() => maintainStorage().catch((err) => console.error('storage maintenance failed:', err)),
  15 * 60 * 1000).unref();

server.listen(PORT, () => {
  console.log(`photobooth server — event: ${party.config.name} (${party.slug})`);
  console.log(`  listening on :${server.address().port}`);
  console.log(`  sessions dir: ${party.dir}`);
  console.log(`  retention: ${RETENTION_DAYS === 0 ? 'off (nothing is swept)' : `${RETENTION_DAYS} days`}`);
  console.log(`  admin routes: ${ADMIN_TOKEN || google ? 'enabled at /admin' : 'disabled (set ADMIN_TOKEN)'}`);
  console.log(`  Google sign-in: ${google ? `enabled, ${organisers.size} organiser(s)` : 'disabled (set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and BASE_URL)'}`);
});
