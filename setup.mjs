#!/usr/bin/env node
// Sets up the site, one resumable step at a time. Every step is safe to run again.
//
//   node setup.mjs status      what is done and what is next
//   node setup.mjs install     install the project's packages
//   node setup.mjs configure   write the settings (asks, or pass --title --host --email [--bucket] [--name] [--account])
//   node setup.mjs login       sign in to Cloudflare (opens a browser; a person approves it)
//   node setup.mjs cloudflare  create the storage, then put the site online
//   node setup.mjs password    set the site password (typed by a person, hidden)
//   node setup.mjs keys        store the R2 upload keys (pasted by a person, hidden)
//   node setup.mjs admin       connect the admin login
//   node setup.mjs check       test the finished site
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import dns from 'node:dns/promises';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(ROOT, 'worker');
const HELPER = path.join(ROOT, 'helper');
const TOML = path.join(WORKER, 'wrangler.toml');
const ENV = path.join(HELPER, '.env');
const STATE = path.join(ROOT, '.setup-state.json'); // remembers what this folder put online

class Stop extends Error {}
const stop = (msg) => { throw new Stop(msg); };
const say = (s = '') => console.log(s);

// ---- settings ----
export function render(template, v) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, k) => String(v[k] ?? '').replace(/[\\"]/g, '\\$&').replace(/[\r\n]/g, ' '));
}
export function readSettings(toml) {
  const get = (k) => toml.match(new RegExp(`^${k} = "((?:[^"\\\\]|\\\\.)*)"`, 'm'))?.[1].replace(/\\(.)/g, '$1') ?? '';
  return {
    NAME: get('name'), ACCOUNT_ID: get('account_id'), BUCKET: get('bucket_name'), TITLE: get('SITE_TITLE'),
    HOST: toml.match(/pattern = "([^"]*)"/)?.[1] ?? '', EMAIL: get('ADMIN_EMAILS'),
    TEAM: get('ACCESS_TEAM_DOMAIN'), AUD: get('ACCESS_AUD'),
  };
}
export const valid = {
  HOST: (s) => /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(s),
  EMAIL: (s) => /^[^\s@,"]+@[^\s@,"]+\.[^\s@,"]+$/.test(s),
  BUCKET: (s) => /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(s),
  NAME: (s) => /^[a-z0-9][a-z0-9-]{0,50}[a-z0-9]$/.test(s),
  TITLE: (s) => s.trim().length > 0 && s.length <= 80,
};
// Reads the team domain and application tag out of Cloudflare's sign-in redirect.
export function accessFromRedirect(location) {
  try {
    const u = new URL(location);
    const aud = u.searchParams.get('kid') || '';
    if (u.protocol === 'https:' && /^[a-z0-9-]+\.cloudflareaccess\.com$/.test(u.hostname) && /^[0-9a-f]{64}$/.test(aud)) {
      return { TEAM: u.hostname, AUD: aud };
    }
  } catch { /* not a redirect to Access */ }
  return null;
}
const settings = () => (fs.existsSync(TOML) ? readSettings(fs.readFileSync(TOML, 'utf8')) : null);
const need = () => settings() || stop('No settings yet. Run: node setup.mjs configure');
function saveSettings(v) {
  fs.writeFileSync(TOML, render(fs.readFileSync(path.join(WORKER, 'wrangler.example.toml'), 'utf8'), v));
}
const readEnv = () => Object.fromEntries((fs.existsSync(ENV) ? fs.readFileSync(ENV, 'utf8') : '').split('\n')
  .map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
function saveEnv(change) {
  const v = { R2_ACCOUNT_ID: '', R2_BUCKET: '', R2_ACCESS_KEY_ID: '', R2_SECRET_ACCESS_KEY: '', ...readEnv(), ...change };
  fs.writeFileSync(ENV, Object.entries(v).map(([k, x]) => `${k}=${x}`).join('\n') + '\n', { mode: 0o600 });
  fs.chmodSync(ENV, 0o600);
}

// ---- helpers ----
function run(cmd, args, { cwd = ROOT, input, show = false } = {}) {
  const r = spawnSync(cmd, args, { cwd, input, encoding: 'utf8', stdio: show ? 'inherit' : 'pipe', maxBuffer: 32e6 });
  return { ok: r.status === 0, out: `${r.stdout || ''}`, all: `${r.stdout || ''}${r.stderr || ''}` };
}
const wrangler = (args, o) => run('npx', ['--no-install', 'wrangler', ...args], { cwd: WORKER, ...o });
function ask(q, fallback = '', hidden = false) {
  if (!process.stdin.isTTY) stop(`This step needs a person at a terminal (it asks: "${q}").`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  return new Promise((resolve) => {
    rl.question(`${q}${fallback ? ` [${fallback}]` : ''}: `, (a) => { rl.close(); if (hidden) say(); resolve(a.trim() || fallback); });
    if (hidden) rl._writeToOutput = () => {};
  });
}
function whoami() {
  const r = wrangler(['whoami', '--json']);
  try { const j = JSON.parse(r.out.slice(r.out.indexOf('{'))); return j.loggedIn ? j : null; } catch { return null; }
}
const needLogin = () => whoami() || stop('Not signed in to Cloudflare. Run: node setup.mjs login');
function secretNames() {
  const r = wrangler(['secret', 'list', '--format', 'json']);
  try { return JSON.parse(r.out.slice(r.out.indexOf('['))).map((s) => s.name); } catch { return []; }
}
function putSecret(name, value) {
  const r = wrangler(['secret', 'put', name], { input: value });
  if (!r.ok) stop(`Could not store ${name}:\n${r.all.slice(-600)}`);
}
const installed = () => fs.existsSync(path.join(WORKER, 'node_modules/wrangler')) && fs.existsSync(path.join(HELPER, 'node_modules/@aws-sdk/client-s3'));
const get = async (url) => { try { return await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) }); } catch { return null; } };
function deploy() {
  const r = wrangler(['deploy']);
  if (!r.ok) stop(`Cloudflare refused the deploy:\n${r.all.slice(-1200)}`);
}

