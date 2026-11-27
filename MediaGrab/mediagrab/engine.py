"""Download engine: queue manager + yt-dlp / gallery-dl backends."""
import ctypes
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import dataclass, field, asdict

from .config import APP_DIR, FROZEN, QUEUE_FILE, resource_path

log = logging.getLogger("mediagrab")

# --------------------------------------------------------------------------- presets

PRESETS = {
    "Auto · Best quality":        {"kind": "auto"},
    "Video · MP4 · Best":         {"kind": "video", "ext": "mp4"},
    "Video · MP4 · 2160p (4K)":   {"kind": "video", "ext": "mp4", "height": 2160},
    "Video · MP4 · 1440p":        {"kind": "video", "ext": "mp4", "height": 1440},
    "Video · MP4 · 1080p":        {"kind": "video", "ext": "mp4", "height": 1080},
    "Video · MP4 · 720p":         {"kind": "video", "ext": "mp4", "height": 720},
    "Video · MP4 · 480p":         {"kind": "video", "ext": "mp4", "height": 480},
    "Video · MP4 · 360p":         {"kind": "video", "ext": "mp4", "height": 360},
    "Video · MKV · Best":         {"kind": "video", "ext": "mkv"},
    "Video · WEBM · Best":        {"kind": "video", "ext": "webm"},
    "Audio · MP3 · 320 kbps":     {"kind": "audio", "codec": "mp3", "quality": "320"},
    "Audio · MP3 · 192 kbps":     {"kind": "audio", "codec": "mp3", "quality": "192"},
    "Audio · MP3 · 128 kbps":     {"kind": "audio", "codec": "mp3", "quality": "128"},
    "Audio · M4A (AAC)":          {"kind": "audio", "codec": "m4a", "quality": "0"},
    "Audio · OPUS":               {"kind": "audio", "codec": "opus", "quality": "0"},
    "Audio · FLAC (lossless)":    {"kind": "audio", "codec": "flac", "quality": "0"},
    "Audio · WAV (lossless)":     {"kind": "audio", "codec": "wav", "quality": "0"},
    "Images · Original":          {"kind": "image"},
    "Images · Convert to JPG":    {"kind": "image", "img": "jpg"},
    "Images · Convert to PNG":    {"kind": "image", "img": "png"},
    "Thumbnail / Cover (JPG)":    {"kind": "thumb"},
}
DEFAULT_PRESET = "Auto · Best quality"

PLATFORMS = [
    (("youtube.com", "youtu.be"), "YouTube", "#FF0033"),
    (("instagram.com",), "Instagram", "#D62976"),
    (("tiktok.com",), "TikTok", "#FE2C55"),
    (("facebook.com", "fb.watch", "fb.com"), "Facebook", "#1877F2"),
    (("twitter.com", "x.com"), "X", "#3A3A3A"),
    (("reddit.com", "redd.it"), "Reddit", "#FF4500"),
    (("pinterest.", "pin.it"), "Pinterest", "#E60023"),
    (("soundcloud.com",), "SoundCloud", "#FF5500"),
    (("vimeo.com",), "Vimeo", "#1AB7EA"),
    (("twitch.tv",), "Twitch", "#9146FF"),
    (("threads.net", "threads.com"), "Threads", "#3A3A3A"),
    (("snapchat.com",), "Snapchat", "#E6C300"),
    (("linkedin.com",), "LinkedIn", "#0A66C2"),
    (("dailymotion.com",), "Dailymotion", "#0066DC"),
    (("bilibili.com", "b23.tv"), "Bilibili", "#00A1D6"),
    (("tumblr.com",), "Tumblr", "#36465D"),
    (("imgur.com",), "Imgur", "#1BB76E"),
    (("bandcamp.com",), "Bandcamp", "#1DA0C3"),
]

URL_RE = re.compile(r"https?://[^\s<>\"']+", re.I)
ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")
MEDIA_PART_EXT = (".part", ".ytdl", ".temp", ".tmp")
IMAGE_EXT = (".jpg", ".jpeg", ".png", ".webp", ".bmp", ".avif", ".heic", ".tif", ".tiff")


