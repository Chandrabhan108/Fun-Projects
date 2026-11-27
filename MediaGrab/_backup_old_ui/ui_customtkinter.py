"""MediaGrab desktop UI (customtkinter)."""
import os
import re
import subprocess
import sys
import threading
import tkinter as tk
from tkinter import filedialog, messagebox

import customtkinter as ctk

from .config import APP_NAME, APP_VERSION, FROZEN, APP_DIR, LOG_FILE, resource_path
from .engine import PRESETS, DEFAULT_PRESET, extract_urls, engine_versions, NO_WINDOW

# ---------------------------------------------------------------- design tokens (light, dark)
BG = ("#F4F3EF", "#101010")
SURFACE = ("#FFFFFF", "#171717")
SURFACE2 = ("#ECEAE4", "#1F1F1F")
HOVER = ("#E4E2DA", "#262626")
BORDER = ("#DDDBD3", "#262626")
TEXT = ("#151515", "#ECECEC")
MUTED = ("#6E6C66", "#8A8A8A")
FAINT = ("#A3A19A", "#555555")
ACCENT = ("#3F6B0A", "#C5F23A")       # progress, focus
ON_ACCENT = ("#FFFFFF", "#101010")
PRIMARY = ("#151515", "#C5F23A")       # main button
PRIMARY_HOVER = ("#333333", "#B2DE2A")
RED = ("#C2361F", "#FF6B57")
AMBER = ("#A86400", "#F2B33A")
GREEN = ("#2F7D32", "#6FD67A")

F = "Segoe UI Variable Text"
FD = "Segoe UI Variable Display"
ICON_FONT = "Segoe MDL2 Assets"
IC = {"pause": "", "play": "", "retry": "", "folder": "",
      "close": "", "info": ""}

COOKIE_BROWSERS = ["None", "Firefox", "Chrome", "Edge", "Brave", "Opera", "Vivaldi", "Chromium"]


def fmt_bytes(n):
    if not n:
        return "0 B"
    n = float(n)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if n < 1024 or unit == "TB":
            return f"{n:.0f} {unit}" if unit in ("B", "KB") else f"{n:.1f} {unit}"
        n /= 1024


def fmt_speed(bps):
    return f"{fmt_bytes(bps)}/s" if bps and bps > 0 else ""


def fmt_eta(s):
    if s is None or s < 0:
        return ""
    s = int(s)
    if s >= 3600:
        return f"{s // 3600}h {s % 3600 // 60:02d}m left"
    return f"{s // 60}:{s % 60:02d} left"


def button(parent, text, command, primary=False, width=0, height=34, **kw):
    if primary:
        style = dict(fg_color=PRIMARY, hover_color=PRIMARY_HOVER, text_color=ON_ACCENT, font=(F, 13, "bold"))
    else:
        style = dict(fg_color=SURFACE2, hover_color=HOVER, text_color=TEXT, font=(F, 12))
    style.update(kw)
    return ctk.CTkButton(parent, text=text, command=command, width=width, height=height, corner_radius=6, **style)


def ghost(parent, text, command, **kw):
    style = dict(fg_color="transparent", hover_color=HOVER, text_color=MUTED, font=(F, 12))
    style.update(kw)
    return ctk.CTkButton(parent, text=text, command=command, width=0, height=30, corner_radius=6, **style)


def icon_button(parent, key, command, tip=None):
    b = ctk.CTkButton(parent, text=IC[key], width=30, height=30, corner_radius=6, fg_color="transparent",
                      hover_color=HOVER, text_color=MUTED, font=(ICON_FONT, 12), command=command)
    t = Tooltip(b, tip or "")
    return b, t


class Tooltip:
    def __init__(self, widget, text):
        self.widget, self.text, self.win, self._job = widget, text, None, None
        widget.bind("<Enter>", self._schedule, add="+")
        widget.bind("<Leave>", self._hide, add="+")
        widget.bind("<ButtonPress>", self._hide, add="+")

    def _schedule(self, _=None):
        if self.text:
            self._job = self.widget.after(500, self._show)

    def _show(self):
        if self.win or not self.text:
            return
        x = self.widget.winfo_rootx()
        y = self.widget.winfo_rooty() + self.widget.winfo_height() + 4
        self.win = tk.Toplevel(self.widget)
        self.win.wm_overrideredirect(True)
        self.win.attributes("-topmost", True)
        tk.Label(self.win, text=self.text, bg="#1A1A1A", fg="#ECECEC", font=(F, 9), padx=8, pady=5,
                 justify="left", wraplength=340, bd=0).pack()
        self.win.geometry(f"+{x}+{y}")

    def _hide(self, _=None):
        if self._job:
            self.widget.after_cancel(self._job)
            self._job = None
        if self.win:
            self.win.destroy()
            self.win = None


