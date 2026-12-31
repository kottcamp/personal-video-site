// Personal video site: one Worker in front of private R2 storage.
import { sign, verifySigned, verifyPassword, fingerprint, verifyAccess } from './crypto.js';
import { loadCatalog, years, sortVideos, videoList } from './catalog.js';
import * as P from './pages.js';
import { handleAdmin } from './admin.js';

const YEAR = 365 * 24 * 3600;
const MEDIA_TTL = 8 * 3600; // a playback link works for 8 hours
const MEDIA_PATH = /^(master\.m3u8|thumb\.jpg|[a-z0-9]+\/(index\.m3u8|media\.mp4))$/;
const ID = /^[a-z0-9-]{4,64}$/;

function html(body, status = 200, extra = {}) {
  const headers = new Headers({
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-frame-options': 'DENY',
    'referrer-policy': 'same-origin',
  });
  for (const [k, val] of Object.entries(extra)) {
    if (val === '') headers.delete(k); else headers.set(k, val);
  }
  return new Response(body, { status, headers });
}
const redirect = (to, headers = {}) => new Response(null, { status: 303, headers: { location: to, ...headers } });

function cookies(request) {
  const out = {};
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
// Where to go after signing in: only ever a path on this site. Browsers drop tabs and
// newlines from addresses, so this checks the address as a browser would read it.
function localPath(next, origin) {
  try {
    const u = new URL(next || '/', origin);
    const path = u.pathname + u.search + u.hash;
    return u.origin === origin && !path.startsWith('//') ? path : '/';
  } catch { return '/'; }
}
const setCookie = (name, value, maxAge) =>
  `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

async function sitePurpose(env) { return `site|${await fingerprint(env.SITE_PASSWORD_HASH)}`; }
async function videoPurpose(v) { return `vid|${v.id}|${await fingerprint(v.lock)}`; }
async function mediaPurpose(v) { return `media|${v.id}|${await fingerprint(v.lock)}`; }

async function hasSite(request, env) {
  return verifySigned(env.SECRET, await sitePurpose(env), cookies(request).fv_site);
}
async function hasVideo(request, v, env) {
  if (!v.lock) return true;
  return verifySigned(env.SECRET, await videoPurpose(v), cookies(request)[`fv_v_${v.id}`]);
}
export async function mediaBase(env, v) {
  return `/m/${v.id}/${await sign(env.SECRET, await mediaPurpose(v), MEDIA_TTL)}`;
}

async function readForm(request) {
  const ct = request.headers.get('content-type') || '';
  if (!ct.includes('form')) return new Map();
  return new Map([...(await request.formData()).entries()]);
}

// ---- media: playlists, video files and thumbnails out of private R2 ----
async function serveObject(request, env, key, { cache = 'private, max-age=3600', type } = {}) {
  const obj = await env.BUCKET.get(key, { range: request.headers, onlyIf: request.headers });
  if (!obj) return new Response('Not found', { status: 404 });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('cache-control', cache);
  headers.set('accept-ranges', 'bytes');
  if (type) headers.set('content-type', type);
  if (!('body' in obj) || !obj.body) return new Response(null, { status: 304, headers });
  if (obj.range && request.headers.has('range')) {
    const start = obj.range.offset ?? 0;
    const len = obj.range.length ?? obj.size - start;
    headers.set('content-range', `bytes ${start}-${start + len - 1}/${obj.size}`);
    headers.set('content-length', String(len));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set('content-length', String(obj.size));
  return new Response(obj.body, { headers });
}

const TYPES = { m3u8: 'application/vnd.apple.mpegurl', mp4: 'video/mp4', jpg: 'image/jpeg' };

async function handleMedia(request, env, id, token, rest) {
  if (!ID.test(id) || !MEDIA_PATH.test(rest)) return new Response('Not found', { status: 404 });
  const { catalog } = await loadCatalog(env);
  const v = catalog.videos[id];
  if (!v || !(await verifySigned(env.SECRET, await mediaPurpose(v), token))) {
    return new Response('Link expired', { status: 403 });
  }
  const ext = rest.split('.').pop();
  return serveObject(request, env, `v/${id}/${rest}`, {
    type: TYPES[ext],
    cache: ext === 'mp4' ? 'private, max-age=86400' : 'private, max-age=300',
  });
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (err) {
      console.error(err.stack || err);
      return P.messagePage(env, 'Something went wrong', 'Please try again in a moment.', 500);
    }
  },
};

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (!env.SECRET) return new Response('This site is not set up yet: the SECRET is missing.', { status: 503 });

  if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n');

  // Admin pages are guarded by Cloudflare Access, and checked again here.
  if (path === '/admin' || path.startsWith('/admin/')) {
    const who = await verifyAccess(request, env);
    if (!who) return new Response('Admin sign-in required', { status: 403 });
    return handleAdmin(request, env, url, { who, mediaBase });
  }

  let m;
  if ((m = path.match(/^\/m\/([^/]+)\/([^/]+)\/(.+)$/))) return handleMedia(request, env, m[1], m[2], m[3]);

  // Embeds work without the site password, but only for videos with embedding on.
  if ((m = path.match(/^\/e\/([^/]+)$/))) {
    const { catalog } = await loadCatalog(env);
    const v = catalog.videos[m[1]];
    if (!v || !v.embed) return new Response('This video cannot be embedded.', { status: 404 });
    const frame = { 'x-frame-options': '', 'content-security-policy': "frame-ancestors *" };
    if (v.lock) {
      // Third-party iframes often cannot keep cookies, so a correct password
      // simply returns the player with a playback link.
      let error = '';
      if (method === 'POST') {
        const form = await readForm(request);
        if (await verifyPassword(form.get('password'), v.lock)) {
          return html(P.embedPage(env, v, await mediaBase(env, v)), 200, frame);
        }
        error = 'That password is not right.';
      }
      return html(P.unlockPage(env, v, { action: `/e/${v.id}`, error, bare: true }), 200, frame);
    }
    return html(P.embedPage(env, v, await mediaBase(env, v)), 200, frame);
  }

  if (path === '/login') {
    const next = (url.searchParams.get('next') || '/');
    if (method === 'POST') {
      const form = await readForm(request);
      const to = localPath(form.get('next'), url.origin);
      if (env.SITE_PASSWORD_HASH && await verifyPassword(form.get('password'), env.SITE_PASSWORD_HASH)) {
        const value = await sign(env.SECRET, await sitePurpose(env), YEAR);
        return redirect(to, { 'set-cookie': setCookie('fv_site', value, YEAR) });
      }
      return html(P.loginPage(env, { error: 'That password is not right.', next: to }), 401);
    }
    return html(P.loginPage(env, { next }));
  }

  if (path === '/logout') return redirect('/login', { 'set-cookie': setCookie('fv_site', '', 0) });

  // Everything below needs the site password.
  if (!(await hasSite(request, env))) {
    if (method !== 'GET') return new Response('Sign in first', { status: 401 });
    return redirect(`/login?next=${encodeURIComponent(path + url.search)}`);
  }

  const { catalog } = await loadCatalog(env);

  if (path === '/') return html(P.homePage(env, years(catalog)));

  if ((m = path.match(/^\/y\/(\d{4})$/))) {
    const vids = sortVideos(videoList(catalog).filter((v) => String(v.year) === m[1]));
    if (!vids.length) return P.messagePage(env, 'Not found', 'No videos for that year.', 404);
    return html(P.yearPage(env, m[1], vids));
  }

  if ((m = path.match(/^\/t\/([^/]+)\.jpg$/))) {
    if (!catalog.videos[m[1]]) return new Response('Not found', { status: 404 });
    return serveObject(request, env, `v/${m[1]}/thumb.jpg`, { type: 'image/jpeg', cache: 'private, max-age=31536000, immutable' });
  }

  if ((m = path.match(/^\/v\/([^/]+)(\/unlock)?$/))) {
    const v = catalog.videos[m[1]];
    if (!v) return P.messagePage(env, 'Not found', 'That video is not here.', 404);
    if (m[2] && method === 'POST') {
      const form = await readForm(request);
      if (await verifyPassword(form.get('password'), v.lock)) {
        const value = await sign(env.SECRET, await videoPurpose(v), YEAR);
        return redirect(`/v/${v.id}`, { 'set-cookie': setCookie(`fv_v_${v.id}`, value, YEAR) });
      }
      return html(P.unlockPage(env, v, { action: `/v/${v.id}/unlock`, error: 'That password is not right.' }), 401);
    }
    if (!(await hasVideo(request, v, env))) return html(P.unlockPage(env, v, { action: `/v/${v.id}/unlock` }));
    return html(P.videoPage(env, v, await mediaBase(env, v)));
  }

  return P.messagePage(env, 'Not found', 'There is nothing at this address.', 404);
}
