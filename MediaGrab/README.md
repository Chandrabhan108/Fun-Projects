# MediaGrab

A Windows desktop app for saving videos, reels, shorts, stories, photos, carousels and audio from
YouTube, Instagram, TikTok, X, Facebook, Reddit, Pinterest, SoundCloud, Vimeo and ~1,800 other sites.

## Start

| | |
|---|---|
| Run from source | double-click `run.bat` (first run calls `setup.bat` automatically) |
| Standalone app | `dist\MediaGrab\MediaGrab.exe`. Copy the whole `dist\MediaGrab` folder anywhere. |
| Rebuild the .exe | `build.bat` (also pulls the newest download engines) |

## Use

1. Paste one or more links (one per line), or switch on **Grab links I copy automatically**.
2. Pick a format and press **Download** (Ctrl+Enter).
3. Each row shows live speed, progress, size and time left. Pause, resume, retry, cancel or open the file from the row.

**Formats:** Auto (best), MP4 at Best/4K/1440p/1080p/720p/480p/360p, MKV, WEBM, MP3 at 320/192/128 kbps
(with cover art), M4A, OPUS, FLAC, WAV, images as original/JPG/PNG, and thumbnails.

**Settings** (Ctrl+,) open in a side panel. Every change is saved the moment you make it; there is no Save button.

**Shortcuts:** Ctrl+Enter download, F5 refresh, Ctrl+, settings, Esc closes settings.

**Refresh (F5):** use it when something is stuck or lagging. It restarts stalled downloads, re-initialises
ffmpeg and the engine, and clears the extractor cache. Your queue stays. For a full restart, use
Settings → Restart app.

## Stories, private posts, "login required" errors

Instagram stories and private or age-restricted content need your login. In **Settings → Logged-in content**,
pick the browser you're logged in with. Firefox is the most reliable. Chrome and Edge encrypt their cookies,
so close them fully first, or export a `cookies.txt` with a browser extension and load that file instead.

## Speed

MediaGrab never caps speed. Each file downloads over several parallel connections (default 8, up to 32
in Settings), and up to 10 links run at once. YouTube spends ~10 s solving a JavaScript challenge before
a download starts. That is how YouTube works now, and every downloader has to do it.

## When a site stops working

Sites change often. Run **Settings → Update engines** (from source), or rerun `build.bat` for the .exe.

## Interface

The window is an HTML page (`mediagrab/web/`) shown in Microsoft Edge WebView2, which ships with Windows 10/11.
Python only runs downloads and answers the page's requests, so heavy downloads can't freeze scrolling or clicks.
The previous customtkinter UI is kept in `_backup_old_ui/` for reference and is no longer used.

## Files

- Downloads: `Downloads\MediaGrab\<Site>\` by default (changeable)
- Settings, queue and log: `%APPDATA%\MediaGrab\`

Only download content you have the right to save. Respect creators and each platform's terms.
