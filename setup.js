/*
 * Vortex setup helper — installs/updates yt-dlp using the local Python.
 * FFmpeg is optional but needed for MP3 conversion and 4K audio merging.
 */
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function run(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', windowsHide: true });
  return r.status === 0;
}

function works(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true });
  return r.status === 0 && /Python 3/i.test(r.stdout || '');
}

const candidates = [];
if (process.platform === 'win32') {
  candidates.push(
    ['py', ['-3', '--version']],
    ['python', ['--version']],
    ['python3', ['--version']],
  );
  const base = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Python') : '';
  if (base && fs.existsSync(base)) {
    for (const dir of fs.readdirSync(base).reverse()) {
      const exe = path.join(base, dir, 'python.exe');
      if (fs.existsSync(exe)) candidates.push([exe, ['--version']]);
    }
  }
  for (const drive of ['C:', 'D:']) {
    for (const dir of ['Python314', 'Python313', 'Python312', 'Python311', 'Python310']) {
      const exe = `${drive}\\${dir}\\python.exe`;
      if (fs.existsSync(exe)) candidates.push([exe, ['--version']]);
    }
  }
} else {
  candidates.push(['python3', ['--version']], ['python', ['--version']]);
}

let python = null;
for (const [cmd, args] of candidates) {
  if (works(cmd, args)) { python = cmd; break; }
}

if (!python) {
  console.error('\nPython 3 not found. Install it from https://www.python.org/downloads/ then run: npm run setup');
  process.exit(1);
}

console.log(`\nUsing Python: ${python}`);
let ok = run(python, ['-m', 'pip', 'install', '--upgrade', '--user', 'yt-dlp']);
if (!ok) {
  console.log('\nRetrying without --user ...');
  ok = run(python, ['-m', 'pip', 'install', '--upgrade', 'yt-dlp']);
}
if (!ok) {
  console.error('\nCould not install yt-dlp automatically. Try manually:\n  python -m pip install -U yt-dlp');
  process.exit(1);
}

const scriptsQuery = spawnSync(python, ['-c', 'import sysconfig;print(sysconfig.get_path("scripts"))'], { encoding: 'utf8', windowsHide: true });
const scriptsDir = (scriptsQuery.stdout || '').trim();
const exeName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
const localExe = scriptsDir ? path.join(scriptsDir, exeName) : '';
const check = spawnSync(localExe && fs.existsSync(localExe) ? localExe : 'yt-dlp', ['--version'], { encoding: 'utf8', windowsHide: true });
if (check.status === 0) {
  console.log(`\nyt-dlp ready: ${(check.stdout || '').trim()}`);
} else if (!localExe || !fs.existsSync(localExe)) {
  console.log('\nyt-dlp installed, but its location could not be determined.');
} else {
  console.log('\nyt-dlp installed, but not on PATH in this shell.');
  console.log(`Server will find it automatically. Or add to PATH: ${scriptsDir}`);
  console.log(`Manual override:  set YTDLP_BIN=${localExe} && npm start`);
}

const ff = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8', windowsHide: true });
if (ff.status !== 0) {
  console.log('\nFFmpeg not found. For MP3 + 4K merged downloads install it:');
  console.log('  winget install Gyan.FFmpeg   (or grab a build from https://www.gyan.dev/ffmpeg/builds/)');
}
console.log('\nDone. Run: npm start  then open http://localhost:8090\n');
