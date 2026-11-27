"use strict";
/* MediaGrab front end. All engine work happens in Python; this file renders state and forwards clicks. */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
let api = null;
let boot = null;
let filter = "all";
let lastTasks = [];
const rows = new Map();          // task id -> { el, sig, open }
const openErrors = new Set();

// ---------------------------------------------------------------- formatting
function fmtBytes(n) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return i < 2 ? `${Math.round(n)} ${u[i]}` : `${n.toFixed(1)} ${u[i]}`;
}
const fmtSpeed = b => (b > 0 ? `${fmtBytes(b)}/s` : "");
function fmtEta(s) {
  if (s == null || s < 0) return "";
  s = Math.floor(s);
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${String(Math.floor(s % 3600 / 60)).padStart(2, "0")}m left`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} left`;
}
const presetLabel = p => p === "Auto · Best quality" ? "Best available" : p.replace(/^(Video|Audio|Images) · /, "").replace(/ · /g, " ");
const isActive = t => ["starting", "downloading", "processing"].includes(t.state);

// ---------------------------------------------------------------- toast & banner
let toastTimer = 0;
function toast(msg, error = false, ms = 4500) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.toggle("error", error);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.textContent = ""; }, ms);
}
function banner(msg, error = false) {
  const el = $("#banner");
  el.hidden = !msg;
  el.textContent = msg || "";
  el.classList.toggle("error", error);
}

