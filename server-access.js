import crypto from 'node:crypto';
import { isIP } from 'node:net';

export function positiveInt(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid ${name}: expected a positive integer`);
  return value;
}

function ipAddress(value = '') {
  const address = value.replace(/^::ffff:(?=\d+\.)/i, '');
  const version = isIP(address);
  if (version === 4) return address;
  if (version === 6 && !address.includes('%')) return new URL(`http://[${address}]`).hostname.slice(1, -1);
  return '';
}

const trustedProxies = new Set((process.env.TRUSTED_PROXY_IPS || '').split(',').filter(Boolean).map((address) => {
  const ip = ipAddress(address.trim());
  if (!ip) throw new Error('TRUSTED_PROXY_IPS must contain exact IP addresses');
  return ip;
}));

export function clientIp(req) {
  const peer = ipAddress(req.socket.remoteAddress) || 'unknown';
  return (trustedProxies.has(peer) && ipAddress(req.headers['x-forwarded-for'])) || peer;
}

export function passwordMatches(candidate, expected) {
  if (!candidate || !expected) return false;
  const digest = (value) => crypto.createHash('sha256').update(value).digest();
  return crypto.timingSafeEqual(digest(candidate), digest(expected));
}

export function bearer(req) {
  const auth = req.headers.authorization || '';
  return auth.startsWith('Bearer ') ? auth.slice(7) : '';
}

export function cookie(req, name) {
  for (const item of (req.headers.cookie || '').split(';')) {
    const [key, value] = item.trim().split('=', 2);
    if (key === name) return value || '';
  }
  return '';
}

// Lax is only for cookies that must survive the redirect back from Google.
export function setCookie(req, res, name, value, path, maxAge, sameSite = 'Strict') {
  const secure = process.env.SECURE_COOKIES === '1' || process.env.BASE_URL?.startsWith('https:')
    || (trustedProxies.has(ipAddress(req.socket.remoteAddress)) && req.headers['x-forwarded-proto'] === 'https');
  res.appendHeader('Set-Cookie', `${name}=${value}; HttpOnly; SameSite=${sameSite}; Path=${path}; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
}

// Keep existing counters when the map fills. Untracked addresses share a
// counter until entries expire, so churn cannot reset anyone's lockout.
export function rateCounter(windowMs, maxEntries = 4096) {
  const entries = new Map();
  let overflow;
  let pruneAt = 0;
  function entry(key, create) {
    const now = Date.now();
    const record = entries.get(key);
    if (record?.until > now) return record;
    if (record) entries.delete(key);
    if (!create) return entries.size === maxEntries && overflow?.until > now ? overflow : undefined;
    if (entries.size === maxEntries && now >= pruneAt) {
      pruneAt = now + 1000;
      for (const [ip, rec] of entries) if (rec.until <= now) entries.delete(ip);
    }
    if (entries.size === maxEntries) {
      if (!overflow || overflow.until <= now) overflow = { count: 0, until: now + windowMs };
      return overflow;
    }
    const next = { count: 0, until: now + windowMs };
    entries.set(key, next);
    return next;
  }
  return {
    reset: (key) => entries.delete(key),
    wait(key, limit) {
      const record = entry(key, false);
      return record?.count >= limit ? Math.max(1, Math.ceil((record.until - Date.now()) / 1000)) : 0;
    },
    hit(key) { entry(key, true).count++; },
  };
}