// ---- steps ----
function problems() {
  const p = [];
  if (process.platform !== 'darwin') p.push('The helper needs a Mac.');
  if (Number(process.versions.node.split('.')[0]) < 22) p.push('Node.js 22 or newer is needed: https://nodejs.org');
  const ff = run('ffmpeg', ['-hide_banner', '-encoders']);
  if (!ff.ok || !ff.out.includes('h264_videotoolbox')) p.push('ffmpeg with VideoToolbox is needed: brew install ffmpeg');
  return p;
}
const steps = {
  install() {
    const p = problems();
    if (p.length) stop(p.join('\n'));
    for (const dir of [WORKER, HELPER]) if (!run('npm', ['ci'], { cwd: dir, show: true }).ok) stop(`npm ci failed in ${dir}`);
    say('Installed.');
  },

  async configure(o) {
    const old = settings() || {};
    const value = async (key, flag, question, fallback) => {
      const v = (o[flag] ?? (process.stdin.isTTY ? await ask(question, old[key] || fallback) : old[key] || fallback) ?? '').trim();
      if (!valid[key](v)) stop(`--${flag} is missing or not valid${v ? `: ${v}` : ''}`);
      return v;
    };
    const v = {
      TITLE: await value('TITLE', 'title', 'Site name', 'Our Videos'),
      HOST: (await value('HOST', 'host', 'Address, e.g. videos.example.com', '')).toLowerCase(),
      EMAIL: await value('EMAIL', 'email', 'Admin email (gets the sign-in codes)', ''),
      BUCKET: await value('BUCKET', 'bucket', 'Storage bucket name', 'personal-videos'),
      NAME: await value('NAME', 'name', 'Worker name', 'personal-videos'),
      ACCOUNT_ID: o.account ?? old.ACCOUNT_ID ?? '',
    };
    if (old.BUCKET && old.BUCKET !== v.BUCKET) stop(`This site already uses bucket ${old.BUCKET}. Changing it would hide existing videos.`);
    if (v.ACCOUNT_ID && !/^[0-9a-f]{32}$/.test(v.ACCOUNT_ID)) stop('--account must be a 32-character account id.');
    // The admin login belongs to one address, so a new address needs the admin step again.
    if (old.HOST === v.HOST) Object.assign(v, { TEAM: old.TEAM, AUD: old.AUD });
    saveSettings(v);
    saveEnv({ R2_BUCKET: v.BUCKET, ...(v.ACCOUNT_ID ? { R2_ACCOUNT_ID: v.ACCOUNT_ID } : {}) });
    say(`Settings saved for https://${v.HOST}`);
  },

  login() {
    const me = whoami();
    if (me) {
      return say(`Already signed in to Cloudflare: ${(me.accounts || []).map((a) => a.name).join(', ') || 'account name not shown'}.
If that is the wrong account, run "npx wrangler logout" in the worker folder, then this step again.`);
    }
    say('A browser window will open. Sign in and approve the request.');
    wrangler(['login'], { show: true });
    needLogin();
    say('Signed in.');
  },

  async cloudflare(o) {
    const s = need();
    const me = needLogin();
    if (!s.ACCOUNT_ID) {
      const list = me.accounts || [];
      if (list.length !== 1) stop(`Which account? Run configure again with --account <id>:\n${list.map((a) => `  ${a.id}  ${a.name}`).join('\n')}`);
      s.ACCOUNT_ID = list[0].id;
      saveSettings(s);
    }
    saveEnv({ R2_ACCOUNT_ID: s.ACCOUNT_ID, R2_BUCKET: s.BUCKET });
    const key = `${s.ACCOUNT_ID}/${s.NAME}/${s.BUCKET}/${s.HOST}`;
    const mine = fs.existsSync(STATE) && JSON.parse(fs.readFileSync(STATE, 'utf8')).deployed === key;
    const list = wrangler(['r2', 'bucket', 'list']);
    if (!list.ok) stop(`Could not list R2 buckets. Is R2 turned on? (CLOUDFLARE.md, step 2)\n${list.all.slice(-500)}`);
    const haveBucket = new RegExp(`^name:\\s+${s.BUCKET}$`, 'm').test(list.out);
    if (!mine && !o.adopt) {
      // Deploying would replace a Worker of the same name, or take over an address in use.
      const taken = [];
      if (haveBucket) taken.push(`a bucket named ${s.BUCKET}`);
      const worker = wrangler(['secret', 'list', '--format', 'json']);
      if (worker.ok) taken.push(`a Worker named ${s.NAME}`);
      else if (!/not found|does not exist|10007/i.test(worker.all)) stop(`Could not check whether a Worker named ${s.NAME} exists:\n${worker.all.slice(-500)}`);
      if (await dns.lookup(s.HOST).then(() => true, () => false)) taken.push(`something at ${s.HOST}`);
      if (taken.length) stop(`Nothing was changed. This account already has ${taken.join(', ')}.\nPick other names with configure (--name, --bucket, --host). If they really are this site's own, run: node setup.mjs cloudflare --adopt`);
    }
    if (haveBucket) say(`Bucket ${s.BUCKET} already exists: using it.`);
    else {
      const made = wrangler(['r2', 'bucket', 'create', s.BUCKET]);
      if (!made.ok) stop(`Could not create the bucket:\n${made.all.slice(-500)}`);
      say(`Created private bucket ${s.BUCKET}.`);
    }
    // Kept if already there: a new one would sign everybody out. Deploying first is
    // safe, because the Worker refuses every request until SECRET exists.
    deploy();
    fs.writeFileSync(STATE, JSON.stringify({ deployed: key }) + '\n');
    if (!secretNames().includes('SECRET')) { putSecret('SECRET', crypto.randomBytes(32).toString('hex')); say('Created the signing secret.'); }
    say(`Deployed to https://${s.HOST} (a new address can take a few minutes to answer).`);
  },

  async password() {
    need(); needLogin();
    const { hashPassword } = await import(pathToFileURL(path.join(HELPER, 'lib/password.js')));
    const a = await ask('New site password (hidden, at least 10 characters)', '', true);
    if (a.length < 10) stop('Too short: use at least 10 characters. Nothing was changed.');
    if (a !== await ask('Type it again', '', true)) stop('They do not match. Nothing was changed.');
    putSecret('SITE_PASSWORD_HASH', hashPassword(a));
    say('Site password set. Anyone already signed in will need the new one.');
  },

  async keys() {
    const s = need();
    if (!s.ACCOUNT_ID) stop('Run first: node setup.mjs cloudflare');
    const id = await ask('Access Key ID (hidden)', '', true);
    const key = await ask('Secret Access Key (hidden)', '', true);
    if (!/^\S{16,}$/.test(id) || !/^\S{32,}$/.test(key)) stop('Those do not look like R2 keys. Nothing was saved.');
    const before = readEnv();
    saveEnv({ R2_ACCOUNT_ID: s.ACCOUNT_ID, R2_BUCKET: s.BUCKET, R2_ACCESS_KEY_ID: id, R2_SECRET_ACCESS_KEY: key });
    const e = await storageError();
    if (e) { saveEnv(before); stop(`The keys did not work, so they were not kept: ${e}`); }
    say('Upload keys saved and working.');
  },

  async admin() {
    const s = need(); needLogin();
    const r = await get(`https://${s.HOST}/admin`);
    if (!r) stop(`https://${s.HOST} is not answering yet. Wait a few minutes and try again.`);
    const found = accessFromRedirect(r.headers.get('location') || '');
    if (!found) stop('The admin login is not set up in Cloudflare yet (CLOUDFLARE.md, step 5).');
    saveSettings({ ...s, ...found });
    deploy();
    say(`Admin login connected for ${s.EMAIL}. Open https://${s.HOST}/admin to try it.`);
  },

  async check() {
    const s = need();
    let bad = 0;
    const test = (ok, good, fail) => { if (!ok) bad++; say(`${ok ? 'OK  ' : 'FAIL'}  ${ok ? good : fail}`); };
    const home = await get(`https://${s.HOST}/`);
    test(home?.status === 303 && (home.headers.get('location') || '').startsWith('/login'), 'The site asks for a password.', `https://${s.HOST}/ did not redirect to the password page (${home?.status ?? 'no answer'}).`);
    const media = await get(`https://${s.HOST}/m/testtest/1.x/master.m3u8`);
    test([403, 404].includes(media?.status), 'Video files are refused without a link.', `A video file request answered ${media?.status ?? 'nothing'}.`);
    const admin = await get(`https://${s.HOST}/admin`);
    const a = accessFromRedirect(admin?.headers.get('location') || '');
    test(a && a.AUD === s.AUD && a.TEAM === s.TEAM, 'The admin pages ask for a Cloudflare sign-in.', 'The admin login is not connected. Run: node setup.mjs admin');
    const names = whoami() ? secretNames() : null;
    test(names?.includes('SITE_PASSWORD_HASH'), 'A site password is set.', names ? 'No site password. Run: node setup.mjs password' : 'Not signed in to Cloudflare.');
    const e = await storageError();
    test(!e, 'The upload keys work.', `Upload keys: ${e}`);
    if (bad) process.exitCode = 1;
    say(bad ? `${bad} to fix.` : 'Everything passes. Add a video with: npm run upload');
  },

  async status() {
    const s = settings();
    const signed = installed() && whoami();
    const names = signed && s ? secretNames() : [];
    const e = readEnv();
    const rows = [
      ['install', installed()], ['configure', Boolean(s)], ['login', Boolean(signed)],
      ['cloudflare', names.includes('SECRET')], ['password', names.includes('SITE_PASSWORD_HASH')],
      ['keys', Boolean(e.R2_ACCESS_KEY_ID && e.R2_SECRET_ACCESS_KEY)], ['admin', Boolean(s?.AUD)],
    ];
    for (const [n, ok] of rows) say(`${ok ? 'done' : '----'}  ${n}`);
    const p = problems();
    if (p.length) say(p.join('\n'));
    const next = rows.find(([, ok]) => !ok)?.[0] || 'check';
    say(`Next: node setup.mjs ${next}`);
  },
};

