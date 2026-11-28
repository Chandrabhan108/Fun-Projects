const fs = require('fs');
const path = require('path');

const MAX_TARGETS_PER_DAY = 3;

/**
 * Returns local calendar date key in YYYY-MM-DD format.
 * @param {Date} [date]
 * @returns {string}
 */
function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Generates a compact unique ID.
 * @returns {string}
 */
function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Creates a fresh default state object.
 * @param {string} [todayKey]
 */
function createDefaultState(todayKey = getLocalDateKey()) {
  return {
    version: 1,
    lastProcessedDate: todayKey,
    days: {
      [todayKey]: []
    },
    carryoverQueue: [],
    scratchpad: '',
    notes: [],
    settings: {
      stickToScreen: false,
      lockPosition: false,
      collapsed: false,
      opacity: 1,
      theme: 'light',
      launchOnStartup: false,
      activeSlide: 0,
      bounds: {
        width: 340,
        height: 460,
        x: null,
        y: null
      }
    }
  };
}

/**
 * Deep-merges loaded JSON with defaults so missing keys never crash the app.
 * @param {object} raw
 * @param {string} [todayKey]
 */
function normalizeState(raw, todayKey = getLocalDateKey()) {
  const base = createDefaultState(todayKey);
  if (!raw || typeof raw !== 'object') return base;

  const days = raw.days && typeof raw.days === 'object' ? { ...raw.days } : {};
  if (!Array.isArray(days[todayKey])) {
    days[todayKey] = [];
  }

  return {
    version: 1,
    lastProcessedDate: typeof raw.lastProcessedDate === 'string' ? raw.lastProcessedDate : todayKey,
    days,
    carryoverQueue: Array.isArray(raw.carryoverQueue) ? raw.carryoverQueue : [],
    scratchpad: typeof raw.scratchpad === 'string' ? raw.scratchpad : '',
    notes: Array.isArray(raw.notes) ? raw.notes : [],
    settings: {
      ...base.settings,
      ...(raw.settings && typeof raw.settings === 'object' ? raw.settings : {}),
      bounds: {
        ...base.settings.bounds,
        ...(raw.settings && raw.settings.bounds && typeof raw.settings.bounds === 'object'
          ? raw.settings.bounds
          : {})
      }
    }
  };
}

/**
 * Rolls over unfinished tasks from previous dates into todayKey (respecting MAX_TARGETS_PER_DAY).
 * Only processes dates strictly older than todayKey that are newer than or equal to lastProcessedDate
 * (or any uncompleted tasks on dates < todayKey if lastProcessedDate < todayKey).
 *
 * @param {object} state
 * @param {string} [todayKey]
 * @returns {{ state: object, addedCount: number, queuedCount: number }}
 */
function rolloverTasks(state, todayKey = getLocalDateKey()) {
  const next = normalizeState(state, todayKey);
  if (next.lastProcessedDate >= todayKey) {
    return { state: next, addedCount: 0, queuedCount: 0 };
  }

  const prevDates = Object.keys(next.days)
    .filter((d) => d < todayKey && d >= next.lastProcessedDate)
    .sort();

  const existingIds = new Set([
    ...next.days[todayKey].map((t) => t.sourceTaskId || t.id),
    ...next.carryoverQueue.map((t) => t.sourceTaskId || t.id)
  ]);

  const candidates = [];
  for (const dateKey of prevDates) {
    const tasks = Array.isArray(next.days[dateKey]) ? next.days[dateKey] : [];
    for (const task of tasks) {
      const originId = task.sourceTaskId || task.id;
      if (!task.completed && !task.carriedOver && !existingIds.has(originId)) {
        candidates.push({
          ...task,
          carriedOver: true
        });
        existingIds.add(originId);
      }
    }
  }

  let addedCount = 0;
  let queuedCount = 0;

  for (const src of candidates) {
    const carriedTask = {
      id: uid('task'),
      sourceTaskId: src.sourceTaskId || src.id,
      title: src.title,
      durationMinutes: Number(src.durationMinutes) > 0 ? Number(src.durationMinutes) : 25,
      remainingSeconds:
        Number(src.remainingSeconds) > 0
          ? Number(src.remainingSeconds)
          : (Number(src.durationMinutes) > 0 ? Number(src.durationMinutes) : 25) * 60,
      completed: false,
      carriedFrom: src.carriedFrom || getSourceDate(next.days, src.id) || next.lastProcessedDate,
      createdAt: Date.now()
    };

    if (next.days[todayKey].length < MAX_TARGETS_PER_DAY) {
      next.days[todayKey].push(carriedTask);
      addedCount += 1;
    } else {
      next.carryoverQueue.push(carriedTask);
      queuedCount += 1;
    }
  }

  // Mark processed dates' unfinished tasks so they aren't re-evaluated
  for (const dateKey of prevDates) {
    if (Array.isArray(next.days[dateKey])) {
      next.days[dateKey] = next.days[dateKey].map((t) =>
        !t.completed ? { ...t, carriedOver: true } : t
      );
    }
  }

  // Prune old date histories older than 30 days to keep file compact
  const allDates = Object.keys(next.days).sort();
  if (allDates.length > 30) {
    const toRemove = allDates.slice(0, allDates.length - 30);
    for (const d of toRemove) {
      if (d !== todayKey) delete next.days[d];
    }
  }

  next.lastProcessedDate = todayKey;
  return { state: next, addedCount, queuedCount };
}

