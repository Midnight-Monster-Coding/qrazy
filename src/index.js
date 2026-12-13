/* QRAZY — Worker: serves /r/:slug redirects and the /api/links API.
   Everything else is served from ./public by the assets binding. */

const SLUG_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'; // 31 chars, no look-alikes
const SLUG_LEN = 7;
const MAX_URL = 2048;
const MAX_NAME = 40;
const DAY = 86400000;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
const fail = (msg, status = 400) => json({ error: msg }, status);

/* ------------------------------------------------------------ helpers */
function newSlug() {
  let out = '';
  while (out.length < SLUG_LEN) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    for (const b of bytes) {
      if (b < 248 && out.length < SLUG_LEN) out += SLUG_CHARS[b % 31]; // 248 = 31*8, no modulo bias
    }
  }
  return out;
}

function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// Returns a clean absolute http(s) URL, or null.
function cleanUrl(raw, selfHost) {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s || s.length > MAX_URL) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname.includes('.') && u.hostname !== 'localhost') return null;
  if (u.hostname === selfHost && u.pathname.startsWith('/r/')) return null; // no redirect loops
  return u.toString();
}

function parseUA(ua) {
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iOS'
    : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'macOS'
    : /Linux|CrOS/.test(ua) ? 'Linux' : 'Other';
  const device = /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) ? 'tablet'
    : /Mobi|iPhone|Android/.test(ua) ? 'mobile' : 'desktop';
  return { os, device };
}

const BOT = /bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegram|preview|curl|wget|python-requests|headless/i;

async function authorize(request, env, slug) {
  const m = /^Bearer\s+(.+)$/i.exec(request.headers.get('Authorization') || '');
  if (!m) return null;
  const row = await env.DB.prepare('SELECT * FROM links WHERE slug = ?').bind(slug).first();
  if (!row) return null;
  return safeEqual(await sha256(m[1].trim()), row.token_hash) ? row : null;
}