// ---------------------------------------------------------------- theme
const media = matchMedia("(prefers-color-scheme: dark)");
function applyTheme(mode) {
  const dark = mode === "Dark" || (mode === "System" && media.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  try { localStorage.setItem("mg-theme", mode); } catch {}
}
media.addEventListener("change", () => boot && applyTheme(boot.settings.appearance));

// ---------------------------------------------------------------- composer
function fillPresets() {
  const sel = $("#preset");
  const groups = {};
  for (const p of boot.presets) {
    const g = (p.match(/^(Video|Audio|Images)/) || [null, "Quick"])[1];
    (groups[g] ||= []).push(p);
  }
  for (const [g, list] of Object.entries(groups)) {
    const og = document.createElement("optgroup");
    og.label = g;
    for (const p of list) og.append(new Option(presetLabel(p), p));
    sel.append(og);
  }
  sel.value = boot.presets.includes(boot.settings.last_preset) ? boot.settings.last_preset : boot.default_preset;
}
function showDir() {
  const d = boot.settings.download_dir;
  $("#btn-dir").textContent = d;      /* rtl + ellipsis keeps the end of long paths visible */
  $("#btn-dir").title = `${d}\nClick to change where files are saved`;
  $("#s-dir").textContent = d;
}

async function startDownload() {
  const ta = $("#links");
  if (!ta.value.trim()) { toast("Paste at least one link first.", true); ta.focus(); return; }
  const btn = $("#btn-go");
  btn.disabled = true;
  try {
    const r = await api.add(ta.value, $("#preset").value);
    if (!r.ok) { toast("No links found. Links start with http:// or https://", true); return; }
    ta.value = "";
    toast(`Added ${r.added} download${r.added > 1 ? "s" : ""}`);
    if (filter === "done" || filter === "failed") setFilter("all");
    poll();
  } catch (e) { toast("Couldn't add the links: " + e, true); }
  finally { btn.disabled = false; }
}

async function pasteLinks() {
  const text = (await api.paste_text()) || "";
  if (!text.trim()) { toast("Your clipboard is empty.", true); return; }
  const ta = $("#links");
  ta.value = (ta.value.trim() ? ta.value.trimEnd() + "\n" : "") + text.trim();
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

async function pickDir() {
  const d = await api.pick_folder();
  if (d) await saveSetting("download_dir", d);
}

// ---------------------------------------------------------------- queue rendering
const matches = t => filter === "all" ? true
  : filter === "active" ? isActive(t) || t.state === "queued" || t.state === "paused"
  : filter === "done" ? t.state === "done"
  : t.state === "error" || t.state === "cancelled";

function iconBtn(icon, label, cls = "") {
  const b = document.createElement("button");
  b.className = "icon-btn " + cls;
  b.innerHTML = `<svg aria-hidden="true"><use href="#i-${icon}"/></svg>`;
  b.setAttribute("aria-label", label);
  b.title = label;
  return b;
}

function makeRow(t) {
  const el = document.createElement("div");
  el.className = "row";
  el.dataset.id = t.id;
  el.innerHTML = `
    <div class="site mono"><i></i><b></b></div>
    <div class="main"><div class="title"></div><div class="meta"></div></div>
    <div class="readout mono"></div>
    <div class="actions"></div>
    <div class="bar"><i></i></div>
    <div class="row-pad"></div>`;
  const acts = $(".actions", el);
  const why = iconBtn("info", "Why it failed");
  const main = iconBtn("pause", "Pause");
  const reveal = iconBtn("folder", "Show in folder");
  const close = iconBtn("close", "Cancel", "danger");
  acts.append(why, main, reveal, close);
  why.onclick = () => { openErrors.has(t.id) ? openErrors.delete(t.id) : openErrors.add(t.id); rows.get(t.id).sig = ""; renderList(); };
  main.onclick = () => act(t.id, main.dataset.action);
  reveal.onclick = () => act(t.id, "reveal");
  close.onclick = () => act(t.id, close.dataset.action);
  return { el, sig: "", why, main, close };
}

function metaParts(t) {
  const items = t.item_index ? `item ${t.item_index}${t.item_count ? " of " + t.item_count : ""}` : "";
  switch (t.state) {
    case "downloading":
      return [t.progress != null && t.total ? `${fmtBytes(t.downloaded)} of ${fmtBytes(t.total)}` : `${fmtBytes(t.downloaded)} received`,
              items, fmtEta(t.eta)];
    case "starting": case "processing": return [t.status || "Working", items];
    case "done": return [`${t.files} file${t.files !== 1 ? "s" : ""}`, fmtBytes(t.total)];
    case "error": return [(t.status || "Failed").split(/(?<=[.!?])\s/)[0]];
    case "paused": return ["Paused" + (t.progress ? ` at ${Math.round(t.progress * 100)}%` : "")];
    case "cancelled": return ["Cancelled"];
    default: return ["Waiting for a free slot"];
  }
}

function updateRow(r, t) {
  const sig = [t.state, t.title, t.progress == null ? -1 : Math.round(t.progress * 1000), Math.round(t.speed / 20000),
               t.eta, t.status, t.item_index, Math.round(t.downloaded / 300000), t.files, openErrors.has(t.id)].join("|");
  if (sig === r.sig) return;
  r.sig = sig;
  const el = r.el;
  el.className = `row ${t.state}`;
  $(".site i", el).style.background = t.color;
  $(".site b", el).textContent = t.platform;
  const title = t.title || t.url;
  $(".title", el).textContent = title;
  $(".title", el).title = title;

  const meta = $(".meta", el);
  meta.replaceChildren();
  const fmt = document.createElement("span");
  fmt.className = "fmt";
  fmt.textContent = presetLabel(t.preset);
  meta.append(fmt);
  for (const p of metaParts(t).filter(Boolean)) {
    const d = document.createElement("span"); d.className = "dot"; d.textContent = "/";
    meta.append(d, p);
  }

  const ro = $(".readout", el);
  if (t.state === "downloading") ro.innerHTML = `${fmtSpeed(t.speed) || "&nbsp;"}<span class="pct">${t.progress != null ? Math.round(t.progress * 100) + "%" : ""}</span>`;
  else ro.textContent = t.state === "done" ? "Done" : "";

  const indet = t.state === "starting" || t.state === "processing" || (t.state === "downloading" && t.progress == null);
  const bar = $(".bar", el);
  bar.classList.toggle("indet", indet);
  $(".bar i", el).style.width = indet ? "" : `${(["done", "error"].includes(t.state) ? 1 : (t.progress || 0)) * 100}%`;

  const running = isActive(t) || t.state === "queued";
  const [action, label, icon] = running ? ["pause", "Pause", "pause"]
    : t.state === "paused" ? ["resume", "Resume", "play"] : ["resume", "Try again", "retry"];
  r.main.dataset.action = action;
  r.main.setAttribute("aria-label", label);
  r.main.title = label;
  $("use", r.main).setAttribute("href", "#i-" + icon);
  r.main.hidden = t.state === "done";
  r.why.hidden = t.state !== "error";
  r.why.setAttribute("aria-expanded", openErrors.has(t.id));
  r.close.dataset.action = running ? "cancel" : "remove";
  const closeLabel = running ? "Cancel" : "Remove from list";
  r.close.setAttribute("aria-label", closeLabel);
  r.close.title = closeLabel;

  let det = $(".err-detail", el);
  if (t.state === "error" && openErrors.has(t.id)) {
    if (!det) { det = document.createElement("div"); det.className = "err-detail"; $(".bar", el).after(det); }
    det.innerHTML = "";
    const u = document.createElement("span"); u.className = "url mono"; u.textContent = t.url;
    det.append(u, t.error || t.status || "Unknown error");
  } else if (det) det.remove();
}

function renderList() {
  const list = $("#list");
  const visible = lastTasks.filter(matches);
  const ids = new Set(lastTasks.map(t => t.id));
  for (const [id, r] of rows) if (!ids.has(id)) { r.el.remove(); rows.delete(id); openErrors.delete(id); }

  // place rows in order without re-creating them (keeps hover, focus and scroll position)
  let anchor = $("#state-empty");
  for (const t of visible) {
    let r = rows.get(t.id);
    if (!r) { r = makeRow(t); rows.set(t.id, r); }
    if (anchor.nextElementSibling !== r.el) anchor.after(r.el);
    anchor = r.el;
    updateRow(r, t);
  }
  const shown = new Set(visible.map(t => t.id));
  for (const [id, r] of rows) if (!shown.has(id) && r.el.isConnected) r.el.remove();

  $("#state-loading").hidden = true;
  const empty = $("#state-empty");
  empty.hidden = visible.length > 0;
  if (!visible.length) {
    const copy = {
      all: ["Nothing here yet", "Paste a link above, pick a format and press Download. Files land in your downloads folder, sorted by site."],
      active: ["Nothing is downloading", "Downloads that are running, waiting or paused show up here."],
      done: ["No finished downloads", "Finished files appear here. Use the folder button on a row to jump to the file."],
      failed: ["No failures", "If a link can't be downloaded, it shows up here with the reason and a Try again button."],
    }[filter];
    $("#empty-title").textContent = copy[0];
    $("#empty-text").textContent = copy[1];
    $(".keys", empty).hidden = filter !== "all";
  }
  list.setAttribute("aria-busy", "false");
}

function renderCounts(tasks) {
  const n = { all: tasks.length, active: 0, done: 0, failed: 0 };
  for (const t of tasks) {
    if (isActive(t) || t.state === "queued" || t.state === "paused") n.active++;
    else if (t.state === "done") n.done++;
    else if (t.state === "error" || t.state === "cancelled") n.failed++;
  }
  for (const b of $$("[role=tab]")) $(".count", b).textContent = n[b.dataset.filter] || "";
}

function renderStats(st) {
  $("#total-speed").textContent = st.speed ? `↓ ${fmtSpeed(st.speed)}` : "";
  const parts = [`${st.active} active`, `${st.queued} waiting`, `${st.done} done`];
  if (st.failed) parts.push(`${st.failed} failed`);
  $("#stats").textContent = parts.join("  /  ");
}

function setFilter(f) {
  filter = f;
  for (const b of $$("[role=tab]")) {
    const on = b.dataset.filter === f;
    b.setAttribute("aria-selected", on);
    b.tabIndex = on ? 0 : -1;
  }
  renderList();
}

async function act(id, action) {
  try { await api.act(id, action); poll(); }
  catch (e) { toast("That didn't work: " + e, true); }
}

// ---------------------------------------------------------------- polling
let polling = false;
let failures = 0;
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const s = await api.state();
    failures = 0;
    if ($("#banner").classList.contains("error")) banner(boot.ffmpeg ? "" : FFMPEG_MSG);
    lastTasks = s.tasks;
    renderList();
    renderCounts(s.tasks);
    renderStats(s.stats);
    for (const ev of s.events) toast(ev.text, ev.kind === "error", 7000);
  } catch (e) {
    if (++failures === 5) banner("Lost contact with the download engine. Press F5, or restart MediaGrab from Settings.", true);
  } finally { polling = false; }
}
const FFMPEG_MSG = "ffmpeg isn't ready, so merging video and converting to MP3 won't work yet. Connect to the internet and press Refresh.";

