/*
 * Vortex — animated YouTube downloader
 * Real, zero-dependency Node backend. Downloads are performed by yt-dlp
 * (and ffmpeg for MP3 / merging video-only 4K formats).
 *
 * Run:  node server.js        (then open http://localhost:8090)
 * Env:  PORT, YTDLP_BIN, FFMPEG_BIN, YTDLP_COOKIES, YTDLP_ARGS, DOWNLOAD_DIR
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DOWNLOAD_DIR = process.env.DOWNLOAD_DIR
  ? path.resolve(process.env.DOWNLOAD_DIR)
  : path.join(ROOT, 'downloads');
const PORT = Number(process.env.PORT) || 8090;
const MAX_BODY = 32 * 1024;

/* Find tools even when pip installed them outside PATH (common on Windows). */
function findBinary(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [];
  if (process.platform === 'win32' && process.env.APPDATA) {
    const pyRoot = path.join(process.env.APPDATA, 'Python');
    if (fs.existsSync(pyRoot)) {
      for (const dir of fs.readdirSync(pyRoot)) {
        candidates.push(path.join(pyRoot, dir, 'Scripts', exe));
      }
    }
  }
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, '.local', 'bin', exe));
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Python', 'Scripts', exe));
  }
  return candidates.find((p) => fs.existsSync(p)) || null;
}

const YTDLP_BIN = process.env.YTDLP_BIN || findBinary('yt-dlp') || 'yt-dlp';
const FFMPEG_BIN = process.env.FFMPEG_BIN || findBinary('ffmpeg') || 'ffmpeg';

fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });

const jobs = new Map();
const startedAt = Date.now();
const tools = { ytdlp: false, ffmpeg: false, ytdlpVersion: null, checked: false };

const URL_PATTERNS = {
  youtube: /^(https?:\/\/)?(www\.)?(youtube\.com\/|m\.youtube\.com\/|youtu\.be\/)/i,
  instagram: /^(https?:\/\/)?(www\.)?(instagram\.com\/|m\.instagram\.com\/)/i,
  pinterest: /^(https?:\/\/)?(www\.)?(pinterest\.com\/|pinimg\.com\/)/i,
};
const ALL_URL_RE = new RegExp(Object.values(URL_PATTERNS).map((r) => `(${r.source})`).join('|'), 'i');

function log(level, message, extra) {
  const stamp = new Date().toISOString();
  const suffix = extra ? ' ' + JSON.stringify(extra) : '';
  console.log(`[${stamp}] [${level}] ${message}${suffix}`);
}

function sendJSON(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function runVersion(bin, args) {
  return new Promise((resolve) => {
    let proc;
    try {
      proc = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (_) {
      resolve({ ok: false });
      return;
    }
    let out = '';
    proc.stdout.on('data', (d) => { out += d.toString(); });
    proc.stderr.on('data', (d) => { out += d.toString(); });
    const timer = setTimeout(() => { try { proc.kill(); } catch (_) {} }, 25000);
    proc.on('error', () => { clearTimeout(timer); resolve({ ok: false }); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, version: out.trim().split('\n')[0] || null });
    });
  });
}

async function checkTools() {
  if (tools.checked) return tools;
  const [y, f] = await Promise.all([
    runVersion(YTDLP_BIN, ['--version']),
    runVersion(FFMPEG_BIN, ['-version']),
  ]);
  tools.ytdlp = y.ok;
  tools.ytdlpVersion = y.version;
  tools.ffmpeg = f.ok;
  tools.checked = true;
  log('info', 'Tool check', { ytDlp: tools.ytdlp, ffmpeg: tools.ffmpeg, ytDlpBin: YTDLP_BIN, ffmpegBin: FFMPEG_BIN });
  return tools;
}

function ytdlpArgs(extra) {
  const args = ['--no-warnings', '--no-playlist'];
  if (process.env.YTDLP_COOKIES) args.push('--cookies', process.env.YTDLP_COOKIES);
  if (process.env.YTDLP_ARGS) args.push(...process.env.YTDLP_ARGS.split(/\s+/).filter(Boolean));
  return args.concat(extra);
}