# =========================================================================== task row

class TaskRow(ctk.CTkFrame):
    """One line in the download list: title + speed on top, details below, hairline progress."""

    def __init__(self, master, app, task):
        super().__init__(master, fg_color="transparent", corner_radius=0)
        self.app, self.task, self._sig = app, task, None
        self.grid_columnconfigure(1, weight=1)

        name, color = task.platform
        self.dot = ctk.CTkLabel(self, text="●", width=14, height=20, text_color=color, font=(F, 10))
        self.dot.grid(row=0, column=0, padx=(18, 8), pady=(14, 0), sticky="w")

        self.title = ctk.CTkLabel(self, text="", anchor="w", height=20, font=(F, 13), text_color=TEXT)
        self.title.grid(row=0, column=1, sticky="ew", pady=(14, 0))
        self.speed = ctk.CTkLabel(self, text="", anchor="e", width=110, height=20, font=(F, 13, "bold"), text_color=TEXT)
        self.speed.grid(row=0, column=2, sticky="e", padx=(16, 8), pady=(14, 0))

        self.meta = ctk.CTkLabel(self, text="", anchor="w", height=18, font=(F, 11), text_color=MUTED)
        self.meta.grid(row=1, column=1, columnspan=2, sticky="ew", pady=(2, 0))

        self.bar = ctk.CTkProgressBar(self, height=3, corner_radius=0, progress_color=ACCENT, fg_color=SURFACE2)
        self.bar.set(0)
        self.bar.grid(row=2, column=1, columnspan=2, sticky="ew", pady=(9, 14), padx=(0, 8))
        self._indeterminate = False

        btns = ctk.CTkFrame(self, fg_color="transparent")
        btns.grid(row=0, column=3, rowspan=3, padx=(0, 12))
        for i in range(4):
            btns.grid_columnconfigure(i, minsize=32)
        self.b_info, _ = icon_button(btns, "info", self._show_error, "Why did this fail?")
        self.b_main, self.t_main = icon_button(btns, "pause", self._main_action)
        self.b_main.grid(row=0, column=1)
        self.b_folder, _ = icon_button(btns, "folder", self._open, "Show in folder")
        self.b_folder.grid(row=0, column=2)
        self.b_close, self.t_close = icon_button(btns, "close", self._close)
        self.b_close.grid(row=0, column=3)

        self.sep = ctk.CTkFrame(self, height=1, fg_color=BORDER, corner_radius=0)
        self.sep.grid(row=3, column=0, columnspan=4, sticky="ew", padx=(18, 18))

    # --- actions
    def _main_action(self):
        t, m = self.task, self.app.manager
        if t.active or t.state == "queued":
            m.pause(t)
        else:
            m.resume(t)

    def _close(self):
        t, m = self.task, self.app.manager
        if t.active or t.state == "queued":
            m.cancel(t)
        else:
            m.remove(t)

    def _open(self):
        t = self.task
        if t.files and os.path.exists(t.files[0]):
            subprocess.Popen(["explorer", "/select,", os.path.normpath(t.files[0])])
            return
        folder = t.outdir
        if self.app.settings.site_subfolders and os.path.isdir(os.path.join(folder, t.platform[0])):
            folder = os.path.join(folder, t.platform[0])
        os.makedirs(folder, exist_ok=True)
        os.startfile(folder)

    def _show_error(self):
        messagebox.showerror("Download failed", f"{self.task.url}\n\n{self.task.error}", parent=self.app)

    # --- rendering
    def refresh(self):
        t = self.task
        sig = (t.state, t.title, round(t.progress or 0, 3), t.progress is None, int(t.speed or 0) // 20000,
               t.eta, t.status, t.item_index, t.downloaded // 500000, len(t.files))
        if sig == self._sig:
            return
        self._sig = sig

        title = t.title or t.url
        self.title.configure(text=title if len(title) <= 95 else title[:92] + "…")
        state = t.state
        parts = [t.platform[0], t.preset.replace(" · ", " ")]
        items = (f"item {t.item_index}" + (f" of {t.item_count}" if t.item_count else "")) if t.item_index else ""
        meta_color, bar_color = MUTED, ACCENT

        if state == "downloading":
            if t.progress is not None and t.total:
                parts.append(f"{t.progress * 100:.0f}%  ·  {fmt_bytes(t.downloaded)} of {fmt_bytes(t.total)}")
            else:
                parts.append(f"{fmt_bytes(t.downloaded)} received")
            parts += [p for p in (items, fmt_eta(t.eta)) if p]
        elif state in ("starting", "processing"):
            parts += [p for p in (t.status or "Working…", items) if p]
            bar_color = AMBER
        elif state == "done":
            n = len(t.files)
            parts.append(f"{n} file{'s' if n != 1 else ''}  ·  {fmt_bytes(t.total)}")
            bar_color = GREEN
        elif state == "error":
            parts.append(re.split(r"(?<=[.!?])\s", t.status or "Failed")[0][:110])
            meta_color = bar_color = RED
        elif state == "paused":
            parts.append("Paused" + (f" at {t.progress * 100:.0f}%" if t.progress else ""))
            bar_color = FAINT
        elif state == "cancelled":
            parts.append("Cancelled")
            bar_color = FAINT
        else:
            parts.append("Waiting")
            bar_color = FAINT
        self.meta.configure(text="   ·   ".join(parts), text_color=meta_color)
        self.title.configure(text_color=MUTED if state == "cancelled" else TEXT)

        want_indet = state in ("starting", "processing") or (state == "downloading" and t.progress is None)
        if want_indet != self._indeterminate:
            self._indeterminate = want_indet
            if want_indet:
                self.bar.configure(mode="indeterminate")
                self.bar.start()
            else:
                self.bar.stop()
                self.bar.configure(mode="determinate")
        self.bar.configure(progress_color=bar_color)
        if not want_indet:
            self.bar.set(1.0 if state in ("done", "error") else (t.progress or 0))

        self.speed.configure(text=fmt_speed(t.speed) if state == "downloading" else
                             ("Done" if state == "done" else ""),
                             text_color=GREEN if state == "done" else TEXT)

        if t.active or state == "queued":
            self.b_main.configure(text=IC["pause"])
            self.t_main.text = "Pause"
        elif state == "paused":
            self.b_main.configure(text=IC["play"])
            self.t_main.text = "Resume"
        else:
            self.b_main.configure(text=IC["retry"])
            self.t_main.text = "Try again"
        if state == "done":
            self.b_main.grid_remove()
        else:
            self.b_main.grid(row=0, column=1)
        if state == "error":
            self.b_info.grid(row=0, column=0)
        else:
            self.b_info.grid_remove()
        self.t_close.text = "Cancel" if (t.active or state == "queued") else "Remove from list"


# =========================================================================== settings

class SettingsWindow(ctk.CTkToplevel):
    def __init__(self, app):
        super().__init__(app)
        self.app = app
        s = app.settings
        self.title("Settings")
        self.geometry("580x660")
        self.minsize(520, 420)
        self.configure(fg_color=BG)
        self.transient(app)
        self.after(150, self._set_icon)

        body = ctk.CTkScrollableFrame(self, fg_color=BG)
        body.pack(fill="both", expand=True, padx=6, pady=(6, 0))
        self.body = body

        # --- downloads
        self._heading("Downloads")
        r = self._row("Save to")
        self.v_dir = tk.StringVar(value=s.download_dir)
        button(r, "Change", self._pick_dir, width=76, height=30).pack(side="right")
        self._sub(textvariable=self.v_dir)

        self.v_conc = self._slider("Simultaneous downloads", "How many links download at once.", 1, 10, s.max_concurrent)
        self.v_conn = self._slider("Connections per file",
                                   "Parallel connections for every download. More is usually faster. "
                                   "No speed cap is ever applied.", 1, 32, s.connections)
        self.v_sub = self._switch("Sort into folders by site", s.site_subfolders, "MediaGrab\\Instagram, MediaGrab\\YouTube …")
        self.v_pl = self._switch("Download entire playlists and profiles", s.full_playlists,
                                 "When off, a video link that is part of a playlist grabs just that video.")
        self.v_resume = self._switch("Resume unfinished downloads on launch", s.resume_on_start)
        self.v_sound = self._switch("Play a sound when the queue finishes", s.sound_on_finish)

        # --- login
        self._heading("Logged-in content", "Needed for Instagram stories, private accounts and age-restricted videos.")
        r = self._row("Use my login from", "Firefox is the most reliable. Chrome / Edge must be fully closed, "
                                           "and may still refuse, in which case use a cookies.txt export.")
        self.v_browser = tk.StringVar(value=s.cookies_browser.capitalize() if s.cookies_browser != "None" else "None")
        ctk.CTkOptionMenu(r, values=COOKIE_BROWSERS, variable=self.v_browser, width=120, height=30, corner_radius=6,
                          fg_color=SURFACE2, button_color=SURFACE2, button_hover_color=HOVER, text_color=TEXT,
                          font=(F, 12), dropdown_font=(F, 12)).pack(side="right")
        r = self._row("cookies.txt file", "Optional. Takes priority over the browser option.")
        self.v_cookie = tk.StringVar(value=s.cookies_file)
        button(r, "Clear", lambda: self.v_cookie.set(""), width=60, height=30).pack(side="right", padx=(6, 0))
        button(r, "Browse", self._pick_cookie, width=76, height=30).pack(side="right")
        self._sub(textvariable=self.v_cookie)

        # --- appearance
        self._heading("Appearance")
        r = self._row("Theme")
        self.v_theme = tk.StringVar(value=s.appearance)
        ctk.CTkSegmentedButton(r, values=["Dark", "Light", "System"], variable=self.v_theme, corner_radius=6,
                               fg_color=SURFACE2, unselected_color=SURFACE2, unselected_hover_color=HOVER,
                               selected_color=HOVER, selected_hover_color=HOVER, text_color=TEXT,
                               font=(F, 12), command=self._theme_preview).pack(side="right")

        # --- maintenance
        v = engine_versions()
        self._heading("Engine", f"MediaGrab {APP_VERSION}   ·   yt-dlp {v['yt-dlp']}   ·   "
                                f"gallery-dl {v['gallery-dl']}   ·   ffmpeg {v['ffmpeg']}")
        r = ctk.CTkFrame(body, fg_color="transparent")
        r.pack(fill="x", padx=16, pady=(4, 4))
        self.b_update = button(r, "Update engines", self._update_engines, width=120, height=30)
        self.b_update.pack(side="left")
        button(r, "Open log", lambda: os.startfile(LOG_FILE) if os.path.exists(LOG_FILE) else None,
               width=80, height=30).pack(side="left", padx=6)
        button(r, "Restart app", app.restart, width=90, height=30).pack(side="left")
        self.l_update = self._sub(text="Sites change often. If a site stops working, update the engines.")

        foot = ctk.CTkFrame(self, fg_color=SURFACE, corner_radius=0, height=56)
        foot.pack(fill="x", side="bottom")
        ctk.CTkFrame(foot, height=1, fg_color=BORDER, corner_radius=0).pack(fill="x", side="top")
        button(foot, "Save", self._save, primary=True, width=90).pack(side="right", padx=(6, 16), pady=11)
        button(foot, "Cancel", self._cancel, width=80).pack(side="right", pady=11)
        self.protocol("WM_DELETE_WINDOW", self._cancel)
        self.bind("<Escape>", lambda e: self._cancel())
        self.after(50, self.grab_set)

    # --- builders
    def _heading(self, text, sub=None):
        ctk.CTkLabel(self.body, text=text, font=(FD, 15, "bold"), text_color=TEXT, anchor="w") \
            .pack(fill="x", padx=16, pady=(20, 0 if sub else 4))
        if sub:
            ctk.CTkLabel(self.body, text=sub, font=(F, 11), text_color=MUTED, anchor="w", justify="left",
                         wraplength=500).pack(fill="x", padx=16, pady=(0, 6))
        ctk.CTkFrame(self.body, height=1, fg_color=BORDER, corner_radius=0).pack(fill="x", padx=16, pady=(2, 4))

    def _row(self, label, hint=None):
        r = ctk.CTkFrame(self.body, fg_color="transparent")
        r.pack(fill="x", padx=16, pady=7)
        left = ctk.CTkFrame(r, fg_color="transparent")
        left.pack(side="left", fill="x", expand=True)
        ctk.CTkLabel(left, text=label, anchor="w", height=20, font=(F, 12), text_color=TEXT).pack(fill="x")
        if hint:
            ctk.CTkLabel(left, text=hint, anchor="w", justify="left", height=16, font=(F, 11), text_color=MUTED,
                         wraplength=300).pack(fill="x", pady=(2, 0))
        return r

    def _sub(self, **kw):
        l = ctk.CTkLabel(self.body, anchor="w", justify="left", font=(F, 11), text_color=MUTED, wraplength=500, **kw)
        l.pack(fill="x", padx=16, pady=(0, 6))
        return l

    def _slider(self, label, hint, lo, hi, value):
        r = self._row(label, hint)
        var = tk.IntVar(value=value)
        num = ctk.CTkLabel(r, text=str(value), width=28, anchor="e", text_color=TEXT, font=(F, 12, "bold"))
        num.pack(side="right")
        ctk.CTkSlider(r, from_=lo, to=hi, number_of_steps=hi - lo, width=150, variable=var, height=16,
                      button_color=TEXT, button_hover_color=TEXT, progress_color=ACCENT, fg_color=SURFACE2,
                      command=lambda v: num.configure(text=str(int(v)))).pack(side="right", padx=8)
        return var

    def _switch(self, label, value, hint=None):
        r = self._row(label, hint)
        var = tk.BooleanVar(value=value)
        ctk.CTkSwitch(r, text="", variable=var, width=40, switch_width=36, switch_height=18,
                      progress_color=ACCENT, button_color=("#FFFFFF", "#ECECEC"), fg_color=HOVER).pack(side="right")
        return var

    def _set_icon(self):
        try:
            self.iconbitmap(resource_path("assets", "icon.ico"))
        except Exception:
            pass

    # --- handlers
    def _theme_preview(self, v):
        ctk.set_appearance_mode(v)

    def _pick_dir(self):
        d = filedialog.askdirectory(parent=self, initialdir=self.v_dir.get())
        if d:
            self.v_dir.set(os.path.normpath(d))

    def _pick_cookie(self):
        f = filedialog.askopenfilename(parent=self, filetypes=[("Cookies", "*.txt"), ("All files", "*.*")])
        if f:
            self.v_cookie.set(os.path.normpath(f))

    def _update_engines(self):
        if FROZEN:
            self.l_update.configure(text="You're running the packaged .exe — rebuild it with build.bat to get "
                                         "the newest yt-dlp and gallery-dl.")
            return
        self.b_update.configure(state="disabled", text="Updating…")
        self.l_update.configure(text="Fetching the newest yt-dlp and gallery-dl…")
        py = os.path.join(os.path.dirname(sys.executable), "python.exe")

        def work():
            r = subprocess.run([py, "-m", "pip", "install", "-U", "yt-dlp[default]", "gallery-dl"],
                               capture_output=True, text=True, creationflags=NO_WINDOW)
            msg = "Updated. Restart the app to use the new engines." if r.returncode == 0 else \
                "Update failed:\n" + (r.stderr or r.stdout)[-400:]
            self.app.after(0, lambda: self._update_done(msg))

        threading.Thread(target=work, daemon=True).start()

    def _update_done(self, msg):
        if self.winfo_exists():
            self.b_update.configure(state="normal", text="Update engines")
            self.l_update.configure(text=msg)

    def _cancel(self):
        ctk.set_appearance_mode(self.app.settings.appearance)
        self.destroy()

    def _save(self):
        s = self.app.settings
        s.download_dir = self.v_dir.get()
        s.max_concurrent = int(self.v_conc.get())
        s.connections = int(self.v_conn.get())
        s.site_subfolders = self.v_sub.get()
        s.full_playlists = self.v_pl.get()
        s.resume_on_start = self.v_resume.get()
        s.sound_on_finish = self.v_sound.get()
        b = self.v_browser.get()
        s.cookies_browser = "None" if b == "None" else b.lower()
        s.cookies_file = self.v_cookie.get()
        s.appearance = self.v_theme.get()
        s.save()
        self.app.on_settings_changed()
        self.destroy()


# =========================================================================== main window

class App(ctk.CTk):
    FILTERS = ("All", "Active", "Completed", "Failed")

    def __init__(self, manager, settings):
        ctk.set_appearance_mode(settings.appearance)
        super().__init__(fg_color=BG)
        self.manager, self.settings = manager, settings
        self.rows = {}
        self._order = None
        self._filter = "All"
        self._last_clip = None
        self._toast_job = None
        self._ph_on = False

        self.title(APP_NAME)
        self.geometry("1080x720")
        self.minsize(860, 560)
        try:
            self.iconbitmap(resource_path("assets", "icon.ico"))
        except Exception:
            pass

        self._build_header()
        self._build_input()
        self._build_footer()
        self._build_queue()

        self.manager.on_all_finished = lambda: self.after(0, self._all_finished)
        self.protocol("WM_DELETE_WINDOW", self.on_close)
        self.bind_all("<Control-Return>", lambda e: self.start_download())
        self.bind_all("<F5>", lambda e: self.refresh())
        self.after(250, self._tick)
        self.after(1000, self._clipboard_tick)
        self.after(60000, self._autosave)
        if not manager.ffmpeg_dir:
            self.toast("ffmpeg isn't ready, so merging and MP3 conversion won't work. Connect to the internet "
                       "and press Refresh.", error=True, ms=12000)

    # ----- layout
    def _build_header(self):
        h = ctk.CTkFrame(self, fg_color="transparent")
        h.pack(fill="x", padx=28, pady=(20, 14))
        ctk.CTkLabel(h, text="mediagrab", font=(FD, 22, "bold"), text_color=TEXT).pack(side="left")
        ctk.CTkLabel(h, text=f"v{APP_VERSION}", font=(F, 11), text_color=FAINT).pack(side="left", padx=(8, 0), pady=(6, 0))

        b = ghost(h, "Settings", self.open_settings)
        b.pack(side="right")
        ghost(h, "Open folder", self.open_folder).pack(side="right", padx=2)
        rb = ghost(h, "↻  Refresh", self.refresh, text_color=TEXT)
        rb.pack(side="right", padx=2)
        Tooltip(rb, "Stuck or laggy? Restarts stalled downloads, re-initialises the download engine and "
                    "clears its cache. Your queue is kept. (F5)")

    def _build_input(self):
        card = ctk.CTkFrame(self, fg_color=SURFACE, corner_radius=10, border_width=1, border_color=BORDER)
        card.pack(fill="x", padx=28)
        card.grid_columnconfigure(0, weight=1)

        self.txt = ctk.CTkTextbox(card, height=64, corner_radius=0, fg_color=SURFACE, border_width=0,
                                  text_color=TEXT, font=(F, 13), wrap="none", activate_scrollbars=False)
        self.txt.grid(row=0, column=0, columnspan=4, sticky="ew", padx=12, pady=(10, 0))
        self._placeholder = "Paste links here, one per line"
        self._show_placeholder()
        self.txt.bind("<FocusIn>", lambda e: self._hide_placeholder())
        self.txt.bind("<FocusOut>", lambda e: self._show_placeholder())
        self.txt.bind("<Button-3>", self._text_menu)

        ctk.CTkFrame(card, height=1, fg_color=BORDER, corner_radius=0).grid(row=1, column=0, columnspan=4,
                                                                          sticky="ew", padx=1)
        bar = ctk.CTkFrame(card, fg_color="transparent")
        bar.grid(row=2, column=0, columnspan=4, sticky="ew", padx=10, pady=10)

        self.l_dir = ctk.CTkButton(bar, text="", command=self.change_dir, fg_color="transparent",
                                   hover_color=HOVER, text_color=MUTED, font=(F, 11), height=30, corner_radius=6,
                                   anchor="w")
        self.l_dir.pack(side="left")
        Tooltip(self.l_dir, "Where files are saved. Click to change.")
        self._update_dir_label()

        self.b_go = button(bar, "Download", self.start_download, primary=True, width=120, height=34)
        self.b_go.pack(side="right")
        Tooltip(self.b_go, "Ctrl+Enter")
        preset = self.settings.last_preset if self.settings.last_preset in PRESETS else DEFAULT_PRESET
        self.v_preset = tk.StringVar(value=preset)
        ctk.CTkOptionMenu(bar, values=list(PRESETS), variable=self.v_preset, width=230, height=34, corner_radius=6,
                          fg_color=SURFACE2, button_color=SURFACE2, button_hover_color=HOVER, text_color=TEXT,
                          font=(F, 12), dropdown_font=(F, 12), dropdown_fg_color=SURFACE,
                          dropdown_hover_color=HOVER, dropdown_text_color=TEXT,
                          command=self._preset_changed).pack(side="right", padx=8)
        button(bar, "Paste", self.paste, width=70).pack(side="right")

        opts = ctk.CTkFrame(self, fg_color="transparent")
        opts.pack(fill="x", padx=28, pady=(8, 0))
        self.v_clip = tk.BooleanVar(value=self.settings.watch_clipboard)
        sw = ctk.CTkSwitch(opts, text="Grab links I copy automatically", variable=self.v_clip, font=(F, 11),
                           text_color=MUTED, switch_width=30, switch_height=16, progress_color=ACCENT,
                           button_color=("#FFFFFF", "#ECECEC"), fg_color=HOVER, command=self._clip_toggled)
        sw.pack(side="left")
        Tooltip(sw, "While on, any link you copy anywhere (Ctrl+C) is added to the queue with the selected format.")

    def _build_queue(self):
        bar = ctk.CTkFrame(self, fg_color="transparent")
        bar.pack(fill="x", padx=28, pady=(22, 0))
        self.tabs = {}
        for name in self.FILTERS:
            b = ctk.CTkButton(bar, text=name, width=0, height=30, corner_radius=6, fg_color="transparent",
                              hover_color=HOVER, font=(F, 12), command=lambda n=name: self._set_filter(n))
            b.pack(side="left", padx=(0, 2))
            self.tabs[name] = b
        self._paint_tabs()

        ghost(bar, "Clear finished", self.manager.clear_finished).pack(side="right")
        ghost(bar, "Resume all", self.manager.resume_all).pack(side="right")
        ghost(bar, "Pause all", self.manager.pause_all).pack(side="right")

        wrap = ctk.CTkFrame(self, fg_color=SURFACE, corner_radius=10, border_width=1, border_color=BORDER)
        wrap.pack(fill="both", expand=True, padx=28, pady=(8, 16))
        self.list = ctk.CTkScrollableFrame(wrap, fg_color=SURFACE, corner_radius=0)
        self.list.pack(fill="both", expand=True, padx=2, pady=2)

        self.empty = ctk.CTkFrame(self.list, fg_color="transparent")
        ctk.CTkLabel(self.empty, text="No downloads yet", font=(FD, 16, "bold"), text_color=TEXT) \
            .pack(pady=(90, 4))
        ctk.CTkLabel(self.empty, text="Paste a link from YouTube, Instagram, TikTok, X, Facebook, Reddit, "
                                      "SoundCloud, Pinterest\nor about 1,800 other sites, pick a format, and hit "
                                      "Download.", font=(F, 12), text_color=MUTED, justify="center").pack()
        ctk.CTkLabel(self.empty, text="Ctrl+Enter  download      F5  refresh", font=(F, 11),
                     text_color=FAINT).pack(pady=(14, 0))

    def _build_footer(self):
        f = ctk.CTkFrame(self, fg_color=SURFACE, corner_radius=0, height=32)
        f.pack(fill="x", side="bottom")
        ctk.CTkFrame(f, height=1, fg_color=BORDER, corner_radius=0).pack(fill="x", side="top")
        self.l_speed = ctk.CTkLabel(f, text="", font=(F, 11, "bold"), text_color=ACCENT)
        self.l_speed.pack(side="left", padx=(28, 0), pady=5)
        self.l_stats = ctk.CTkLabel(f, text="", font=(F, 11), text_color=MUTED, anchor="w")
        self.l_stats.pack(side="left", padx=14)
        self.l_toast = ctk.CTkLabel(f, text="", font=(F, 11), text_color=TEXT, anchor="e")
        self.l_toast.pack(side="right", padx=28)

    def _paint_tabs(self):
        for name, b in self.tabs.items():
            on = name == self._filter
            b.configure(text_color=TEXT if on else MUTED, fg_color=SURFACE2 if on else "transparent",
                        font=(F, 12, "bold") if on else (F, 12))

    # ----- input helpers
    def _text(self):
        return "" if self._ph_on else self.txt.get("1.0", "end")

    def _show_placeholder(self):
        if self._ph_on or self.txt.get("1.0", "end").strip():
            return
        self._ph_on = True
        self.txt.delete("1.0", "end")
        self.txt.insert("1.0", self._placeholder)
        self.txt.configure(text_color=FAINT)

    def _hide_placeholder(self):
        if self._ph_on:
            self._ph_on = False
            self.txt.delete("1.0", "end")
            self.txt.configure(text_color=TEXT)

    def _text_menu(self, e):
        m = tk.Menu(self, tearoff=0)
        m.add_command(label="Paste", command=self.paste)
        m.add_command(label="Clear", command=lambda: (self._hide_placeholder(), self.txt.delete("1.0", "end")))
        m.tk_popup(e.x_root, e.y_root)

    def paste(self):
        try:
            clip = self.clipboard_get()
        except tk.TclError:
            clip = ""
        if not clip:
            return
        self._hide_placeholder()
        cur = self.txt.get("1.0", "end").strip()
        self.txt.insert("end", ("\n" if cur else "") + clip.strip())
        self.txt.focus_set()

    def _preset_changed(self, value):
        self.settings.last_preset = value
        self.settings.save()

    def _update_dir_label(self):
        d = self.settings.download_dir
        self.l_dir.configure(text=f"Save to  {d if len(d) < 60 else '…' + d[-58:]}")

    def change_dir(self):
        d = filedialog.askdirectory(parent=self, initialdir=self.settings.download_dir)
        if d:
            self.settings.download_dir = os.path.normpath(d)
            self.settings.save()
            self._update_dir_label()

    def _clip_toggled(self):
        self.settings.watch_clipboard = bool(self.v_clip.get())
        self.settings.save()
        try:
            self._last_clip = self.clipboard_get()
        except tk.TclError:
            self._last_clip = ""

    # ----- actions
    def start_download(self):
        urls = extract_urls(self._text())
        if not urls:
            self.toast("Paste at least one link first.", error=True)
            return
        self.manager.add(urls, self.v_preset.get())
        self.txt.delete("1.0", "end")
        if self.focus_get() is not self.txt._textbox:
            self._show_placeholder()
        self.toast(f"Added {len(urls)} download{'s' if len(urls) > 1 else ''}")
        if self._filter in ("Completed", "Failed"):
            self._set_filter("All")

    def refresh(self):
        report = self.manager.refresh()
        for row in self.rows.values():
            row.destroy()
        self.rows.clear()
        self._order = None
        self.manager.changed = True
        self.update_idletasks()
        self.toast(f"Refreshed: {report}")

    def open_folder(self):
        os.makedirs(self.settings.download_dir, exist_ok=True)
        os.startfile(self.settings.download_dir)

    def open_settings(self):
        SettingsWindow(self)

    def on_settings_changed(self):
        self._update_dir_label()
        self.v_clip.set(self.settings.watch_clipboard)
        self.manager._pump()
        self.toast("Settings saved")

    def restart(self):
        self.manager.shutdown()
        args = [sys.executable] if FROZEN else [sys.executable, os.path.join(APP_DIR, "main.py")]
        subprocess.Popen(args, cwd=APP_DIR)
        self.destroy()

    def on_close(self):
        if self.manager.stats()["active"]:
            if not messagebox.askyesno(APP_NAME, "Downloads are still running.\n\nQuit anyway? They'll be paused "
                                                 "and pick up where they left off next time.", parent=self):
                return
        self.manager.shutdown()
        self.destroy()

    def toast(self, msg, error=False, ms=4000):
        self.l_toast.configure(text=msg, text_color=RED if error else TEXT)
        if self._toast_job:
            self.after_cancel(self._toast_job)
        self._toast_job = self.after(ms, lambda: self.l_toast.configure(text=""))

    def _all_finished(self):
        st = self.manager.stats()
        self.toast(f"Queue finished: {st['done']} done" + (f", {st['failed']} failed" if st["failed"] else ""))
        if self.settings.sound_on_finish:
            try:
                import winsound
                winsound.MessageBeep(winsound.MB_OK)
            except Exception:
                pass

    def _set_filter(self, value):
        self._filter = value
        self._paint_tabs()
        self.manager.changed = True

    def _matches(self, t):
        f = self._filter
        if f == "Active":
            return t.active or t.state in ("queued", "paused")
        if f == "Completed":
            return t.state == "done"
        if f == "Failed":
            return t.state in ("error", "cancelled")
        return True

    # ----- periodic
    def _tick(self):
        try:
            self._sync_rows()
            st = self.manager.stats()
            self.l_speed.configure(text=f"↓ {fmt_speed(st['speed'])}" if st["speed"] else "")
            parts = [f"{st['active']} active", f"{st['queued']} queued", f"{st['done']} done"]
            if st["failed"]:
                parts.append(f"{st['failed']} failed")
            self.l_stats.configure(text="   ·   ".join(parts))
        except Exception:
            import logging
            logging.getLogger("mediagrab").exception("ui tick")
        self.after(300, self._tick)

    def _sync_rows(self):
        m = self.manager
        with m.lock:
            tasks = list(m.tasks)
            changed, m.changed = m.changed, False
        visible = [t for t in reversed(tasks) if self._matches(t)]  # newest first
        ids = {t.id for t in tasks}
        for tid in [k for k in self.rows if k not in ids]:
            self.rows.pop(tid).destroy()
            changed = True
        order = [t.id for t in visible]
        if changed or order != self._order:
            self._order = order
            for r in self.rows.values():
                r.pack_forget()
            self.empty.pack_forget()
            for t in visible:
                row = self.rows.get(t.id)
                if row is None:
                    row = self.rows[t.id] = TaskRow(self.list, self, t)
                row.pack(fill="x")
            if not visible:
                self.empty.pack(fill="both", expand=True)
        for t in visible:
            self.rows[t.id].refresh()

    def _clipboard_tick(self):
        if self.v_clip.get():
            try:
                clip = self.clipboard_get()
            except tk.TclError:
                clip = ""
            if clip and clip != self._last_clip:
                self._last_clip = clip
                known = {t.url for t in self.manager.tasks}
                urls = [u for u in extract_urls(clip) if u not in known]
                if urls:
                    self.manager.add(urls, self.v_preset.get())
                    self.toast(f"Grabbed from clipboard: {urls[0][:60]}")
        self.after(1000, self._clipboard_tick)

    def _autosave(self):
        self.manager.save_queue()
        self.after(60000, self._autosave)
