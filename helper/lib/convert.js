// Converts one video file into an HLS ladder (several sizes, cut into ~4 s pieces)
// plus a default thumbnail. Uses the Mac's hardware encoder (VideoToolbox).
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';

const run = promisify(execFile);

// Short-side size -> video bitrate (kbps) for 16:9-ish content.
export const RUNGS = [
  { p: 2160, kbps: 14000 },
  { p: 1080, kbps: 5000 },
  { p: 720, kbps: 2800 },
  { p: 480, kbps: 1200 },
];
const AUDIO_KBPS = 160;
const SEGMENT_SECONDS = 4;

export async function probe(file) {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
  ], { maxBuffer: 16 * 1024 * 1024 });
  const info = JSON.parse(stdout);
  const v = info.streams.find((s) => s.codec_type === 'video');
  if (!v) throw new Error(`No video stream in ${file}`);
  const a = info.streams.find((s) => s.codec_type === 'audio');
  let w = v.width, h = v.height;
  // Display rotation in degrees, normalised to 0, 90, 180 or 270 (clockwise).
  const rawRot = Number(v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? -(v.tags?.rotate ?? 0));
  const rotation = (((-rawRot) % 360) + 360) % 360;
  if (rotation === 90 || rotation === 270) [w, h] = [h, w];
  const [fn, fd] = (v.avg_frame_rate || v.r_frame_rate || '30/1').split('/').map(Number);
  return {
    duration: Number(info.format.duration || v.duration || 0),
    width: w,
    height: h,
    fps: fd ? fn / fd : 30,
    hasAudio: Boolean(a),
    rotation,
    tenBit: /10|12/.test(v.pix_fmt || ''),
    hdr: ['arib-std-b67', 'smpte2084'].includes(v.color_transfer),
    created: info.format.tags?.creation_time || null,
  };
}

// Picks which sizes to make for a source, by its short side.
export function ladderFor(info) {
  const short = Math.min(info.width, info.height);
  const rungs = RUNGS.filter((r) => r.p <= short * 1.05);
  // Odd shapes (e.g. 3840x2026): also keep the source's own size as the top version.
  const even2 = short - (short % 2);
  if (rungs.length && even2 > rungs[0].p * 1.02) {
    rungs.unshift({ p: even2, kbps: Math.round(RUNGS[0].kbps * Math.min(1, even2 / RUNGS[0].p) ** 1.5) });
  }
  if (rungs.length === 0) {
    // Tiny source (e.g. 360p): one rung at its own size.
    rungs.push({ p: short - (short % 2), kbps: Math.max(500, Math.round(1200 * (short / 480) ** 2)) });
  }
  const landscape = info.width >= info.height;
  return rungs.map((r) => {
    const scale = r.p / short;
    const even = (n) => Math.max(2, Math.round(n / 2) * 2);
    const w = landscape ? even(info.width * scale) : r.p;
    const h = landscape ? r.p : even(info.height * scale);
    // Scale bitrate by pixel count relative to 16:9 at this size.
    const area = (w * h) / ((r.p * 16 / 9) * r.p);
    return { name: `${r.p}p`, w, h, kbps: Math.round(r.kbps * Math.min(1.3, Math.max(0.5, area))) };
  });
}