function getSourceDate(daysMap, taskId) {
  for (const [dateKey, list] of Object.entries(daysMap)) {
    if (Array.isArray(list) && list.some((t) => t.id === taskId)) {
      return dateKey;
    }
  }
  return null;
}

/**
 * Adds a new target to today's list if under MAX_TARGETS_PER_DAY.
 */
function addTarget(state, { title, durationMinutes }, todayKey = getLocalDateKey()) {
  const next = normalizeState(state, todayKey);
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) {
    return { ok: false, error: 'Target title cannot be empty.', state: next };
  }
  if (next.days[todayKey].length >= MAX_TARGETS_PER_DAY) {
    return {
      ok: false,
      error: `Daily limit of ${MAX_TARGETS_PER_DAY} targets reached.`,
      state: next
    };
  }
  const mins = Math.max(1, Math.min(480, Math.round(Number(durationMinutes) || 25)));
  const task = {
    id: uid('task'),
    title: cleanTitle,
    durationMinutes: mins,
    remainingSeconds: mins * 60,
    completed: false,
    carriedFrom: null,
    createdAt: Date.now()
  };
  next.days[todayKey] = [...next.days[todayKey], task];
  return { ok: true, task, state: next };
}

/**
 * Promotes a queued carryover task into today's 3-target list if a slot is available.
 */
function promoteCarryoverTask(state, carryoverId, todayKey = getLocalDateKey()) {
  const next = normalizeState(state, todayKey);
  if (next.days[todayKey].length >= MAX_TARGETS_PER_DAY) {
    return {
      ok: false,
      error: `Finish or remove a target first (max ${MAX_TARGETS_PER_DAY} per day).`,
      state: next
    };
  }
  const idx = next.carryoverQueue.findIndex((t) => t.id === carryoverId);
  if (idx === -1) {
    return { ok: false, error: 'Carryover task not found.', state: next };
  }
  const [item] = next.carryoverQueue.splice(idx, 1);
  next.days[todayKey] = [...next.days[todayKey], item];
  return { ok: true, task: item, state: next };
}

/**
 * File-backed atomic store for Electron main process.
 */
class WidgetStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.state = this.load();
  }

  load() {
    const todayKey = getLocalDateKey();
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        const normalized = normalizeState(raw, todayKey);
        const { state } = rolloverTasks(normalized, todayKey);
        this.writeAtomic(state);
        return state;
      }
    } catch (err) {
      console.error('Failed to load widget store, resetting defaults:', err);
    }
    const fresh = createDefaultState(todayKey);
    this.writeAtomic(fresh);
    return fresh;
  }

  writeAtomic(state) {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  getState() {
    const todayKey = getLocalDateKey();
    if (this.state.lastProcessedDate !== todayKey) {
      const { state } = rolloverTasks(this.state, todayKey);
      this.state = state;
      this.writeAtomic(this.state);
    }
    return this.state;
  }

  setState(nextState) {
    const todayKey = getLocalDateKey();
    this.state = normalizeState(nextState, todayKey);
    this.writeAtomic(this.state);
    return this.state;
  }

  updateSettings(partial) {
    const current = this.getState();
    const nextSettings = {
      ...current.settings,
      ...partial,
      bounds: {
        ...current.settings.bounds,
        ...(partial.bounds || {})
      }
    };
    return this.setState({
      ...current,
      settings: nextSettings
    });
  }
}

module.exports = {
  MAX_TARGETS_PER_DAY,
  getLocalDateKey,
  uid,
  createDefaultState,
  normalizeState,
  rolloverTasks,
  addTarget,
  promoteCarryoverTask,
  WidgetStore
};
