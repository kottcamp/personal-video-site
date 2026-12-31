// Bulk move: node bulk.js manifest.json
// The manifest is a list of { file, title, year, date?, password?, embed?, source }.
// Safe to stop and start again: videos whose `source` is already in the catalog are skipped.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { openStore } from './lib/store.js';
import { addVideo, WORK_DIR } from './lib/add.js';

// --reverse works through the list from the other end, so two runs can share the work.
const reverse = process.argv.includes('--reverse');

// A per-video lock so two runs never convert the same video at once.
function takeLock(source) {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  const file = path.join(WORK_DIR, source.replace(/[^a-zA-Z0-9._-]+/g, '_') + '.lock');
  try {
    const pid = Number(fs.readFileSync(file, 'utf8'));
    try { process.kill(pid, 0); return null; } catch { /* stale lock */ }
  } catch { /* no lock */ }
  fs.writeFileSync(file, String(process.pid));
  return () => fs.unlinkSync(file);
}

const args = process.argv.slice(2);
const convertOnly = args.includes('--convert-only');
const manifestPath = args.find((a) => !a.startsWith('--'));
const logSuffix = args.includes('--reverse') ? '-reverse' : '';
if (!manifestPath) { console.error('Usage: node bulk.js manifest.json [--convert-only]'); process.exit(1); }
const items = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const store = convertOnly ? null : openStore();
spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).unref();

const { data } = store ? await store.getJSON('catalog.json') : { data: null };
const done = new Set(Object.values(data?.videos || {}).map((v) => v.source));
const todo = items.filter((it) => !done.has(it.source));
if (reverse) todo.reverse();
console.log(`${items.length} in manifest, ${items.length - todo.length} already on the site, ${todo.length} to go.`);

const log = fs.createWriteStream(manifestPath.replace(/\.json$/, '') + logSuffix + '.log', { flags: 'a' });
let ok = 0, failed = 0;
for (const [i, it] of todo.entries()) {
  const t0 = Date.now();
  process.stdout.write(`[${i + 1}/${todo.length}] ${it.year} ${it.title} ... `);
  // Another run may have finished it meanwhile.
  if (store) {
    const { data: now } = await store.getJSON('catalog.json');
    if (Object.values(now?.videos || {}).some((v) => v.source === it.source)) { console.log('already done'); continue; }
  }
  const release = takeLock(it.source);
  if (!release) { console.log('another run has it'); continue; }
  try {
    if (!fs.existsSync(it.file)) throw new Error(`file not found: ${it.file}`);
    const rec = await addVideo(store, { ...it, convertOnly });
    ok++;
    const secs = Math.round((Date.now() - t0) / 1000);
    const msg = rec ? `ok ${rec.id} ${(rec.bytes / 1e9).toFixed(2)} GB in ${secs} s` : `converted in ${secs} s`;
    console.log(msg);
    log.write(`${new Date().toISOString()}\t${it.source}\t${msg}\n`);
  } catch (e) {
    failed++;
    console.log(`FAILED: ${e.message.split('\n')[0]}`);
    log.write(`${new Date().toISOString()}\t${it.source}\tFAILED\t${e.message.replace(/\s+/g, ' ').slice(0, 500)}\n`);
  } finally {
    release();
  }
}
console.log(`Finished: ${ok} added, ${failed} failed.`);
