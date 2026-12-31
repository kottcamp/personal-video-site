import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { render, readSettings, accessFromRedirect, valid } from '../setup.mjs';
import { ladderFor } from '../helper/lib/convert.js';
import { hashPassword as macHash } from '../helper/lib/password.js';
import { hashPassword, verifyPassword, sign, verifySigned } from '../worker/src/crypto.js';
import worker from '../worker/src/index.js';

const TEMPLATE = fs.readFileSync(new URL('../worker/wrangler.example.toml', import.meta.url), 'utf8');
const V = { NAME: 'n1', ACCOUNT_ID: 'a'.repeat(32), BUCKET: 'b-1', TITLE: 'The "Smith" Videos', HOST: 'videos.example.com', EMAIL: 'me@example.com', TEAM: 't.cloudflareaccess.com', AUD: 'f'.repeat(64) };

test('settings survive a round trip, quotes included', () => assert.deepEqual(readSettings(render(TEMPLATE, V)), V));
test('settings are validated', () => {
  assert.ok(valid.HOST('videos.example.com') && valid.EMAIL('a@b.co'));
  for (const h of ['', 'example', 'https://x.com', 'x.com/admin', 'a"b.com']) assert.ok(!valid.HOST(h), h);
  for (const e of ['', 'x', 'a@b', 'a@b.co,c@d.co']) assert.ok(!valid.EMAIL(e), e);
});
test('admin values only come from a real Access redirect', () => {
  const kid = 'ab'.repeat(32);
  assert.deepEqual(accessFromRedirect(`https://team.cloudflareaccess.com/cdn-cgi/access/login/x?kid=${kid}`), { TEAM: 'team.cloudflareaccess.com', AUD: kid });
  for (const u of ['', '/login', `https://evil.example/?kid=${kid}`, `https://cloudflareaccess.com.evil.example/?kid=${kid}`, `http://team.cloudflareaccess.com/?kid=${kid}`, 'https://team.cloudflareaccess.com/?kid=short']) assert.equal(accessFromRedirect(u), null, u);
});
test('sizes keep the source resolution', () => {
  const names = (width, height) => ladderFor({ width, height }).map((r) => r.name).join(' ');
  assert.equal(names(3840, 2160), '2160p 1080p 720p 480p');
  assert.equal(names(3840, 2026), '2026p 1080p 720p 480p');
  assert.equal(names(960, 540), '540p 480p');
  assert.equal(names(720, 1280), '720p 480p');
  assert.equal(names(640, 360), '360p');
});
test('a password hashed on the Mac works in the Worker', async () => {
  assert.ok(await verifyPassword('correct horse', macHash('correct horse')));
  assert.ok(await verifyPassword('correct horse', await hashPassword('correct horse')));
  assert.ok(!await verifyPassword('wrong', macHash('correct horse')));
  assert.ok(!await verifyPassword('', undefined));
});
test('signed values are bound to purpose, secret and time', async () => {
  const v = await sign('s1', 'site', 60);
  assert.ok(await verifySigned('s1', 'site', v));
  assert.ok(!await verifySigned('s2', 'site', v));
  assert.ok(!await verifySigned('s1', 'other', v));
  assert.ok(!await verifySigned('s1', 'site', await sign('s1', 'site', -1)));
});