// ---------------------------------------------------------------- settings drawer
let lastFocus = null;
function openSettings() {
  lastFocus = document.activeElement;
  $("#scrim").hidden = false;
  $("#settings").hidden = false;
  $("#saved").textContent = "";
  $("#btn-close-settings").focus();
  loadVersions();
}
function closeSettings() {
  if ($("#settings").hidden) return;
  $("#scrim").hidden = true;
  $("#settings").hidden = true;
  (lastFocus || $("#btn-settings")).focus();
}

let savedTimer = 0;
async function saveSetting(key, value) {
  const el = $("#saved");
  try {
    const r = await api.save_setting(key, value);
    if (!r.ok) throw new Error(r.error);
    boot.settings[key] = r.value;
    el.classList.remove("error");
    el.textContent = "Saved";
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => { el.textContent = ""; }, 2200);
    if (key === "download_dir") showDir();
    if (key === "appearance") applyTheme(r.value);
    if (key === "watch_clipboard") syncClip();
    if (key === "cookies_file") showCookie();
    return true;
  } catch (e) {
    el.classList.add("error");
    el.textContent = "Not saved";
    toast("Setting not saved: " + (e.message || e), true, 8000);
    fillSettings();                      // put the controls back to what's really stored
    return false;
  }
}

function showCookie() {
  const f = boot.settings.cookies_file;
  $("#s-cookie").textContent = f || "Optional. Takes priority over the browser option.";
  $("#s-cookie-clear").hidden = !f;
}
function syncClip() {
  $("#clip-watch").checked = boot.settings.watch_clipboard;
  $("#listen-note").hidden = !boot.settings.watch_clipboard;
}