function spawnYtdlp(args) {
  return spawn(YTDLP_BIN, ytdlpArgs(args), {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: ROOT,
  });
}

function validateUrl(url, platform) {
  if (typeof url !== 'string') return null;
  const clean = url.trim();
  const pattern = URL_PATTERNS[platform] || ALL_URL_RE;
  return pattern.test(clean) ? clean : null;
}

function detectPlatform(url) {
  for (const [name, pattern] of Object.entries(URL_PATTERNS)) {
    if (pattern.test(url)) return name;
  }
  return 'youtube';
}

function humanSize(bytes) {
  if (!bytes || bytes < 0) return '~';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

function sanitizeName(name) {
  return String(name || 'vortex-download')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90) || 'vortex-download';
}

/* ---------- /api/formats ---------- */

function getFormats(url) {
  return new Promise((resolve, reject) => {
    const proc = spawnYtdlp(['--dump-single-json', url]);
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { try { proc.kill(); } catch (_) {} }, 60000);

    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    proc.on('error', (err) => { clearTimeout(timer); reject(err); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const msg = (stderr.match(/ERROR:[^\r\n]+/g) || []).pop()
          || stderr.trim().split('\n').pop()
          || 'Could not read this video (yt-dlp exited ' + code + ')';
        reject(new Error(msg.replace(/^ERROR:\s*/i, '').slice(0, 400)));
        return;
      }
      let info;
      try { info = JSON.parse(stdout); }
      catch (_) { reject(new Error('yt-dlp returned unreadable metadata')); return; }
      resolve(buildFormatList(info));
    });
  });
}

function buildFormatList(info) {
  const all = Array.isArray(info.formats) ? info.formats : [];
  const videoMap = new Map();

  for (const f of all) {
    if (!f.url || !f.vcodec || f.vcodec === 'none') continue;
    const h = Number(f.height) || 0;
    if (h < 144 || h > 2160) continue;
    const fps = Number(f.fps) || 30;
    const ext = String(f.ext || 'mp4').toLowerCase();
    const hasAudio = Boolean(f.acodec && f.acodec !== 'none');
    const label = `${h}p${fps > 30 ? fps : ''}`;
    const score =
      (hasAudio ? 1000000 : 0) +
      (ext === 'mp4' ? 500000 : 0) +
      (Number(f.tbr) || 0) +
      (Number(f.filesize || f.filesize_approx) || 0) / 1e9;

    const prev = videoMap.get(label);
    if (!prev || score > prev._score) {
      videoMap.set(label, {
        id: String(f.format_id),
        label,
        sublabel: `${ext.toUpperCase()} · ${hasAudio ? 'video + audio' : `video only · + audio ${tools.ffmpeg ? 'merged' : 'needs FFmpeg'}`}`,
        ext: ext === 'webm' && tools.ffmpeg ? 'mp4' : ext,
        sourceExt: ext,
        fps,
        height: h,
        size: humanSize(Number(f.filesize || f.filesize_approx) || 0),
        bytes: Number(f.filesize || f.filesize_approx) || 0,
        hasAudio,
        needsFfmpeg: !hasAudio || ext !== 'mp4',
        hdr: /hdr|10bit/i.test(String(f.format_note || '')),
        _score: score,
      });
    }
  }

  const video = [...videoMap.values()]
    .sort((a, b) => b.height - a.height || b.fps - a.fps)
    .map(({ _score, ...rest }) => rest);

  // Best standalone audio stream
  let bestAudio = null;
  let bestScore = -1;
  for (const f of all) {
    if (!f.url || !f.acodec || f.acodec === 'none') continue;
    if (f.vcodec && f.vcodec !== 'none') continue;
    const ext = String(f.ext || 'm4a').toLowerCase();
    const score = (ext === 'm4a' ? 100000 : 0) + (Number(f.abr) || 0) * 10 + (ext === 'mp3' ? 1 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestAudio = f;
    }
  }

  const audio = [];
  if (bestAudio) {
    audio.push({
      id: String(bestAudio.format_id),
      label: 'MP3 · 320 kbps',
      sublabel: `from ${String(bestAudio.ext || 'audio').toUpperCase()} · highest quality${tools.ffmpeg ? '' : ' · needs FFmpeg'}`,
      ext: 'mp3',
      kind: 'mp3',
      size: humanSize(Number(bestAudio.filesize || bestAudio.filesize_approx) || 0),
      needsFfmpeg: !tools.ffmpeg,
    });
    audio.push({
      id: String(bestAudio.format_id),
      label: `${String(bestAudio.ext || 'M4A').toUpperCase()} · original`,
      sublabel: `best audio stream · ~${Math.round(Number(bestAudio.abr) || 128)} kbps · no conversion`,
      ext: String(bestAudio.ext || 'm4a'),
      kind: 'm4a',
      size: humanSize(Number(bestAudio.filesize || bestAudio.filesize_approx) || 0),
      needsFfmpeg: false,
    });
  }

  return {
    video: {
      id: info.id,
      title: info.title || 'Untitled video',
      channel: info.channel || info.uploader || 'Unknown channel',
      duration: Number(info.duration) || 0,
      thumbnail: info.thumbnail || '',
      views: Number(info.view_count) || 0,
    },
    formats: { video, audio },
    tools: { ytdlp: tools.ytdlp, ffmpeg: tools.ffmpeg },
  };
}