function hlsArgs(input, info, ladder, outDir) {
  const n = ladder.length;
  const args = ['-hide_banner', '-y', '-nostdin', '-loglevel', 'error', '-progress', 'pipe:1'];
  let chain;
  if (info.hdr) {
    // Let VideoToolbox map HDR (HLG/PQ) to normal SDR colour.
    args.push('-hwaccel', 'videotoolbox', '-hwaccel_output_format', 'videotoolbox_vld');
    args.push('-i', input);
    const splits = ladder.map((_, i) => `[s${i}]`).join('');
    chain = `[0:v]split=${n}${splits};` + ladder.map((r, i) =>
      `[s${i}]${vtToSdr(r.w, r.h, info.rotation, info.tenBit)}[v${i}]`,
    ).join(';');
  } else {
    // Hardware decode; frames come back to normal memory so auto-rotation still applies.
    args.push('-hwaccel', 'videotoolbox', '-i', input);
    const splits = ladder.map((_, i) => `[s${i}]`).join('');
    chain = `[0:v]format=yuv420p,split=${n}${splits};` + ladder.map((r, i) =>
      `[s${i}]scale=${r.w}:${r.h}:flags=lanczos,setsar=1[v${i}]`,
    ).join(';');
  }
  args.push('-filter_complex', chain);
  ladder.forEach((r, i) => {
    args.push('-map', `[v${i}]`,
      `-c:v:${i}`, 'h264_videotoolbox', `-b:v:${i}`, `${r.kbps}k`,
      `-maxrate:v:${i}`, `${Math.round(r.kbps * 1.6)}k`, `-bufsize:v:${i}`, `${r.kbps * 2}k`,
      `-profile:v:${i}`, 'high');
  });
  if (info.hasAudio) {
    args.push('-map', '0:a:0', '-c:a', 'aac', '-b:a', `${AUDIO_KBPS}k`, '-ac', '2', '-ar', '48000');
  }
  const gop = Math.max(1, Math.round(info.fps * 2));
  args.push(
    '-g', String(gop), '-force_key_frames', `expr:gte(t,n_forced*${SEGMENT_SECONDS / 2})`,
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-f', 'hls', '-hls_time', String(SEGMENT_SECONDS), '-hls_playlist_type', 'vod',
    // One file per size, addressed by byte ranges: few objects to upload and store.
    '-hls_segment_type', 'fmp4', '-hls_flags', 'independent_segments+single_file',
    '-hls_segment_filename', path.join(outDir, '%v', 'media.mp4'),
    '-master_pl_name', 'master.m3u8',
  );
  const streams = ladder.map((r, i) => `v:${i},name:${r.name}${info.hasAudio ? ',agroup:aud' : ''}`);
  if (info.hasAudio) streams.unshift('a:0,agroup:aud,name:audio,default:yes');
  args.push('-var_stream_map', streams.join(' '), path.join(outDir, '%v', 'index.m3u8'));
  return args;
}

// Converts `input` into `outDir`. onProgress(fraction 0..1) is called as it goes.
export async function convert(input, outDir, { onProgress = () => {} } = {}) {
  const info = await probe(input);
  const ladder = ladderFor(info);
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  for (const r of ladder) await fs.mkdir(path.join(outDir, r.name), { recursive: true });
  if (info.hasAudio) await fs.mkdir(path.join(outDir, 'audio'), { recursive: true });

  const args = hlsArgs(input, info, ladder, outDir);
  await new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stdout.on('data', (buf) => {
      const m = /out_time_us=(\d+)/.exec(buf.toString());
      if (m && info.duration) onProgress(Math.min(1, Number(m[1]) / 1e6 / info.duration));
    });
    p.stderr.on('data', (b) => { err += b; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed (${code}): ${err.slice(-2000)}`))));
  });

  await makeThumbnail(input, path.join(outDir, 'thumb.jpg'), info.duration * 0.1, info);
  onProgress(1);
  return { info, ladder };
}

// HDR -> SDR on the GPU. The hardware path skips auto-rotation, so rotate after.
function vtToSdr(w, h, rotation, tenBit = true) {
  const sideways = rotation === 90 || rotation === 270;
  const [sw, sh] = sideways ? [h, w] : [w, h];
  const turn = { 90: ',transpose=clock', 180: ',hflip,vflip', 270: ',transpose=cclock' }[rotation] || '';
  return `scale_vt=w=${sw}:h=${sh}:color_matrix=bt709:color_primaries=bt709:color_transfer=bt709,`
    + `hwdownload,format=${tenBit ? "p010le" : "nv12"},format=yuv420p${turn},setsar=1`;
}

export async function makeThumbnail(input, outFile, atSeconds, info) {
  const tw = 640;
  const th = info ? Math.round((tw * info.height) / info.width / 2) * 2 : -2;
  const vf = info?.hdr ? vtToSdr(tw, th, info.rotation, info.tenBit) : `scale=${tw}:${th}`;
  const pre = info?.hdr ? ['-hwaccel', 'videotoolbox', '-hwaccel_output_format', 'videotoolbox_vld'] : [];
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...pre,
    '-ss', String(Math.max(0, atSeconds)), '-i', input, '-frames:v', '1', '-vf', vf, '-q:v', '3', outFile]);
}