/* ----------------------------------------------------------- redirect */
async function handleRedirect(request, env, ctx, slug) {
  if (!/^[a-z0-9]{4,16}$/.test(slug)) return notFound();
  const row = await env.DB.prepare('SELECT url FROM links WHERE slug = ?').bind(slug).first();
  if (!row) return notFound();

  const ua = request.headers.get('User-Agent') || '';
  if (!BOT.test(ua)) {
    const { os, device } = parseUA(ua);
    const cf = request.cf || {};
    // Logged after the response is sent, so the scanner never waits for the write.
    ctx.waitUntil(
      env.DB.prepare('INSERT INTO scans (slug, ts, country, region, device, os) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(slug, Date.now(), request.headers.get('CF-IPCountry') || cf.country || '', cf.region || '', device, os)
        .run()
        .catch(() => {})
    );
  }
  return new Response(null, {
    status: 302,
    headers: { Location: row.url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }
  });
}

function notFound() {
  return new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Link not found</title><body style="font:16px system-ui;padding:3rem;text-align:center">' +
    '<h1>This QR link doesn’t exist (anymore).</h1><p>The owner may have deleted it.</p>',
    { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

/* ---------------------------------------------------------------- API */
async function readBody(request) {
  try { return await request.json(); } catch { return null; }
}

async function createLink(request, env) {
  const body = await readBody(request);
  if (!body) return fail('Send JSON.');
  const host = new URL(request.url).hostname;
  const url = cleanUrl(body.url, host);
  if (!url) return fail('That doesn’t look like a valid http(s) link.');
  const name = String(body.name || '').trim().slice(0, MAX_NAME);

  const token = newToken();
  const tokenHash = await sha256(token);
  const now = Date.now();
  for (let i = 0; i < 5; i++) {
    const slug = newSlug();
    try {
      await env.DB.prepare('INSERT INTO links (slug, url, name, token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(slug, url, name, tokenHash, now, now).run();
      return json({ slug, token, url, name }, 201);
    } catch (e) {
      if (!/UNIQUE|constraint/i.test(String(e))) return fail('Could not save the link.', 500);
    }
  }
  return fail('Could not allocate a short link, try again.', 500);
}

async function getStats(env, row, tzMin) {
  const now = Date.now();
  const off = tzMin * 60000;                 // shift so days/hours follow the owner's clock
  const slug = row.slug;
  const [sum, perDay, perHour, countries, regions, devices, oses, recent] = await env.DB.batch([
    env.DB.prepare('SELECT COUNT(*) AS total, SUM(ts >= ?) AS d1, SUM(ts >= ?) AS d7, SUM(ts >= ?) AS d30, SUM(ts >= ? AND ts < ?) AS p7, MIN(ts) AS first_ts, MAX(ts) AS last_ts FROM scans WHERE slug = ?')
      .bind(now - DAY, now - 7 * DAY, now - 30 * DAY, now - 14 * DAY, now - 7 * DAY, slug),
    env.DB.prepare('SELECT CAST((ts + ?) / 86400000 AS INTEGER) AS day, COUNT(*) AS n FROM scans WHERE slug = ? AND ts >= ? GROUP BY day')
      .bind(off, slug, now - 31 * DAY),
    env.DB.prepare('SELECT CAST(((ts + ?) % 86400000) / 3600000 AS INTEGER) AS h, COUNT(*) AS n FROM scans WHERE slug = ? GROUP BY h')
      .bind(off, slug),
    env.DB.prepare("SELECT country AS k, COUNT(*) AS n FROM scans WHERE slug = ? AND country != '' GROUP BY country ORDER BY n DESC LIMIT 8").bind(slug),
    env.DB.prepare("SELECT country AS k, region, COUNT(*) AS n FROM scans WHERE slug = ? AND region != '' GROUP BY country, region ORDER BY n DESC LIMIT 6").bind(slug),
    env.DB.prepare("SELECT device AS k, COUNT(*) AS n FROM scans WHERE slug = ? AND device != '' GROUP BY device ORDER BY n DESC").bind(slug),
    env.DB.prepare("SELECT os AS k, COUNT(*) AS n FROM scans WHERE slug = ? AND os != '' GROUP BY os ORDER BY n DESC LIMIT 6").bind(slug),
    env.DB.prepare('SELECT ts, country, region, device, os FROM scans WHERE slug = ? ORDER BY ts DESC LIMIT 10').bind(slug)
  ]);
  const t = sum.results[0] || {};
  const byDay = new Map(perDay.results.map(r => [r.day, r.n]));
  const today = Math.floor((now + off) / DAY);
  const days = [];
  for (let d = today - 29; d <= today; d++) {
    days.push({ date: new Date(d * DAY).toISOString().slice(0, 10), n: byDay.get(d) || 0 });
  }
  const hours = new Array(24).fill(0);
  perHour.results.forEach(r => { if (r.h >= 0 && r.h < 24) hours[r.h] = r.n; });
  return {
    slug, url: row.url, name: row.name, created_at: row.created_at, updated_at: row.updated_at,
    total: t.total || 0, d1: t.d1 || 0, d7: t.d7 || 0, d30: t.d30 || 0, p7: t.p7 || 0,
    first_scan: t.first_ts || null, last_scan: t.last_ts || null,
    days, hours,
    countries: countries.results, regions: regions.results,
    devices: devices.results, os: oses.results, recent: recent.results
  };
}

async function handleApi(request, env, ctx) {
  const { pathname, hostname, searchParams } = new URL(request.url);
  const parts = pathname.split('/').filter(Boolean); // ['api','links',slug?]
  if (parts[0] !== 'api' || parts[1] !== 'links') return fail('Not found', 404);

  if (parts.length === 2) {
    if (request.method === 'POST') return createLink(request, env);
    return fail('Method not allowed', 405);
  }

  const slug = parts[2];
  const row = await authorize(request, env, slug);
  if (!row) return fail('Wrong or missing edit key for this link.', 401);

  if (request.method === 'GET') {
    const tz = Math.max(-840, Math.min(840, parseInt(searchParams.get('tz'), 10) || 0));
    return json(await getStats(env, row, tz));
  }

  if (request.method === 'PUT') {
    const body = await readBody(request);
    if (!body) return fail('Send JSON.');
    const url = body.url !== undefined ? cleanUrl(body.url, hostname) : row.url;
    if (!url) return fail('That doesn’t look like a valid http(s) link.');
    const name = body.name !== undefined ? String(body.name).trim().slice(0, MAX_NAME) : row.name;
    await env.DB.prepare('UPDATE links SET url = ?, name = ?, updated_at = ? WHERE slug = ?')
      .bind(url, name, Date.now(), slug).run();
    return json({ slug, url, name });
  }

  if (request.method === 'DELETE') {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM scans WHERE slug = ?').bind(slug),
      env.DB.prepare('DELETE FROM links WHERE slug = ?').bind(slug)
    ]);
    return json({ deleted: true });
  }
  return fail('Method not allowed', 405);
}

/* -------------------------------------------------------------- entry */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/r/')) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return fail('Method not allowed', 405);
      return handleRedirect(request, env, ctx, url.pathname.slice(3).replace(/\/+$/, ''));
    }
    if (url.pathname.startsWith('/api/')) return handleApi(request, env, ctx);
    return env.ASSETS.fetch(request);
  }
};