/* ---------- /api/download (jobs) ---------- */

function startDownload(url, format, title) {
  const jobId = crypto.randomBytes(8).toString('hex');
  const job = {
    id: jobId,
    status: 'queued',
    pct: 0,
    speed: '',
    eta: '',
    title: sanitizeName(title || 'Your download'),
    formatLabel: format.label || 'Download',
    error: null,
    file: null,
    createdAt: Date.now(),
    proc: null,
  };
  jobs.set(jobId, job);

  const kind = format.kind || 'video';
  const base = path.join(DOWNLOAD_DIR, jobId);
  const common = ['--no-warnings', '--no-playlist', '--newline', '--progress',
    '--progress-template', 'download:[VORTEX] %(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s'];

  let args;
  if (kind === 'mp3') {
    args = common.concat(['-f', 'bestaudio/best', '-x', '--audio-format', 'mp3',
      '--audio-quality', '0', '-o', `${base}.%(ext)s`, url]);
  } else if (kind === 'm4a') {
    args = common.concat(['-f', format.id || 'bestaudio/best', '-o', `${base}.%(ext)s`, url]);
  } else {
    const selector = format.hasAudio ? String(format.id) : `${format.id}+bestaudio/best`;
    args = common.concat(['-f', selector, '--merge-output-format', 'mp4',
      '-o', `${base}.%(ext)s`, url]);
  }

  const proc = spawnYtdlp(args);
  job.proc = proc;
  job.status = 'downloading';
  log('info', 'Download started', { job: jobId, kind, format: format.label });

  let stderr = '';
  let doingPostProcess = false;

  proc.stdout.on('data', (chunk) => {
    const lines = chunk.toString().split(/\r?\n/);
    for (const line of lines) {
      const clean = line.trim();
      if (clean.includes('[VORTEX]')) {
        const parts = clean.split('[VORTEX]')[1].split('|').map((s) => s.trim());
        const got = numberOrZero(parts[0]);
        const total = numberOrZero(parts[1]);
        const estimate = numberOrZero(parts[2]);
        const speed = numberOrZero(parts[3]);
        if (total > 0) job.pct = Math.min(99, (got / total) * 100);
        else if (estimate > 0) job.pct = Math.min(99, (got / estimate) * 100);
        job.speed = speed > 0 ? formatSpeed(speed) : '';
        job.eta = isUsable(parts[4]) ? formatEta(parts[4]) : '';
      } else {
        const m = clean.match(/^\[download\]\s+([\d.]+)%/);
        if (m) job.pct = Math.min(99, parseFloat(m[1]));
        if (/ExtractAudio|PostProcessing|Merging/.test(clean)) {
          doingPostProcess = true;
          job.status = 'processing';
          job.pct = 99;
          job.speed = '';
          job.eta = 'finishing up';
        }
        const dest = clean.match(/Destination:\s*(.+)$/);
        if (dest && doingPostProcess) job.title = path.basename(dest[1]);
      }
    }
  });

  proc.stderr.on('data', (d) => {
    stderr += d.toString();
    if (stderr.length > 8000) stderr = stderr.slice(-8000);
  });

  proc.on('error', (err) => {
    job.status = 'error';
    job.error = err.message || 'Could not start download';
    log('error', 'Download process error', { job: jobId, error: job.error });
  });

  proc.on('close', (code) => {
    if (job.status === 'error') return;
    if (code !== 0) {
      job.status = 'error';
      const msg = (stderr.match(/ERROR:[^\r\n]+/g) || []).pop()
        || stderr.trim().split('\n').pop()
        || `yt-dlp exited with code ${code}`;
      job.error = msg.replace(/^ERROR:\s*/i, '').slice(0, 400);
      log('error', 'Download failed', { job: jobId, error: job.error });
      return;
    }
    const files = fs.readdirSync(DOWNLOAD_DIR)
      .filter((name) => name.startsWith(jobId + '.'))
      .map((name) => path.join(DOWNLOAD_DIR, name))
      .filter((p) => fs.statSync(p).size > 0);
    if (!files.length) {
      job.status = 'error';
      job.error = 'Download finished but no file was produced. Try another format.';
      return;
    }
    const file = files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    job.file = path.basename(file);
    job.size = fs.statSync(file).size;
    job.pct = 100;
    job.speed = '';
    job.eta = '';
    job.status = 'done';
    setTimeout(() => purgeJob(jobId), 30 * 60 * 1000).unref?.();
    log('info', 'Download complete', { job: jobId, file: job.file, bytes: job.size });
  });

  return jobId;
}

