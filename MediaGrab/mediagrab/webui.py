"""MediaGrab desktop UI: an HTML front end (Edge WebView2 via pywebview) talking to the download engine.

The page polls `state()` a few times a second. Every call runs on a pywebview worker thread, so a slow
engine call can never freeze rendering or scrolling.
"""
import ctypes
import logging
import os
import subprocess
import sys
import threading
import time
from ctypes import wintypes
from dataclasses import asdict

import webview

from .config import APP_NAME, APP_VERSION, APP_DIR, FROZEN, LOG_FILE, Settings, resource_path
from .engine import PRESETS, DEFAULT_PRESET, extract_urls, engine_versions, NO_WINDOW

log = logging.getLogger("mediagrab")
WEB_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
COOKIE_BROWSERS = ["None", "firefox", "chrome", "edge", "brave", "opera", "vivaldi", "chromium"]


# --------------------------------------------------------------------------- clipboard (Win32)

_u32, _k32 = ctypes.windll.user32, ctypes.windll.kernel32
_u32.OpenClipboard.argtypes = [wintypes.HWND]
_u32.GetClipboardData.argtypes = [wintypes.UINT]
_u32.GetClipboardData.restype = wintypes.HANDLE
_u32.GetClipboardSequenceNumber.restype = wintypes.DWORD
_k32.GlobalLock.argtypes = [wintypes.HGLOBAL]
_k32.GlobalLock.restype = ctypes.c_void_p
_k32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
_u32.MessageBoxW.argtypes = [wintypes.HWND, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.UINT]


def read_clipboard():
    for _ in range(5):  # another app may hold the clipboard for a moment
        if _u32.OpenClipboard(None):
            break
        time.sleep(0.02)
    else:
        return ""
    try:
        h = _u32.GetClipboardData(13)  # CF_UNICODETEXT
        if not h:
            return ""
        p = _k32.GlobalLock(h)
        if not p:
            return ""
        try:
            return ctypes.wstring_at(p)
        finally:
            _k32.GlobalUnlock(h)
    finally:
        _u32.CloseClipboard()


# --------------------------------------------------------------------------- API exposed to the page