// ---- the Worker itself, with storage in memory ----
const PW = 'site password', VPW = 'video password';
function site(extra = {}) {
  const base = { year: 2020, date: '2020-01-01', duration: 5, width: 16, height: 9, thumb: 0 };
  const videos = {
    open1234: { ...base, id: 'open1234', title: '<b>Open</b>', lock: null, embed: false },
    lock1234: { ...base, id: 'lock1234', title: 'Locked', lock: macHash(VPW), embed: false },
    embd1234: { ...base, id: 'embd1234', title: 'Embedded', lock: null, embed: true },
  };
  const BUCKET = { async get(key) {
    if (key === 'catalog.json') return { etag: 'x', json: async () => ({ videos }) };
    if (!key.startsWith('v/')) return null;
    return { body: 'DATA', size: 4, httpEtag: '"e"', writeHttpMetadata() {} };
  } };
  const env = { SECRET: 'test-secret', SITE_PASSWORD_HASH: macHash(PW), BUCKET, ...extra };
  return async (path, { form, cookie, headers = {} } = {}) => {
    const init = { headers: { ...headers, ...(cookie ? { cookie } : {}) } };
    if (form) { init.method = 'POST'; init.body = new URLSearchParams(form); }
    return worker.fetch(new Request(`https://videos.example.com${path}`, init), env);
  };
}
const cookieOf = (r) => r.headers.get('set-cookie').split(';')[0];
const mediaOf = async (r) => (await r.text()).match(/data-src="([^"]+)"/)?.[1];

test('without a secret the site refuses everything', async () => assert.equal((await site({ SECRET: '' })('/')).status, 503));
test('every page needs the site password', async () => {
  const go = site();
  for (const p of ['/', '/y/2020', '/v/open1234', '/t/open1234.jpg']) assert.match((await go(p)).headers.get('location') || '', /^\/login/, p);
  assert.equal((await go('/login', { form: { password: 'no' } })).status, 401);
  const c = cookieOf(await go('/login', { form: { password: PW } }));
  assert.equal((await go('/', { cookie: c })).status, 200);
  assert.ok(!(await (await go('/y/2020', { cookie: c })).text()).includes('<b>Open</b>'), 'titles are escaped');
});
test('signing in never sends people to another site', async () => {
  for (const next of ['//evil.example', '/\\evil.example', 'https://evil.example', '/\t/evil.example', '/\t\\evil.example', '/\n/evil.example', '/.//evil.example']) assert.equal((await site()('/login', { form: { password: PW, next } })).headers.get('location'), '/', next);
  assert.equal((await site()('/login', { form: { password: PW, next: '/y/2020' } })).headers.get('location'), '/y/2020');
});
test('video files need a link made for that video', async () => {
  const go = site();
  const c = cookieOf(await go('/login', { form: { password: PW } }));
  const m = await mediaOf(await go('/v/open1234', { cookie: c }));
  assert.equal((await go(m)).status, 200);
  assert.equal((await go(m.replace('open1234', 'lock1234'))).status, 403);
  assert.equal((await go('/m/open1234/1.x/master.m3u8')).status, 403);
  assert.equal((await go(m.replace('master.m3u8', 'secret.txt'))).status, 404);
});
test('a locked video also needs its own password', async () => {
  const go = site();
  const c = cookieOf(await go('/login', { form: { password: PW } }));
  assert.equal(await mediaOf(await go('/v/lock1234', { cookie: c })), undefined);
  assert.equal((await go('/v/lock1234/unlock', { cookie: c, form: { password: PW } })).status, 401);
  const u = cookieOf(await go('/v/lock1234/unlock', { cookie: c, form: { password: VPW } }));
  assert.ok(await mediaOf(await go('/v/lock1234', { cookie: `${c}; ${u}` })));
});
test('only videos with embedding on can be embedded', async () => {
  const go = site();
  assert.equal((await go('/e/open1234')).status, 404);
  const r = await go('/e/embd1234');
  assert.equal(r.headers.get('x-frame-options'), null);
  assert.ok(await mediaOf(r));
});
test('the admin pages need a Cloudflare sign-in', async () => {
  for (const headers of [{}, { 'Cf-Access-Jwt-Assertion': 'a.b.c' }]) {
    for (const p of ['/admin', '/admin/v/open1234', '/admin/catalog.json']) assert.equal((await site({ ACCESS_TEAM_DOMAIN: 't.cloudflareaccess.com', ACCESS_AUD: 'x', ADMIN_EMAILS: 'a@b.co' })(p, { headers })).status, 403, p);
  }
});