function numberOrZero(value) {
  const n = parseFloat(String(value || ''));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function isUsable(value) {
  return Boolean(value) && !/^(NA|None|unknown)$/i.test(value);
}

function formatSpeed(bytesPerSecond) {
  if (bytesPerSecond >= 1024 * 1024) return `${(bytesPerSecond / 1024 / 1024).toFixed(1)} MB/s`;
  if (bytesPerSecond >= 1024) return `${(bytesPerSecond / 1024).toFixed(0)} KB/s`;
  return `${Math.round(bytesPerSecond)} B/s`;
}

function formatEta(value) {
  const s = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Math.ceil(Number(s));
    return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
  }
  return s;
}

function purgeJob(id) {
  const job = jobs.get(id);
  if (!job) return;
  if (job.file) {
    try { fs.unlinkSync(path.join(DOWNLOAD_DIR, job.file)); } catch (_) {}
  }
  jobs.delete(id);
}

function publicJob(job) {
  return {
    id: job.id,
    status: job.status,
    pct: Math.round(job.pct || 0),
    speed: job.speed || '',
    eta: job.eta || '',
    title: job.title,
    formatLabel: job.formatLabel,
    error: job.error,
    file: job.file,
    displayName: job.file ? sanitizeName(job.title) + path.extname(job.file) : null,
    size: job.size || 0,
  };
}