function fillSettings() {
  const s = boot.settings;
  for (const r of $$("input[type=range][data-key]")) { r.value = s[r.dataset.key]; r.nextElementSibling.textContent = r.value; }
  for (const c of $$("#settings input[type=checkbox][data-key]")) c.checked = !!s[c.dataset.key];
  $("#s-browser").value = s.cookies_browser;
  for (const r of $$("input[name=theme]")) r.checked = r.value === s.appearance;
  showCookie();
  showDir();
  syncClip();
}

async function loadVersions() {
  const dl = $("#versions");
  try {
    const v = await api.versions();
    dl.innerHTML = "";
    const rows = [["MediaGrab", boot.version], ["yt-dlp", v["yt-dlp"]], ["gallery-dl", v["gallery-dl"]], ["ffmpeg", v.ffmpeg === "ok" ? "ready" : "missing"]];
    for (const [k, val] of rows) {
      const dt = document.createElement("dt"); dt.textContent = k;
      const dd = document.createElement("dd"); dd.textContent = val;
      dl.append(dt, dd);
    }
  } catch { dl.innerHTML = "<dt>Versions</dt><dd>couldn't read</dd>"; }
}

function wireSettings() {
  const sb = $("#s-browser");
  for (const b of boot.browsers) sb.append(new Option(b === "None" ? "Don't use a login" : b[0].toUpperCase() + b.slice(1), b));
  sb.onchange = () => saveSetting("cookies_browser", sb.value);

  for (const r of $$("input[type=range][data-key]")) {
    r.oninput = () => { r.nextElementSibling.textContent = r.value; };
    r.onchange = () => saveSetting(r.dataset.key, Number(r.value));
  }
  for (const c of $$("#settings input[type=checkbox][data-key]")) c.onchange = () => saveSetting(c.dataset.key, c.checked);
  for (const r of $$("input[name=theme]")) r.onchange = () => saveSetting("appearance", r.value);

  $("#s-dir-btn").onclick = pickDir;
  $("#s-cookie-btn").onclick = async () => { const f = await api.pick_cookie_file(); if (f) saveSetting("cookies_file", f); };
  $("#s-cookie-clear").onclick = () => saveSetting("cookies_file", "");
  $("#s-log").onclick = async () => { if (!(await api.open_log())) toast("No log file yet.", true); };
  $("#s-restart").onclick = () => api.restart();
  $("#s-update").onclick = async () => {
    const b = $("#s-update"), note = $("#engine-note");
    b.disabled = true; b.textContent = "Updating";
    note.textContent = "Fetching the newest yt-dlp and gallery-dl. This takes a minute.";
    try { const r = await api.update_engines(); note.textContent = r.text; if (r.ok) loadVersions(); }
    catch (e) { note.textContent = "Update failed: " + e; }
    finally { b.disabled = false; b.textContent = "Update engines"; }
  };
  $("#btn-close-settings").onclick = closeSettings;
  $("#scrim").onclick = closeSettings;

  // keep Tab inside the drawer while it's open
  $("#settings").addEventListener("keydown", e => {
    if (e.key !== "Tab") return;
    const f = $$("#settings button:not([disabled]):not([hidden]), #settings input, #settings select").filter(x => x.offsetParent);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
    else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
  });
}

