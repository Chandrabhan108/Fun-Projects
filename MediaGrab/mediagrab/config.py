"""Settings, paths and persistence."""
import json
import os
import sys
from dataclasses import dataclass, asdict, field

APP_NAME = "MediaGrab"
APP_VERSION = "1.1.0"

FROZEN = getattr(sys, "frozen", False)
APP_DIR = os.path.dirname(sys.executable) if FROZEN else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(os.environ.get("APPDATA") or os.path.expanduser("~"), APP_NAME)
SETTINGS_FILE = os.path.join(DATA_DIR, "settings.json")
QUEUE_FILE = os.path.join(DATA_DIR, "queue.json")
LOG_FILE = os.path.join(DATA_DIR, "mediagrab.log")

os.makedirs(DATA_DIR, exist_ok=True)


def resource_path(*parts):
    """Path to a bundled resource (works both from source and from a PyInstaller build)."""
    base = getattr(sys, "_MEIPASS", APP_DIR)
    return os.path.join(base, *parts)


@dataclass
class Settings:
    download_dir: str = field(default_factory=lambda: os.path.join(os.path.expanduser("~"), "Downloads", APP_NAME))
    last_preset: str = "Auto · Best quality"
    max_concurrent: int = 3
    connections: int = 8              # parallel fragment connections per file
    cookies_browser: str = "None"     # None / firefox / chrome / edge / brave / opera / vivaldi / chromium
    cookies_file: str = ""
    full_playlists: bool = False
    site_subfolders: bool = True
    watch_clipboard: bool = False
    resume_on_start: bool = True
    sound_on_finish: bool = True
    appearance: str = "Dark"          # Dark / Light / System

    @classmethod
    def load(cls):
        s = cls()
        try:
            with open(SETTINGS_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            for k, v in data.items():
                if hasattr(s, k) and type(v) is type(getattr(s, k)):
                    setattr(s, k, v)
        except (OSError, ValueError):
            pass
        s.max_concurrent = max(1, min(10, s.max_concurrent))
        s.connections = max(1, min(32, s.connections))
        return s

    def save(self):
        tmp = SETTINGS_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(asdict(self), f, indent=2)
        os.replace(tmp, SETTINGS_FILE)
