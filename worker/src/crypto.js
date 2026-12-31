// Password hashing, signed cookies/tokens and Cloudflare Access checks.
const enc = new TextEncoder();

export function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64url(str) {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Password hashes are stored as "pbkdf2$<iterations>$<salt>$<hash>" (base64url).
// Kept modest so a login stays inside the Workers free-plan CPU budget.
export const PBKDF2_ITERATIONS = 20000;

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64url(salt)}$${b64url(bits)}`;
}

export async function verifyPassword(password, stored) {
  if (!stored || typeof password !== 'string') return false;
  const [kind, iter, salt, hash] = stored.split('$');
  if (kind !== 'pbkdf2') return false;
  const bits = await pbkdf2(password, fromB64url(salt), Number(iter));
  return timingSafeEqual(b64url(bits), hash);
}

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

// A signed value "<expiry>.<signature>" bound to a purpose string.
export async function sign(secret, purpose, ttlSeconds) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  return `${exp}.${await hmac(secret, `${purpose}|${exp}`)}`;
}

export async function verifySigned(secret, purpose, value) {
  if (!value) return false;
  const [expStr, sig] = value.split('.');
  const exp = Number(expStr);
  if (!exp || !sig || exp < Date.now() / 1000) return false;
  return timingSafeEqual(await hmac(secret, `${purpose}|${exp}`), sig);
}

// Short fingerprint of a stored hash, so changing a password signs everyone out.
export async function fingerprint(text) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(text || ''));
  return b64url(d).slice(0, 12);
}

// ---- Cloudflare Access (admin login) ----
let certCache = { at: 0, keys: [] };

async function accessKeys(teamDomain) {
  if (Date.now() - certCache.at < 3600_000 && certCache.keys.length) return certCache.keys;
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error('Could not load Access certificates');
  const { keys } = await res.json();
  certCache = { at: Date.now(), keys };
  return keys;
}

// Returns the admin's email if the request carries a valid Access token, else null.
export async function verifyAccess(request, env) {
  // Local testing only. Never set DEV_ADMIN on a deployed site.
  if (env.DEV_ADMIN === '1') return 'dev@localhost';
  const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
  // The AUD tag is optional only when an email allow-list is set: the token must
  // then come from this team (signature + issuer) and name an allowed admin.
  if (!jwt || !env.ACCESS_TEAM_DOMAIN || (!env.ACCESS_AUD && !env.ADMIN_EMAILS)) return null;
  const [h, p, s] = jwt.split('.');
  if (!h || !p || !s) return null;
  let header, payload;
  try {
    header = JSON.parse(new TextDecoder().decode(fromB64url(h)));
    payload = JSON.parse(new TextDecoder().decode(fromB64url(p)));
  } catch { return null; }
  const jwk = (await accessKeys(env.ACCESS_TEAM_DOMAIN)).find((k) => k.kid === header.kid);
  if (!jwk || header.alg !== 'RS256') return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromB64url(s), enc.encode(`${h}.${p}`));
  if (!ok) return null;
  const now = Date.now() / 1000;
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if ((env.ACCESS_AUD && !aud.includes(env.ACCESS_AUD)) || payload.exp < now) return null;
  if (payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
  const allowed = (env.ADMIN_EMAILS || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  const email = (payload.email || '').toLowerCase();
  if (allowed.length && !allowed.includes(email)) return null;
  return email || 'admin';
}