def platform_of(url):
    u = url.lower()
    for domains, name, color in PLATFORMS:
        if any(d in u for d in domains):
            return name, color
    return "Web", "#607080"


def extract_urls(text):
    seen, out = set(), []
    for m in URL_RE.findall(text or ""):
        m = m.rstrip(").,;]")
        if m not in seen:
            seen.add(m)
            out.append(m)
    return out


# --------------------------------------------------------------------------- binaries

def setup_binaries():
    """Put ffmpeg/ffprobe and deno (YouTube JS runtime) on PATH. Returns the ffmpeg dir or None."""
    dirs = [resource_path("bin"), os.path.join(APP_DIR, "bin"), os.path.dirname(sys.executable)]
    path = os.environ.get("PATH", "")
    for d in dirs:
        if os.path.isdir(d) and d not in path:
            path = d + os.pathsep + path
    os.environ["PATH"] = path
    if not shutil.which("ffmpeg"):
        try:
            import static_ffmpeg
            static_ffmpeg.add_paths(weak=True)
        except Exception as e:  # network failure on first run, etc.
            log.warning("ffmpeg setup failed: %s", e)
    ff = shutil.which("ffmpeg")
    return os.path.dirname(ff) if ff else None


def engine_versions():
    out = {}
    try:
        from yt_dlp.version import __version__ as v
        out["yt-dlp"] = v
    except Exception:
        out["yt-dlp"] = "missing"
    try:
        from gallery_dl.version import __version__ as v
        out["gallery-dl"] = v
    except Exception:
        out["gallery-dl"] = "missing"
    out["ffmpeg"] = "ok" if shutil.which("ffmpeg") else "missing"
    return out


def gallery_dl_cmd():
    if FROZEN:
        return [sys.executable, "--run-gallery-dl"]
    return [sys.executable, os.path.join(APP_DIR, "main.py"), "--run-gallery-dl"]


NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


# --------------------------------------------------------------------------- task model

class Stopped(Exception):
    """Raised inside a worker when the task was paused / cancelled / restarted."""


@dataclass
class Task:
    url: str
    preset: str
    outdir: str
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    state: str = "queued"        # queued, starting, downloading, processing, done, error, paused, cancelled
    title: str = ""
    progress: float | None = None
    downloaded: int = 0
    total: int = 0
    speed: float = 0.0
    eta: int | None = None
    item_index: int = 0
    item_count: int = 0
    status: str = ""
    error: str = ""
    files: list = field(default_factory=list)
    created: float = field(default_factory=time.time)
    # runtime-only
    run_id: int = 0
    stop_reason: str = ""
    last_activity: float = 0.0
    proc: object = None

    PERSIST = ("url", "preset", "outdir", "id", "state", "title", "error", "files", "created", "total")

    @property
    def platform(self):
        return platform_of(self.url)

    @property
    def active(self):
        return self.state in ("starting", "downloading", "processing")

    def to_json(self):
        return {k: getattr(self, k) for k in self.PERSIST}

    @classmethod
    def from_json(cls, d):
        t = cls(url=d["url"], preset=d.get("preset", DEFAULT_PRESET), outdir=d["outdir"])
        for k in cls.PERSIST:
            if k in d:
                setattr(t, k, d[k])
        if t.preset not in PRESETS:
            t.preset = DEFAULT_PRESET
        return t


def clean_error(msg):
    msg = ANSI_RE.sub("", str(msg)).strip()
    msg = re.sub(r"^(ERROR:\s*)+", "", msg)
    msg = re.sub(r"^\[[^\]]+\]\s*[\w-]+:\s*", "", msg)
    low = msg.lower()
    hint = ""
    if any(k in low for k in ("login", "log in", "cookies", "sign in", "private", "rate-limit",
                              "rate limit", "not available", "401", "403", "authentication", "confirm you")):
        hint = ("\n\nTip: this content probably needs you to be logged in. Open Settings, go to "
                "Logged-in content, and pick the browser where you're logged in "
                "(Firefox works best), or load a cookies.txt file.")
    elif "unsupported url" in low:
        hint = "\n\nThis link isn't supported. Make sure it points to a post, video or profile."
    elif "ffmpeg" in low or "ffprobe" in low:
        hint = "\n\nffmpeg is missing. Press Refresh to re-initialise it (needs internet the first time)."
    return (msg[:600] or "Unknown error") + hint


