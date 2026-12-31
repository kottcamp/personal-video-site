// Upload page that runs on the Mac: http://localhost:4321
// Picks a file with the normal Mac file dialog, converts it here, then uploads.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { openStore } from './lib/store.js';
import { addVideo } from './lib/add.js';
import { probe } from './lib/convert.js';

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4321);
const store = openStore();
const jobs = []; // { id, title, file, stage, fraction, error, record }
let busy = false;

// Keep the Mac awake while anything is converting or uploading.
let caffeinate = null;
function stayAwake(on) {
  if (on && !caffeinate) caffeinate = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
  if (!on && caffeinate) { caffeinate.kill(); caffeinate = null; }
}

async function next() {
  if (busy) return;
  const job = jobs.find((j) => j.stage === 'queued');
  if (!job) { stayAwake(false); return; }
  busy = true;
  stayAwake(true);
  try {
    job.record = await addVideo(store, job.opts, (s) => Object.assign(job, s));
    job.stage = 'done';
  } catch (e) {
    job.stage = 'failed';
    job.error = String(e.message || e).slice(0, 500);
  } finally {
    busy = false;
    next();
  }
}

const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};
const readBody = (req) => new Promise((resolve) => {
  let data = '';
  req.on('data', (c) => { data += c; });
  req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
});

const server = http.createServer(async (req, res) => {
  // Only this Mac's own browser may use it.
  const host = req.headers.host || '';
  if (!/^(localhost|127\.0\.0\.1):\d+$/.test(host)) return send(res, 403, { error: 'local only' });
  if (req.method === 'POST' && req.headers.origin && !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(req.headers.origin)) {
    return send(res, 403, { error: 'bad origin' });
  }

  if (req.method === 'GET' && req.url === '/') {
    return send(res, 200, fs.readFileSync(path.join(HERE, 'public/index.html'), 'utf8').replace('{{STORE}}', store.name), 'text/html; charset=utf-8');
  }
  if (req.method === 'GET' && req.url === '/api/jobs') {
    return send(res, 200, jobs.map(({ opts, ...j }) => j));
  }
  if (req.method === 'POST' && req.url === '/api/choose') {
    try {
      const { stdout } = await run('osascript', ['-e',
        'POSIX path of (choose file with prompt "Choose a video" of type {"public.movie"})']);
      const file = stdout.trim();
      const info = await probe(file);
      const base = path.basename(file).replace(/\.[^.]+$/, '');
      const yearMatch = base.match(/^(19|20)\d\d/);
      return send(res, 200, {
        file,
        name: path.basename(file),
        guessTitle: base.replace(/^(19|20)\d\d\s*[-_ ]\s*/, '').replace(/[_]+/g, ' '),
        guessYear: yearMatch ? yearMatch[0] : (info.created || '').slice(0, 4) || String(new Date().getFullYear()),
        guessDate: (info.created || '').slice(0, 10),
        duration: info.duration, width: info.width, height: info.height,
      });
    } catch {
      return send(res, 200, { cancelled: true });
    }
  }
  if (req.method === 'POST' && req.url === '/api/add') {
    const b = await readBody(req);
    if (!b.file || !fs.existsSync(b.file) || !b.title || !/^\d{4}$/.test(String(b.year))) {
      return send(res, 400, { error: 'Choose a file and give a title and year.' });
    }
    const job = {
      id: Date.now().toString(36), title: b.title, file: path.basename(b.file), stage: 'queued', fraction: 0,
      opts: { file: b.file, title: b.title, year: b.year, date: b.date || undefined, password: b.password || undefined, embed: Boolean(b.embed) },
    };
    jobs.unshift(job);
    next();
    return send(res, 200, { ok: true });
  }
  send(res, 404, { error: 'not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Upload helper ready: http://localhost:${PORT}  (saving to ${store.name})`);
});