async function storageError() {
  if (!installed()) return 'packages are not installed.';
  const e = readEnv();
  if (!e.R2_ACCESS_KEY_ID || !e.R2_SECRET_ACCESS_KEY) return 'not set. Run: node setup.mjs keys';
  const { S3Client, ListObjectsV2Command } = await import(pathToFileURL(path.join(HELPER, 'node_modules/@aws-sdk/client-s3/dist-cjs/index.js')));
  const s3 = new S3Client({ region: 'auto', endpoint: `https://${e.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, credentials: { accessKeyId: e.R2_ACCESS_KEY_ID, secretAccessKey: e.R2_SECRET_ACCESS_KEY } });
  try { await s3.send(new ListObjectsV2Command({ Bucket: e.R2_BUCKET, MaxKeys: 1 })); return null; } catch (x) { return x.message || x.name; }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const str = { type: 'string' };
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { title: str, host: str, email: str, bucket: str, name: str, account: str, adopt: { type: 'boolean' } } });
    const step = positionals[0] || 'status';
    if (!Object.hasOwn(steps, step)) stop(`Unknown step "${step}". Steps: ${Object.keys(steps).join(', ')}`);
    if (!['install', 'configure', 'status'].includes(step) && !installed()) stop('Run first: node setup.mjs install');
    await steps[step](values);
  } catch (e) {
    console.error(e instanceof Stop || e.code?.startsWith?.('ERR_PARSE') ? `\n${e.message}` : e);
    process.exitCode = 1;
  }
}
