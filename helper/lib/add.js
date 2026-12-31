// Adds one video: convert on the Mac, upload to storage, then list it in the catalog.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { convert } from './convert.js';
import { putDir, updateCatalog } from './store.js';
import { hashPassword } from './password.js';

export const WORK_DIR = path.join(os.homedir(), 'PersonalVideosWork');

export function newId() {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  return Array.from(crypto.randomBytes(10), (b) => alphabet[b % alphabet.length]).join('');
}

// opts: { file, title, year, date?, password?, lockHash?, embed?, source? }
// onStatus({ stage: 'converting'|'uploading'|'saving'|'done', fraction })
export async function addVideo(store, opts, onStatus = () => {}) {
  const id = opts.id || newId();
  const { out, info, ladder } = await convertOnly(opts, onStatus);
  if (opts.convertOnly) return null;

  let total = 0;
  for (const f of await listFiles(out)) total += (await fs.stat(f)).size;
  let sent = 0;
  onStatus({ stage: 'uploading', fraction: 0, bytes: total });
  await putDir(store, out, `v/${id}`, (n) => {
    sent += n;
    onStatus({ stage: 'uploading', fraction: Math.min(1, sent / total), bytes: total });
  });

  onStatus({ stage: 'saving', fraction: 1 });
  const record = {
    id,
    title: opts.title,
    year: Number(opts.year),
    // Use the file's recording date only if it falls in the chosen year.
    date: opts.date || (info.created?.startsWith(String(opts.year)) ? info.created.slice(0, 10) : `${opts.year}-01-01`),
    duration: Math.round(info.duration * 10) / 10,
    width: info.width,
    height: info.height,
    sizes: ladder.map((r) => r.name),
    bytes: total,
    lock: opts.lockHash || (opts.password ? hashPassword(opts.password) : null),
    embed: Boolean(opts.embed),
    thumb: 0,
    added: new Date().toISOString(),
    source: opts.source || path.basename(opts.file),
  };
  await updateCatalog(store, (c) => { c.videos[id] = record; });
  // The converted copy is only a staging area; the upload is the real copy now.
  await fs.rm(out, { recursive: true, force: true });
  onStatus({ stage: 'done', fraction: 1 });
  return record;
}

// Converts into a work folder named after the source file, so a bulk run can
// convert ahead of time (e.g. before storage is ready) and upload later.
export async function convertOnly(opts, onStatus = () => {}) {
  const key = (opts.source || path.basename(opts.file)).replace(/[^a-zA-Z0-9._-]+/g, '_');
  const out = path.join(WORK_DIR, key);
  const marker = path.join(out, '.complete.json');
  try {
    const saved = JSON.parse(await fs.readFile(marker, 'utf8'));
    onStatus({ stage: 'converting', fraction: 1 });
    return { out, ...saved };
  } catch { /* not converted yet */ }
  onStatus({ stage: 'converting', fraction: 0 });
  const { info, ladder } = await convert(opts.file, out, {
    onProgress: (f) => onStatus({ stage: 'converting', fraction: f }),
  });
  await fs.writeFile(marker, JSON.stringify({ info, ladder }));
  return { out, info, ladder };
}

async function listFiles(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await listFiles(p)); else if (!e.name.startsWith('.')) out.push(p);
  }
  return out;
}
