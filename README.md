# Vortex — YouTube / Instagram / Pinterest → MP4 / MP3 (up to 4K)

A polished, animated downloader website with a **real zero-dependency Node backend**.
Pick the platform (YouTube, Instagram or Pinterest), paste a link, and download.
Downloads are performed locally by `yt-dlp`; MP3 conversion and 4K audio merging use `ffmpeg`.

```
yt-downloader/
├── server.js          # Node HTTP server: static files + JSON API + download jobs
├── setup.js           # installs/updates yt-dlp with your local Python
├── public/
│   ├── index.html     # UI structure
│   ├── styles.css     # glassmorphism, gradients, animations, responsive layout
│   └── app.js         # analyze, format picker, live progress, confetti, history
└── downloads/         # finished files (auto-created, served only via /api/file/:id)
```

## Quick start

```bash
cd yt-downloader
npm run setup        # installs / updates yt-dlp using Python 3
npm start
```

Open **http://localhost:8090**.

> FFmpeg is needed for **MP3** and for merging **video-only 4K** formats.
> Install it with `winget install Gyan.FFmpeg` (Windows) or your package manager,
> then restart the server. Progressive MP4 formats marked *"video + audio"* work without FFmpeg.

## Manual setup

```bash
python -m pip install -U yt-dlp
# make sure yt-dlp is on your PATH, or set YTDLP_BIN to its full path
node server.js
```

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8090` | Server port |
| `YTDLP_BIN` | `yt-dlp` | Full path to yt-dlp executable |
| `FFMPEG_BIN` | `ffmpeg` | Full path to ffmpeg executable |
| `YTDLP_COOKIES` | — | Netscape cookies file for age/region restricted videos |
| `YTDLP_ARGS` | — | Extra args passed to every yt-dlp call |
| `DOWNLOAD_DIR` | `./downloads` | Where finished files are written |

Example with custom paths (Windows PowerShell):

```powershell
$env:YTDLP_BIN="C:\Users\you\AppData\Roaming\Python\Python314\Scripts\yt-dlp.exe"
$env:FFMPEG_BIN="C:\ffmpeg\bin\ffmpeg.exe"
npm start
```

## API

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/health` | liveness + uptime |
| `GET` | `/api/tools` | yt-dlp / ffmpeg availability |
| `POST` | `/api/formats` | `{url, platform?}` → metadata + curated MP4/audio formats |
| `POST` | `/api/download` | `{url, platform?, format, title?}` → `{id}` job |

Supported platforms: `youtube` (`youtube.com`, `youtu.be`), `instagram` (`instagram.com` posts/reels), `pinterest` (`pinterest.com` video pins). The platform is auto-detected from the URL if omitted.
| `GET` | `/api/job/:id` | live status, percent, speed, ETA |
| `GET` | `/api/file/:id` | streams the completed file as an attachment |

Jobs and files are automatically cleaned up after 30 minutes.

## Features

- MP4 from 144p → **2160p (4K)**, best stream per resolution, FPS shown
- MP3 320 kbps extraction or original M4A
- Live progress ring, bar, speed and ETA
- Animated gradient backdrop, glass cards, shimmer buttons, confetti on success
- Dark/light theme toggle, recent downloads (localStorage), mobile layout
- Handles `youtube.com/watch`, `youtu.be`, shorts, live, Instagram posts/reels and Pinterest video pins
- Platform switcher with auto-detection when you paste a link

## Troubleshooting

- **"Setup needed" badge** — yt-dlp isn't on PATH. Run `npm run setup`, or set `YTDLP_BIN`.
- **"Sign in to confirm you're not a bot" / Instagram login wall** — the site is rate-limiting your IP.
  Export your browser cookies in Netscape format and set `YTDLP_COOKIES=path\to\cookies.txt` before starting the server.
  Instagram private accounts and login-only reels need this too.
- **MP3 / merge fails** — FFmpeg missing. Install it and restart.
- **No 4K in list** — that video may not offer 2160p, or the account/IP is restricted.

## Legal note

For personal, fair-use downloading of content you have rights to. Respect creators and
YouTube's Terms of Service; don't re-upload or distribute material that isn't yours.