class Api:
    # Attributes start with "_" so pywebview does not try to expose (and walk) them to JavaScript.
    def __init__(self, manager, settings):
        self._m = manager
        self._s = settings
        self._window = None
        self._save_lock = threading.Lock()
        self._clip_seq = _u32.GetClipboardSequenceNumber()
        self._versions = None
        self._events = []           # one-shot messages for the page (queue finished, clipboard grabs)
        self._ev_lock = threading.Lock()
        manager.on_all_finished = self._all_finished
        threading.Thread(target=self._clipboard_loop, daemon=True).start()
        threading.Thread(target=self._autosave_loop, daemon=True).start()

    # ----- boot / state
    def boot(self):
        return {
            "app": APP_NAME, "version": APP_VERSION, "frozen": FROZEN,
            "presets": list(PRESETS), "default_preset": DEFAULT_PRESET,
            "browsers": COOKIE_BROWSERS, "settings": asdict(self._s),
            "ffmpeg": bool(self._m.ffmpeg_dir),
        }

    def state(self):
        with self._ev_lock:
            events, self._events = self._events, []
        return {"tasks": self._m.snapshot(), "stats": self._m.stats(), "events": events}

    def _push(self, kind, text):
        with self._ev_lock:
            self._events.append({"kind": kind, "text": text})

    # ----- queue actions
    def add(self, text, preset):
        urls = extract_urls(text)
        if not urls:
            return {"ok": False, "added": 0}
        preset = preset if preset in PRESETS else DEFAULT_PRESET
        self._m.add(urls, preset)
        return {"ok": True, "added": len(urls)}

    def act(self, task_id, action):
        t = self._m.find(task_id)
        if t is None:
            return False
        if action == "pause":
            self._m.pause(t)
        elif action == "resume":
            self._m.resume(t)
        elif action == "cancel":
            self._m.cancel(t)
        elif action == "remove":
            self._m.remove(t)
        elif action == "reveal":
            self._reveal(t)
        return True

    def bulk(self, action):
        {"pause": self._m.pause_all, "resume": self._m.resume_all,
         "clear": self._m.clear_finished}[action]()
        return True

    def refresh(self):
        return self._m.refresh()

    def paste_text(self):
        return read_clipboard()

    # ----- files & folders
    def _reveal(self, t):
        if t.files and os.path.exists(t.files[0]):
            subprocess.Popen(["explorer", "/select,", os.path.normpath(t.files[0])])
            return
        folder = t.outdir
        if self._s.site_subfolders and os.path.isdir(os.path.join(folder, t.platform[0])):
            folder = os.path.join(folder, t.platform[0])
        os.makedirs(folder, exist_ok=True)
        os.startfile(folder)

    def open_folder(self):
        os.makedirs(self._s.download_dir, exist_ok=True)
        os.startfile(self._s.download_dir)

    def open_log(self):
        if os.path.exists(LOG_FILE):
            os.startfile(LOG_FILE)
            return True
        return False

    def pick_folder(self):
        r = self._window.create_file_dialog(webview.FileDialog.FOLDER, directory=self._s.download_dir)
        return os.path.normpath(r[0]) if r else None

    def pick_cookie_file(self):
        r = self._window.create_file_dialog(webview.FileDialog.OPEN,
                                            file_types=("Cookies file (*.txt)", "All files (*.*)"))
        return os.path.normpath(r[0]) if r else None

    # ----- settings: every change is written to disk immediately
    def save_setting(self, key, value):
        s = self._s
        if not hasattr(s, key):
            return {"ok": False, "error": f"Unknown setting {key}"}
        default = getattr(Settings(), key)
        try:
            if isinstance(default, bool):
                value = bool(value)
            elif isinstance(default, int):
                value = int(value)
            else:
                value = str(value)
        except (TypeError, ValueError):
            return {"ok": False, "error": "That value isn't valid."}
        if key == "max_concurrent":
            value = max(1, min(10, value))
        elif key == "connections":
            value = max(1, min(32, value))
        elif key == "cookies_browser" and value not in COOKIE_BROWSERS:
            value = "None"
        elif key == "appearance" and value not in ("Dark", "Light", "System"):
            value = "System"
        elif key == "last_preset" and value not in PRESETS:
            value = DEFAULT_PRESET
        setattr(s, key, value)
        try:
            with self._save_lock:
                s.save()
        except OSError as e:
            log.warning("settings save failed: %s", e)
            return {"ok": False, "error": f"Couldn't write the settings file: {e.strerror or e}"}
        if key == "max_concurrent":
            self._m._pump()  # start more downloads right away if the limit went up
        if key == "watch_clipboard":
            self._clip_seq = _u32.GetClipboardSequenceNumber()  # don't grab what was copied before
        if key == "appearance" and self._window is not None:
            try:
                self._window.background_color = "#121C20" if value == "Dark" else "#F8F9F7"
            except Exception:
                pass
        return {"ok": True, "value": value}

    def versions(self):
        if self._versions is None:
            self._versions = engine_versions()  # imports yt-dlp: done off the UI thread, once
        return self._versions

    def update_engines(self):
        if FROZEN:
            return {"ok": False, "text": "The packaged .exe can't update itself. Run build.bat to get the "
                                         "newest yt-dlp and gallery-dl."}
        py = os.path.join(os.path.dirname(sys.executable), "python.exe")
        r = subprocess.run([py, "-m", "pip", "install", "-U", "yt-dlp[default]", "gallery-dl"],
                           capture_output=True, text=True, creationflags=NO_WINDOW)
        if r.returncode == 0:
            self._versions = None
            return {"ok": True, "text": "Updated. Restart MediaGrab to use the new engines."}
        return {"ok": False, "text": "Update failed: " + (r.stderr or r.stdout)[-300:]}

    def restart(self):
        self._m.shutdown()
        args = [sys.executable] if FROZEN else [sys.executable, os.path.join(APP_DIR, "main.py")]
        subprocess.Popen(args, cwd=APP_DIR)
        self._window.destroy()

    # ----- background loops
    def _all_finished(self):
        st = self._m.stats()
        self._push("done", f"Queue finished: {st['done']} done" +
                   (f", {st['failed']} failed" if st["failed"] else ""))
        if self._s.sound_on_finish:
            try:
                import winsound
                winsound.MessageBeep(winsound.MB_OK)
            except Exception:
                pass

    def _clipboard_loop(self):
        while True:
            time.sleep(0.8)
            try:
                seq = _u32.GetClipboardSequenceNumber()
                if seq == self._clip_seq:
                    continue
                self._clip_seq = seq
                if not self._s.watch_clipboard:
                    continue
                known = {t["url"] for t in self._m.snapshot()}
                urls = [u for u in extract_urls(read_clipboard()) if u not in known]
                if urls:
                    self._m.add(urls, self._s.last_preset if self._s.last_preset in PRESETS else DEFAULT_PRESET)
                    self._push("info", f"Grabbed {len(urls)} link{'s' if len(urls) > 1 else ''} you copied")
            except Exception:
                log.exception("clipboard watch")

    def _autosave_loop(self):
        while True:
            time.sleep(60)
            self._m.save_queue()


# --------------------------------------------------------------------------- window

def run(manager, settings):
    api = Api(manager, settings)
    dark = settings.appearance == "Dark"
    # theme goes in the URL so the very first paint is already in the right colours
    window = webview.create_window(
        APP_NAME, url=os.path.join(WEB_DIR, "index.html") + f"?theme={settings.appearance}", js_api=api,
        width=1120, height=760, min_size=(720, 520),
        background_color="#121C20" if dark else "#F8F9F7", text_select=True,
    )
    api._window = window

    def on_closing():
        if manager.stats()["active"]:
            # MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2 | MB_TOPMOST
            answer = _u32.MessageBoxW(None, "Downloads are still running.\n\nQuit anyway? They'll be paused "
                                            "and pick up where they left off next time.", APP_NAME,
                                      0x4 | 0x20 | 0x100 | 0x40000)
            if answer != 6:  # IDYES
                return False
        manager.shutdown()
        return True

    window.events.closing += on_closing
    # private_mode: a fresh WebView2 profile per launch. A shared profile folder stays locked by
    # orphaned browser processes after a crash, and the next launch then never shows its window.
    webview.start(private_mode=True, icon=resource_path("assets", "icon.ico"))