def _hide_dir(path):
    try:
        ctypes.windll.kernel32.SetFileAttributesW(path, 0x02)
    except Exception:
        pass


def _kill_tree(proc):
    try:
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True,
                       creationflags=NO_WINDOW, timeout=10)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def _dir_size(path):
    total = 0
    for root, _, files in os.walk(path):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


def _unique_path(path):
    if not os.path.exists(path):
        return path
    base, ext = os.path.splitext(path)
    i = 1
    while os.path.exists(f"{base} ({i}){ext}"):
        i += 1
    return f"{base} ({i}){ext}"


# --------------------------------------------------------------------------- yt-dlp logger

class _TaskLogger:
    def __init__(self, task):
        self.task = task

    def debug(self, msg):
        if msg.startswith("[debug]"):
            return
        self.info(msg)

    def info(self, msg):
        log.debug("[%s] %s", self.task.id, msg)

    def warning(self, msg):
        log.info("[%s] WARN %s", self.task.id, msg)

    def error(self, msg):
        log.info("[%s] ERR %s", self.task.id, msg)


# --------------------------------------------------------------------------- manager

class DownloadManager:
    def __init__(self, settings):
        self.settings = settings
        self.tasks: list[Task] = []
        self.lock = threading.RLock()
        self.ffmpeg_dir = setup_binaries()
        self.on_all_finished = None   # callback (called from worker thread)
        self.changed = True          # UI hint: task list structure changed

    # ----- queue operations
    def add(self, urls, preset):
        added = []
        with self.lock:
            for url in urls:
                t = Task(url=url, preset=preset, outdir=self.settings.download_dir)
                self.tasks.append(t)
                added.append(t)
            self.changed = True
        self._pump()
        return added

    def pause(self, task):
        with self.lock:
            if task.state == "queued":
                task.state = "paused"
            elif task.active:
                self._stop(task, "pause")
        self._pump()

    def resume(self, task):
        with self.lock:
            if task.state in ("paused", "error", "cancelled"):
                task.state = "queued"
                task.error = ""
                task.status = ""
                task.progress = None
                task.speed = 0
        self._pump()

    def cancel(self, task):
        with self.lock:
            if task.active:
                self._stop(task, "cancel")
            elif task.state in ("queued", "paused"):
                task.state = "cancelled"
                self._remove_staging(task)
        self._pump()

    def remove(self, task):
        with self.lock:
            if task.active:
                self._stop(task, "cancel")
            elif task.state in ("queued", "paused", "error"):
                self._remove_staging(task)
            if task in self.tasks:
                self.tasks.remove(task)
            self.changed = True
        self._pump()

    def pause_all(self):
        for t in list(self.tasks):
            if t.active or t.state == "queued":
                self.pause(t)

    def resume_all(self):
        for t in list(self.tasks):
            if t.state in ("paused", "error"):
                self.resume(t)

    def clear_finished(self):
        with self.lock:
            self.tasks = [t for t in self.tasks if t.state not in ("done", "cancelled")]
            self.changed = True

    def refresh(self):
        """Soft-refresh: restart stalled downloads, re-init binaries, clear extractor cache."""
        report = []
        self.ffmpeg_dir = setup_binaries()
        try:
            import yt_dlp
            with yt_dlp.YoutubeDL({"quiet": True}) as y:
                y.cache.remove()
            report.append("cache cleared")
        except Exception as e:
            log.warning("cache clear failed: %s", e)
        now = time.time()
        restarted = 0
        with self.lock:
            for t in self.tasks:
                if t.active and now - t.last_activity > 12:
                    self._stop(t, "restart")
                    t.state = "queued"
                    restarted += 1
            self.changed = True
        if restarted:
            report.append(f"restarted {restarted} stalled download{'s' if restarted > 1 else ''}")
        if not self.ffmpeg_dir:
            report.append("ffmpeg still missing")
        self._pump()
        return ", ".join(report) or "all good"

    def find(self, task_id):
        with self.lock:
            return next((t for t in self.tasks if t.id == task_id), None)

    def snapshot(self):
        """Plain-data copy of the queue for the UI (newest first)."""
        with self.lock:
            return [{
                "id": t.id, "url": t.url, "preset": t.preset, "state": t.state, "title": t.title,
                "platform": t.platform[0], "color": t.platform[1], "progress": t.progress,
                "downloaded": t.downloaded, "total": t.total, "speed": t.speed or 0, "eta": t.eta,
                "item_index": t.item_index, "item_count": t.item_count, "status": t.status,
                "error": t.error, "files": len(t.files),
            } for t in reversed(self.tasks)]

    def stats(self):
        with self.lock:
            active = [t for t in self.tasks if t.active]
            return {
                "speed": sum(t.speed or 0 for t in active if t.state == "downloading"),
                "active": len(active),
                "queued": sum(t.state == "queued" for t in self.tasks),
                "done": sum(t.state == "done" for t in self.tasks),
                "failed": sum(t.state == "error" for t in self.tasks),
            }

    # ----- persistence
    def save_queue(self):
        with self.lock:
            data = [t.to_json() for t in self.tasks if t.state != "cancelled"]
        for d in data:
            if d["state"] in ("starting", "downloading", "processing", "queued"):
                d["state"] = "queued"
        try:
            tmp = QUEUE_FILE + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(data[-300:], f)
            os.replace(tmp, QUEUE_FILE)
        except OSError as e:
            log.warning("save queue failed: %s", e)

    def load_queue(self):
        try:
            with open(QUEUE_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            return
        with self.lock:
            for d in data:
                try:
                    t = Task.from_json(d)
                except (KeyError, TypeError):
                    continue
                if t.state == "queued" and not self.settings.resume_on_start:
                    t.state = "paused"
                if t.state in ("done",):
                    t.progress = 1.0
                self.tasks.append(t)
            self.changed = True
        self._pump()

    def shutdown(self):
        with self.lock:
            for t in self.tasks:
                if t.active:
                    self._stop(t, "pause")
        self.save_queue()

    # ----- scheduling
    def _pump(self):
        with self.lock:
            running = sum(t.active for t in self.tasks)
            for t in self.tasks:
                if running >= self.settings.max_concurrent:
                    break
                if t.state == "queued":
                    t.run_id += 1
                    t.stop_reason = ""
                    t.state = "starting"
                    t.status = "Fetching info…"
                    t.last_activity = time.time()
                    running += 1
                    threading.Thread(target=self._worker, args=(t, t.run_id), daemon=True).start()

    def _stop(self, task, reason):
        task.stop_reason = reason
        task.run_id += 1  # orphan the running worker; its late updates are ignored
        p = task.proc
        if p is not None:
            # taskkill takes ~100-300 ms; doing it here would hold the lock and freeze the UI's polling
            threading.Thread(target=_kill_tree, args=(p,), daemon=True).start()
        task.proc = None
        task.speed = 0
        task.eta = None
        if reason == "pause":
            task.state, task.status = "paused", "Paused"
        elif reason == "cancel":
            task.state, task.status = "cancelled", "Cancelled"
            # the worker may still have files open; delete shortly after
            threading.Timer(2.0, self._remove_staging, args=(task,)).start()

    def _staging(self, task):
        root = os.path.join(task.outdir, ".mediagrab-temp")
        os.makedirs(root, exist_ok=True)
        _hide_dir(root)
        d = os.path.join(root, task.id)
        os.makedirs(d, exist_ok=True)
        return d

    def _remove_staging(self, task):
        d = os.path.join(task.outdir, ".mediagrab-temp", task.id)
        shutil.rmtree(d, ignore_errors=True)
        try:
            os.rmdir(os.path.dirname(d))  # only succeeds when empty
        except OSError:
            pass

    # ----- worker
    def _engine_chain(self, task):
        kind = PRESETS[task.preset]["kind"]
        u = task.url.lower()
        gallery_first = (
            ("instagram.com" in u and not any(k in u for k in ("/reel", "/tv/")))
            or any(d in u for d in ("pinterest.", "pin.it", "imgur.com", "flickr.com", "tumblr.com",
                                    "deviantart.com", "reddit.com/gallery", "threads.", "/photo/"))
        )
        if kind == "image":
            return ["gallery", "thumb"]
        if kind == "auto":
            return ["gallery", "ytdlp"] if gallery_first else ["ytdlp", "gallery"]
        if kind == "thumb":
            return ["thumb"]
        return ["ytdlp"]

    def _worker(self, task, run_id):
        def alive():
            return task.run_id == run_id

        errors = []
        staging = None
        try:
            staging = self._staging(task)
            for engine in self._engine_chain(task):
                if not alive():
                    return
                try:
                    if engine == "gallery":
                        self._run_gallery(task, run_id, staging)
                    else:
                        self._run_ytdlp(task, run_id, staging, thumb_only=(engine == "thumb"))
                    if not alive():
                        return
                    files = self._finalize(task, staging)
                    if not files:
                        raise RuntimeError("No downloadable media was found at this link.")
                    task.files = files
                    size = sum(os.path.getsize(f) for f in files if os.path.exists(f))
                    task.total = size
                    task.progress, task.speed, task.eta = 1.0, 0, None
                    task.state = "done"
                    if not task.title:
                        task.title = os.path.splitext(os.path.basename(files[0]))[0]
                    self._remove_staging(task)
                    self.save_queue()  # so a crash/kill never re-downloads finished items
                    log.info("[%s] done: %d files", task.id, len(files))
                    return
                except Stopped:
                    return
                except Exception as e:
                    if not alive():
                        return
                    log.info("[%s] %s engine failed: %s", task.id, engine, e)
                    errors.append(clean_error(e))
                    # wipe partial files before trying the next engine
                    for f in os.listdir(staging):
                        try:
                            os.remove(os.path.join(staging, f))
                        except OSError:
                            pass
                    task.status = "Trying another method…"
                    task.progress = None
            if alive():
                task.state = "error"
                task.speed, task.eta = 0, None
                task.error = errors[0] if errors else "Download failed."
                task.status = task.error.split("\n")[0]
        except Exception as e:  # unexpected
            log.exception("worker crash")
            if alive():
                task.state, task.error = "error", clean_error(e)
                task.status = task.error.split("\n")[0]
        finally:
            if task.state == "cancelled":
                self._remove_staging(task)
            if alive() or task.state in ("paused", "cancelled", "queued"):
                self._pump()
                self._check_all_finished()

    def _check_all_finished(self):
        with self.lock:
            if any(t.active or t.state == "queued" for t in self.tasks):
                return
            any_done = any(t.state == "done" for t in self.tasks)
        if any_done and self.on_all_finished:
            self.on_all_finished()

    def _final_dir(self, task):
        d = task.outdir
        if self.settings.site_subfolders:
            d = os.path.join(d, task.platform[0])
        os.makedirs(d, exist_ok=True)
        return d

    def _finalize(self, task, staging):
        preset = PRESETS[task.preset]
        dest = self._final_dir(task)
        out = []
        for root, _, files in os.walk(staging):
            for name in sorted(files):
                src = os.path.join(root, name)
                low = name.lower()
                if low.endswith(MEDIA_PART_EXT):
                    continue
                if preset.get("img") and low.endswith(IMAGE_EXT):
                    src = self._convert_image(src, preset["img"])
                target = _unique_path(os.path.join(dest, os.path.basename(src)))
                shutil.move(src, target)
                out.append(target)
        return out

    @staticmethod
    def _convert_image(path, fmt):
        base, ext = os.path.splitext(path)
        if ext.lower().lstrip(".") in (fmt, "jpeg" if fmt == "jpg" else fmt):
            return path
        try:
            from PIL import Image
            with Image.open(path) as im:
                if fmt == "jpg":
                    if im.mode in ("RGBA", "LA", "P"):
                        im = im.convert("RGBA")
                        bg = Image.new("RGB", im.size, (255, 255, 255))
                        bg.paste(im, mask=im.split()[-1])
                        im = bg
                    else:
                        im = im.convert("RGB")
                    im.save(base + ".jpg", "JPEG", quality=95, optimize=True)
                else:
                    im.save(base + ".png", "PNG", optimize=True)
            os.remove(path)
            return base + "." + fmt
        except Exception as e:
            log.info("image convert failed for %s: %s", path, e)
            return path

    # ----- yt-dlp backend
    def _ytdlp_opts(self, task, staging, thumb_only):
        s = self.settings
        p = PRESETS[task.preset]
        opts = {
            "outtmpl": {"default": os.path.join(staging, "%(title).120B [%(id)s].%(ext)s"),
                        "thumbnail": os.path.join(staging, "%(title).120B [%(id)s].%(ext)s")},
            "windowsfilenames": True,
            "noplaylist": not s.full_playlists,
            "concurrent_fragment_downloads": s.connections,
            "http_chunk_size": 10 * 1024 * 1024,
            "retries": 10,
            "fragment_retries": 10,
            "extractor_retries": 3,
            "socket_timeout": 20,
            "continuedl": True,
            "quiet": True,
            "noprogress": True,
            "logger": _TaskLogger(task),
            "overwrites": False,
        }
        if self.ffmpeg_dir:
            opts["ffmpeg_location"] = self.ffmpeg_dir
        if s.cookies_file and os.path.isfile(s.cookies_file):
            opts["cookiefile"] = s.cookies_file
        elif s.cookies_browser and s.cookies_browser != "None":
            opts["cookiesfrombrowser"] = (s.cookies_browser.lower(),)

        pps = []
        kind = "thumb" if thumb_only else p["kind"]
        if kind == "thumb":
            opts.update(skip_download=True, writethumbnail=True)
            pps.append({"key": "FFmpegThumbnailsConvertor", "format": "jpg", "when": "before_dl"})
        elif kind == "audio":
            codec = p["codec"]
            opts["format"] = "ba/b"
            pps.append({"key": "FFmpegExtractAudio", "preferredcodec": codec, "preferredquality": p["quality"]})
            pps.append({"key": "FFmpegMetadata", "add_metadata": True})
            if codec in ("mp3", "m4a", "flac", "opus"):
                opts["writethumbnail"] = True
                pps.append({"key": "EmbedThumbnail", "already_have_thumbnail": False})
        elif kind == "video":
            ext, h = p["ext"], p.get("height")
            sort = [f"res:{h}"] if h else ["res"]
            if ext == "mp4":
                sort += ["vcodec:h264", "acodec:m4a"]
            elif ext == "webm":
                sort += ["vcodec:vp9", "acodec:opus"]
            opts["format"] = "bv*+ba/b"
            opts["format_sort"] = sort
            opts["merge_output_format"] = {"mp4": "mp4", "mkv": "mkv", "webm": "webm/mkv"}[ext]
            if ext == "webm":
                pps.append({"key": "FFmpegVideoConvertor", "preferedformat": "webm"})
            else:
                pps.append({"key": "FFmpegVideoRemuxer", "preferedformat": ext})
            pps.append({"key": "FFmpegMetadata", "add_metadata": True})
        else:  # auto
            opts["format"] = "bv*+ba/b"
            opts["format_sort"] = ["res", "acodec:m4a"]  # AAC audio lets the merge land in MP4
            opts["merge_output_format"] = "mp4/mkv"
        opts["postprocessors"] = pps
        return opts

    def _run_ytdlp(self, task, run_id, staging, thumb_only=False):
        import yt_dlp
        from yt_dlp.utils import DownloadCancelled

        def check():
            if task.run_id != run_id:
                raise DownloadCancelled("stopped")

        def hook(d):
            check()
            task.last_activity = time.time()
            info = d.get("info_dict") or {}
            if info.get("title") and not task.title:
                task.title = info["title"]
            if info.get("playlist_index"):
                task.item_index = info.get("playlist_index") or 0
                task.item_count = info.get("n_entries") or info.get("playlist_count") or 0
            st = d.get("status")
            if st == "downloading":
                task.state = "downloading"
                done = d.get("downloaded_bytes") or 0
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                task.downloaded, task.total = done, total
                task.progress = (done / total) if total else None
                if d.get("fragment_count") and not total:
                    task.progress = (d.get("fragment_index") or 0) / d["fragment_count"]
                task.speed = d.get("speed") or 0
                task.eta = d.get("eta")
                task.status = ""
            elif st == "finished":
                task.speed, task.eta = 0, None
                task.progress = 1.0
                task.status = "Finishing…"

        def pp_hook(d):
            check()
            task.last_activity = time.time()
            if d.get("status") == "started":
                task.state = "processing"
                task.speed, task.eta = 0, None
                name = d.get("postprocessor", "")
                task.status = {
                    "Merger": "Merging video + audio…",
                    "ExtractAudio": "Converting audio…",
                    "VideoConvertor": "Converting video…",
                    "VideoRemuxer": "Remuxing…",
                    "EmbedThumbnail": "Embedding cover art…",
                    "Metadata": "Writing tags…",
                }.get(name.replace("FFmpeg", ""), "Processing…")

        opts = self._ytdlp_opts(task, staging, thumb_only)
        opts["progress_hooks"] = [hook]
        opts["postprocessor_hooks"] = [pp_hook]
        check()
        with yt_dlp.YoutubeDL(opts) as ydl:
            try:
                ydl.download([task.url])
            except DownloadCancelled:
                raise Stopped()
        if task.run_id != run_id:
            raise Stopped()

    # ----- gallery-dl backend
    def _run_gallery(self, task, run_id, staging):
        s = self.settings
        cmd = gallery_dl_cmd() + ["-D", staging, "-R", "5", "--http-timeout", "30", "--no-mtime"]
        if s.cookies_file and os.path.isfile(s.cookies_file):
            cmd += ["--cookies", s.cookies_file]
        elif s.cookies_browser and s.cookies_browser != "None":
            cmd += ["--cookies-from-browser", s.cookies_browser.lower()]
        if not s.full_playlists and "instagram.com" in task.url.lower():
            cmd += ["-o", "extractor.instagram.include=posts"]
        cmd.append(task.url)

        env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
        task.state = "downloading"
        task.status = ""
        task.progress = None
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL,
                                env=env, creationflags=NO_WINDOW, text=True, encoding="utf-8", errors="replace")
        task.proc = proc
        files, err_lines = [], []

        def read_out():
            for line in proc.stdout:
                line = line.strip()
                if line and not line.startswith("#"):
                    files.append(line)
                    task.item_index = len(files)
                    if not task.title:
                        task.title = os.path.splitext(os.path.basename(line))[0]

        def read_err():
            for line in proc.stderr:
                line = line.strip()
                if line:
                    err_lines.append(line)
                    del err_lines[:-30]

        threads = [threading.Thread(target=read_out, daemon=True), threading.Thread(target=read_err, daemon=True)]
        for t in threads:
            t.start()

        last_size, last_t = _dir_size(staging), time.time()
        task.last_activity = last_t
        while proc.poll() is None:
            time.sleep(0.5)
            if task.run_id != run_id:
                raise Stopped()
            size, now = _dir_size(staging), time.time()
            inst = (size - last_size) / max(now - last_t, 1e-3)
            task.speed = inst if task.speed == 0 else task.speed * 0.6 + inst * 0.4
            if size != last_size:
                task.last_activity = now
            task.downloaded = size
            last_size, last_t = size, now
        for t in threads:
            t.join(timeout=2)
        task.proc = None
        task.speed = 0
        if task.run_id != run_id:
            raise Stopped()
        if not files:
            errs = [l for l in err_lines if "error" in l.lower()] or err_lines
            msg = errs[-1] if errs else "No media found."
            msg = re.sub(r"^\[[^\]]+\]\[error\]\s*", "", msg)
            raise RuntimeError(msg)
        task.progress = 1.0
