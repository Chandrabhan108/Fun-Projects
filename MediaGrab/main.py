"""MediaGrab entry point."""
import sys


def _run_gallery_dl():
    # The app re-launches itself with this flag to run gallery-dl in a separate, killable process.
    sys.argv = ["gallery-dl"] + sys.argv[2:]
    from gallery_dl import main as gdl_main
    sys.exit(gdl_main())


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "--run-gallery-dl":
        _run_gallery_dl()

    import ctypes
    import logging
    from logging.handlers import RotatingFileHandler

    from mediagrab.config import Settings, LOG_FILE, APP_NAME
    from mediagrab.engine import DownloadManager

    handler = RotatingFileHandler(LOG_FILE, maxBytes=2_000_000, backupCount=2, encoding="utf-8")
    logging.basicConfig(level=logging.INFO, handlers=[handler],
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    try:  # crisp text on high-DPI screens + own taskbar icon
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(f"{APP_NAME}.App")
    except Exception:
        pass

    from mediagrab.webui import run

    settings = Settings.load()
    manager = DownloadManager(settings)
    manager.load_queue()
    run(manager, settings)


if __name__ == "__main__":
    main()