/* ---------- static files ---------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.resolve(PUBLIC_DIR, '.' + rel);
  if (!full.startsWith(PUBLIC_DIR + path.sep) && full !== PUBLIC_DIR) {
    sendJSON(res, 403, { ok: false, error: 'Forbidden' });
    return;
  }
  fs.stat(full, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 — not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(full).pipe(res);
  });
}

/* ---------- router ---------- */

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  try {
    if (req.method === 'GET' && pathname === '/api/health') {
      sendJSON(res, 200, { ok: true, uptime: Math.floor((Date.now() - startedAt) / 1000), jobs: jobs.size });
      return;
    }
    if (req.method === 'GET' && pathname === '/api/tools') {
      await checkTools();
      sendJSON(res, 200, { ok: true, tools });
      return;
    }
    if (req.method === 'POST' && pathname === '/api/formats') {
      await checkTools();
      if (!tools.ytdlp) {
        sendJSON(res, 503, { ok: false, error: 'yt-dlp is not installed. Run: npm run setup' });
        return;
      }
      const body = await readBody(req);
      const url = validateUrl(body.url, body.platform);
      if (!url) {
        sendJSON(res, 400, { ok: false, error: `Please paste a valid ${body.platform || 'YouTube / Instagram / Pinterest'} link.` });
        return;
      }
      const platform = detectPlatform(url);
      log('info', 'Analyzing link', { platform });
      const data = await getFormats(url);
      sendJSON(res, 200, { ok: true, platform, ...data });
      return;
    }
    if (req.method === 'POST' && pathname === '/api/download') {
      await checkTools();
      if (!tools.ytdlp) {
        sendJSON(res, 503, { ok: false, error: 'yt-dlp is not installed. Run: npm run setup' });
        return;
      }
      const body = await readBody(req);
      const url = validateUrl(body.url, body.platform);
      if (!url || !body.format || !body.format.id) {
        sendJSON(res, 400, { ok: false, error: 'Missing or invalid download request.' });
        return;
      }
      if ((body.format.kind === 'mp3' || body.format.needsFfmpeg) && !tools.ffmpeg) {
        sendJSON(res, 400, { ok: false, error: 'This format needs FFmpeg. Install FFmpeg (see README) or pick an MP4 option marked "video + audio".' });
        return;
      }
      const jobId = startDownload(url, body.format, body.title);
      sendJSON(res, 200, { ok: true, id: jobId });
      return;
    }
    if (req.method === 'GET' && /^\/api\/job\/[a-f0-9]{16}$/.test(pathname)) {
      const job = jobs.get(pathname.split('/').pop());
      if (!job) { sendJSON(res, 404, { ok: false, error: 'Job not found' }); return; }
      sendJSON(res, 200, { ok: true, job: publicJob(job) });
      return;
    }
    if (req.method === 'GET' && /^\/api\/file\/[a-f0-9]{16}$/.test(pathname)) {
      const job = jobs.get(pathname.split('/').pop());
      if (!job || job.status !== 'done' || !job.file) {
        sendJSON(res, 404, { ok: false, error: 'File not ready' });
        return;
      }
      const full = path.resolve(DOWNLOAD_DIR, job.file);
      if (!full.startsWith(DOWNLOAD_DIR + path.sep) || !fs.existsSync(full)) {
        sendJSON(res, 404, { ok: false, error: 'File not found' });
        return;
      }
      const ext = path.extname(full).toLowerCase();
      const type = ext === '.mp3' ? 'audio/mpeg'
        : ext === '.m4a' ? 'audio/mp4'
          : ext === '.webm' ? 'video/webm' : 'video/mp4';
      const safeName = sanitizeName(job.title.replace(/\.[^.]+$/, '')) + ext;
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': fs.statSync(full).size,
        'Content-Disposition': `attachment; filename="${safeName}"`,
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(full).pipe(res);
      log('info', 'File served', { job: job.id, name: safeName });
      return;
    }
    if (req.method === 'GET' && pathname.startsWith('/api/')) {
      sendJSON(res, 404, { ok: false, error: 'Unknown API endpoint' });
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, pathname);
      return;
    }
    sendJSON(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    log('error', 'Request failed', { path: pathname, error: err.message });
    if (!res.headersSent) sendJSON(res, 500, { ok: false, error: err.message || 'Server error' });
    else res.end();
  }
});

function cleanupDownloads() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const name of fs.readdirSync(DOWNLOAD_DIR)) {
    const file = path.join(DOWNLOAD_DIR, name);
    try { if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file); }
    catch (_) {}
  }
}

server.listen(PORT, () => {
  log('info', `Vortex running at http://localhost:${PORT}`);
  cleanupDownloads();
  setInterval(cleanupDownloads, 10 * 60 * 1000).unref();
  checkTools();
});

process.on('SIGINT', () => {
  for (const job of jobs.values()) {
    try { job.proc?.kill(); } catch (_) {}
  }
  server.close(() => process.exit(0));
});