// ---------------------------------------------------------------- refresh & keys
async function refresh() {
  const b = $("#btn-refresh");
  b.disabled = true; b.textContent = "Refreshing";
  try { toast("Refreshed: " + (await api.refresh())); for (const r of rows.values()) r.sig = ""; poll(); }
  catch (e) { toast("Refresh failed: " + e, true); }
  finally { b.disabled = false; b.textContent = "Refresh"; }
}

document.addEventListener("keydown", e => {
  if (e.key === "F5" || (e.ctrlKey && e.key.toLowerCase() === "r")) { e.preventDefault(); refresh(); return; }  // never reload the page
  if (e.ctrlKey && e.key === "Enter") { e.preventDefault(); startDownload(); return; }
  if (e.ctrlKey && e.key === ",") { e.preventDefault(); openSettings(); return; }
  if (e.key === "Escape") closeSettings();
});

// arrow keys move between filter tabs
$(".tabs").addEventListener("keydown", e => {
  if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
  const tabs = $$("[role=tab]");
  const i = tabs.indexOf(document.activeElement);
  const n = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
  n.focus(); setFilter(n.dataset.filter);
});

// ---------------------------------------------------------------- start
async function init() {
  api = window.pywebview.api;
  try { boot = await api.boot(); }
  catch (e) { banner("MediaGrab couldn't start its engine: " + e, true); return; }
  applyTheme(boot.settings.appearance);
  $("#version").textContent = "v" + boot.version;
  fillPresets();
  fillSettings();
  wireSettings();
  if (!boot.ffmpeg) banner(FFMPEG_MSG);

  $("#btn-go").onclick = startDownload;
  $("#btn-paste").onclick = pasteLinks;
  $("#btn-dir").onclick = pickDir;
  $("#btn-open").onclick = () => api.open_folder();
  $("#btn-settings").onclick = openSettings;
  $("#btn-refresh").onclick = refresh;
  $("#preset").onchange = e => saveSetting("last_preset", e.target.value);
  $("#clip-watch").onchange = e => saveSetting("watch_clipboard", e.target.checked);
  for (const b of $$("[role=tab]")) b.onclick = () => setFilter(b.dataset.filter);
  for (const b of $$("[data-bulk]")) b.onclick = async () => { await api.bulk(b.dataset.bulk); poll(); };
  setFilter("all");
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove("booting")));

  poll();
  setInterval(() => { if (!document.hidden) poll(); }, 450);
  setInterval(() => { if (document.hidden) poll(); }, 3000);   // still collect "queue finished" events when minimised
}

if (window.pywebview && window.pywebview.api) init();
else window.addEventListener("pywebviewready", init, { once: true });
