// Where converted videos go: Cloudflare R2 (through its S3-compatible API),
// or the local test copy of R2 that `wrangler dev` uses.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER_DIR = path.resolve(HERE, '../../worker');

export function loadEnv() {
  const file = path.resolve(HERE, '../.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const TYPES = { '.m3u8': 'application/vnd.apple.mpegurl', '.mp4': 'video/mp4', '.jpg': 'image/jpeg', '.json': 'application/json' };
const typeOf = (key) => TYPES[path.extname(key)] || 'application/octet-stream';

class R2Store {
  constructor() {
    const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = process.env;
    if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
      throw new Error('R2 keys missing: copy helper/.env.example to helper/.env and fill it in.');
    }
    this.bucket = process.env.R2_BUCKET || 'personal-videos';
    this.s3 = new S3Client({
      region: 'auto',
      endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    });
    this.name = `R2 bucket ${this.bucket}`;
  }
  async putFile(key, file, onBytes) {
    const up = new Upload({
      client: this.s3,
      params: { Bucket: this.bucket, Key: key, Body: fs.createReadStream(file), ContentType: typeOf(key) },
      queueSize: 6,
      partSize: 64 * 1024 * 1024,
    });
    let last = 0;
    up.on('httpUploadProgress', (p) => { if (onBytes && p.loaded) { onBytes(p.loaded - last); last = p.loaded; } });
    await up.done();
  }
  async getJSON(key) {
    try {
      const res = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return { data: JSON.parse(await res.Body.transformToString()), etag: res.ETag };
    } catch (e) {
      if (e.name === 'NoSuchKey' || e.$metadata?.httpStatusCode === 404) return { data: null, etag: null };
      throw e;
    }
  }
  async putJSON(key, data, etag) {
    // Conditional write so two writers can't silently overwrite each other.
    await this.s3.send(new PutObjectCommand({
      Bucket: this.bucket, Key: key, Body: JSON.stringify(data), ContentType: 'application/json',
      ...(etag ? { IfMatch: etag } : { IfNoneMatch: '*' }),
    }));
  }
}

// Uses `wrangler r2 object put --local` so tests need no Cloudflare account.
// With remote=true it writes to real R2 through the Wrangler sign-in (files up to ~300 MB).
class LocalStore {
  constructor(remote = false) {
    this.bucket = process.env.R2_BUCKET || 'personal-videos';
    this.remote = remote;
    this.name = remote ? 'R2 (via Wrangler)' : 'local test storage';
  }
  async wrangler(args) {
    return run('npx', ['wrangler', 'r2', 'object', ...args, this.remote ? '--remote' : '--local'], { cwd: WORKER_DIR, maxBuffer: 64 * 1024 * 1024 });
  }
  async putFile(key, file, onBytes) {
    await this.wrangler(['put', `${this.bucket}/${key}`, '--file', file, '--content-type', typeOf(key)]);
    onBytes?.(fs.statSync(file).size);
  }
  async getJSON(key) {
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fv-')), 'c.json');
    try {
      await this.wrangler(['get', `${this.bucket}/${key}`, '--file', tmp]);
      return { data: JSON.parse(fs.readFileSync(tmp, 'utf8')), etag: null };
    } catch { return { data: null, etag: null }; }
  }
  async putJSON(key, data) {
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fv-')), 'c.json');
    fs.writeFileSync(tmp, JSON.stringify(data));
    await this.putFile(key, tmp);
  }
}

export function openStore() {
  loadEnv();
  if (process.env.STORE === 'local') return new LocalStore(false);
  if (process.env.STORE === 'wrangler') return new LocalStore(true);
  return new R2Store();
}

// Uploads every file under dir to prefix/, calling onBytes as data goes up.
export async function putDir(store, dir, prefix, onBytes, concurrency = 4) {
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (!e.name.startsWith('.')) files.push(p);
    }
  };
  walk(dir);
  // Big files first so the slowest uploads start early.
  files.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
  let i = 0;
  const worker = async () => {
    while (i < files.length) {
      const f = files[i++];
      const key = `${prefix}/${path.relative(dir, f).split(path.sep).join('/')}`;
      for (let attempt = 1; ; attempt++) {
        try { await store.putFile(key, f, onBytes); break; } catch (e) {
          if (attempt >= 4) throw e;
          await new Promise((r) => setTimeout(r, 2000 * attempt));
        }
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return files.reduce((s, f) => s + fs.statSync(f).size, 0);
}

export async function updateCatalog(store, change) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, etag } = await store.getJSON('catalog.json');
    const catalog = data || { videos: {} };
    const result = await change(catalog);
    try {
      await store.putJSON('catalog.json', catalog, etag);
      return result;
    } catch (e) {
      if (e.$metadata?.httpStatusCode === 412) continue; // someone else wrote; retry
      throw e;
    }
  }
  throw new Error('Catalog stayed busy; try again.');
}
