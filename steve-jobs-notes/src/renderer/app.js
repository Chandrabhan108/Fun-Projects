/* Renderer controller for Steve Jobs' Notes */

const MAX_TARGETS = 3;

let appState = null;
let activeTimerTaskId = null;
let timerInterval = null;
let selectedDurationMins = 25;
let selectedTagColor = 'none';
let carryoverExpanded = false;
let scratchSaveDebounce = null;
let notesSearchQuery = '';

// DOM references
const el = {
  widgetShell: document.getElementById('widgetShell'),
  stickToggleBtn: document.getElementById('stickToggleBtn'),
  stickStatePill: document.getElementById('stickStatePill'),
  collapseBtn: document.getElementById('collapseBtn'),
  collapseIcon: document.getElementById('collapseIcon'),
  settingsBtn: document.getElementById('settingsBtn'),
  hideBtn: document.getElementById('hideBtn'),
  collapsedSummary: document.getElementById('collapsedSummary'),
  collapsedText: document.getElementById('collapsedText'),
  collapsedTimer: document.getElementById('collapsedTimer'),
  widgetBody: document.getElementById('widgetBody'),

  slideNav: document.querySelector('.slide-nav'),
  tabTargets: document.getElementById('tabTargets'),
  tabNotes: document.getElementById('tabNotes'),
  targetsCountPill: document.getElementById('targetsCountPill'),
  notesCountPill: document.getElementById('notesCountPill'),
  slidesTrack: document.getElementById('slidesTrack'),

  todayTitle: document.getElementById('todayTitle'),
  todaySubtitle: document.getElementById('todaySubtitle'),
  plannedTimeBadge: document.getElementById('plannedTimeBadge'),
  carryoverDrawer: document.getElementById('carryoverDrawer'),
  carryoverToggleBtn: document.getElementById('carryoverToggleBtn'),
  carryoverLabel: document.getElementById('carryoverLabel'),
  carryoverChevron: document.getElementById('carryoverChevron'),
  carryoverList: document.getElementById('carryoverList'),
  targetsList: document.getElementById('targetsList'),
  targetForm: document.getElementById('targetForm'),
  composerInputs: document.getElementById('composerInputs'),
  targetTitleInput: document.getElementById('targetTitleInput'),
  customDurationInput: document.getElementById('customDurationInput'),
  limitReachedBanner: document.getElementById('limitReachedBanner'),

  noteTitleInput: document.getElementById('noteTitleInput'),
  scratchpadInput: document.getElementById('scratchpadInput'),
  scratchStatus: document.getElementById('scratchStatus'),
  scratchStats: document.getElementById('scratchStats'),
  saveNoteBtn: document.getElementById('saveNoteBtn'),
  notesSearchWrap: document.getElementById('notesSearchWrap'),
  notesSearchInput: document.getElementById('notesSearchInput'),
  notesList: document.getElementById('notesList'),

  settingsPopover: document.getElementById('settingsPopover'),
  closeSettingsBtn: document.getElementById('closeSettingsBtn'),
  settingsStickSwitch: document.getElementById('settingsStickSwitch'),
  settingsLockSwitch: document.getElementById('settingsLockSwitch'),
  themeLightBtn: document.getElementById('themeLightBtn'),
  themeDarkBtn: document.getElementById('themeDarkBtn'),
  opacitySlider: document.getElementById('opacitySlider'),
  opacityValueLabel: document.getElementById('opacityValueLabel'),
  settingsStartupSwitch: document.getElementById('settingsStartupSwitch'),
  quitWidgetBtn: document.getElementById('quitWidgetBtn')
};

function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatEditorialDate(date = new Date()) {
  return date.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric'
  });
}

function formatDuration(mins) {
  const m = Math.max(1, Math.round(Number(mins) || 0));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h > 0 && rem > 0) return `${h}h ${rem}m`;
  if (h > 0) return `${h}h`;
  return `${rem}m`;
}

function formatCountdown(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatNoteTime(ts) {
  return new Date(ts).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit'
  });
}

function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function getTodayTasks() {
  if (!appState) return [];
  const key = getLocalDateKey();
  if (!Array.isArray(appState.days[key])) {
    appState.days[key] = [];
  }
  return appState.days[key];
}

function playGentleChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.11;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.08, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.48);
    });
  } catch {
    // Ignore audio context errors
  }
}

async function persistState() {
  if (!appState) return;
  appState = await window.widgetAPI.saveState(appState);
}

function applyThemeAndControls() {
  const { settings } = appState;
  document.documentElement.setAttribute('data-theme', settings.theme === 'dark' ? 'dark' : 'light');

  const stuck = Boolean(settings.stickToScreen);
  el.widgetShell.classList.toggle('is-stuck', stuck);
  el.stickToggleBtn.classList.toggle('is-on', stuck);
  el.stickToggleBtn.setAttribute('aria-checked', String(stuck));
  el.stickStatePill.textContent = stuck ? 'ON' : 'OFF';

  el.settingsStickSwitch.classList.toggle('is-on', stuck);
  el.settingsStickSwitch.setAttribute('aria-checked', String(stuck));

  const locked = Boolean(settings.lockPosition);
  el.widgetShell.classList.toggle('is-locked', locked);
  el.settingsLockSwitch.classList.toggle('is-on', locked);
  el.settingsLockSwitch.setAttribute('aria-checked', String(locked));

  el.themeLightBtn.classList.toggle('is-active', settings.theme !== 'dark');
  el.themeDarkBtn.classList.toggle('is-active', settings.theme === 'dark');

  const pct = Math.round((Number(settings.opacity) || 1) * 100);
  el.opacitySlider.value = String(pct);
  el.opacityValueLabel.textContent = `${pct}%`;

  const startup = Boolean(settings.launchOnStartup);
  el.settingsStartupSwitch.classList.toggle('is-on', startup);
  el.settingsStartupSwitch.setAttribute('aria-checked', String(startup));

  const collapsed = Boolean(settings.collapsed);
  el.widgetBody.hidden = collapsed;
  el.collapsedSummary.hidden = !collapsed;
  el.collapseIcon.innerHTML = collapsed
    ? '<path d="M4 6L8 10L12 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />'
    : '<path d="M4 10L8 6L12 10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />';

  setActiveSlide(settings.activeSlide || 0, false);
}

function setActiveSlide(index, persist = true) {
  const slideIndex = index === 1 ? 1 : 0;
  el.slidesTrack.classList.toggle('slide-1', slideIndex === 1);
  el.slideNav.classList.toggle('is-notes', slideIndex === 1);
  el.tabTargets.classList.toggle('is-active', slideIndex === 0);
  el.tabNotes.classList.toggle('is-active', slideIndex === 1);
  el.tabTargets.setAttribute('aria-selected', String(slideIndex === 0));
  el.tabNotes.setAttribute('aria-selected', String(slideIndex === 1));

  if (persist && appState && appState.settings.activeSlide !== slideIndex) {
    appState.settings.activeSlide = slideIndex;
    window.widgetAPI.updateSettings({ activeSlide: slideIndex });
  }
}

function renderCollapsedSummary() {
  const tasks = getTodayTasks();
  const doneCount = tasks.filter((t) => t.completed).length;
  el.collapsedText.textContent = `${doneCount}/${tasks.length || 0} targets done · ${appState.notes.length} notes`;

  const runningTask = tasks.find((t) => t.id === activeTimerTaskId);
  if (runningTask) {
    el.collapsedTimer.hidden = false;
    el.collapsedTimer.textContent = formatCountdown(runningTask.remainingSeconds);
  } else {
    el.collapsedTimer.hidden = true;
  }
}

function renderTargets() {
  const tasks = getTodayTasks();
  const doneCount = tasks.filter((t) => t.completed).length;
  const totalMins = tasks.reduce((sum, t) => sum + (Number(t.durationMinutes) || 0), 0);
  const carryoverQueue = Array.isArray(appState.carryoverQueue) ? appState.carryoverQueue : [];

  el.todayTitle.textContent = formatEditorialDate();
  el.targetsCountPill.textContent = `${doneCount}/${MAX_TARGETS}`;
  el.plannedTimeBadge.textContent = totalMins > 0 ? `${formatDuration(totalMins)} planned` : '0m planned';

  if (tasks.length === 0) {
    el.todaySubtitle.textContent = 'Pick up to 3 targets that matter.';
  } else if (doneCount === tasks.length && tasks.length > 0) {
    el.todaySubtitle.textContent = 'All daily targets completed.';
  } else {
    el.todaySubtitle.textContent = `${tasks.length} of ${MAX_TARGETS} targets set for today.`;
  }

  // Carryover Drawer
  if (carryoverQueue.length > 0) {
    el.carryoverDrawer.hidden = false;
    el.carryoverLabel.textContent = `${carryoverQueue.length} unfinished from previous day`;
    el.carryoverChevron.textContent = carryoverExpanded ? 'Hide' : 'Show';
    el.carryoverList.hidden = !carryoverExpanded;
    el.carryoverList.innerHTML = '';

    for (const item of carryoverQueue) {
      const row = document.createElement('div');
      row.className = 'carryover-item';

      const info = document.createElement('div');
      info.className = 'carryover-item-info';

      const title = document.createElement('div');
      title.className = 'carryover-item-title';
      title.textContent = item.title;

      const meta = document.createElement('div');
      meta.className = 'mono-meta';
      meta.textContent = `${formatDuration(item.durationMinutes)} · from ${item.carriedFrom || 'yesterday'}`;

      info.append(title, meta);

      const actions = document.createElement('div');
      actions.className = 'carryover-actions';

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'mini-action-btn';
      addBtn.textContent = '+ Today';
      addBtn.disabled = tasks.length >= MAX_TARGETS;
      if (tasks.length >= MAX_TARGETS) {
        addBtn.title = 'Remove or finish a target first (3 max)';
      }
      addBtn.addEventListener('click', async () => {
        if (getTodayTasks().length >= MAX_TARGETS) return;
        appState.carryoverQueue = appState.carryoverQueue.filter((c) => c.id !== item.id);
        getTodayTasks().push(item);
        await persistState();
        renderAll();
      });

      const dropBtn = document.createElement('button');
      dropBtn.type = 'button';
      dropBtn.className = 'mini-action-btn';
      dropBtn.textContent = '×';
      dropBtn.title = 'Dismiss carryover task';
      dropBtn.addEventListener('click', async () => {
        appState.carryoverQueue = appState.carryoverQueue.filter((c) => c.id !== item.id);
        await persistState();
        renderAll();
      });

      actions.append(addBtn, dropBtn);
      row.append(info, actions);
      el.carryoverList.appendChild(row);
    }
  } else {
    el.carryoverDrawer.hidden = true;
  }

  // Render Task Cards
  el.targetsList.innerHTML = '';
  if (tasks.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = `
      <div class="empty-serif">Zero noise. Three targets.</div>
      <div class="empty-desc">Add up to 3 focused targets with time durations below. Leftover tasks carry over automatically tomorrow.</div>
    `;
    el.targetsList.appendChild(empty);
  } else {
    for (const task of tasks) {
      el.targetsList.appendChild(createTargetCard(task));
    }
  }

  // Composer vs 3-Target Cap
  const atLimit = tasks.length >= MAX_TARGETS;
  el.composerInputs.hidden = atLimit;
  el.limitReachedBanner.hidden = !atLimit;
}

function createTargetCard(task) {
  const isRunning = activeTimerTaskId === task.id;
  const card = document.createElement('div');
  card.className = 'target-card';
  if (task.completed) card.classList.add('is-completed');
  if (isRunning) card.classList.add('is-running');

  const top = document.createElement('div');
  top.className = 'target-top';

  const checkBtn = document.createElement('button');
  checkBtn.type = 'button';
  checkBtn.className = 'check-btn';
  checkBtn.setAttribute('aria-label', task.completed ? 'Mark incomplete' : 'Mark complete');
  checkBtn.innerHTML = `
    <svg viewBox="0 0 12 12" fill="none">
      <path d="M2.5 6.2L4.9 8.6L9.5 3.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  `;
  checkBtn.addEventListener('click', async () => {
    task.completed = !task.completed;
    if (task.completed && activeTimerTaskId === task.id) {
      stopTimer();
    }
    await persistState();
    renderAll();
  });

  const content = document.createElement('div');
  content.className = 'target-content';

  const titleEl = document.createElement('div');
  titleEl.className = 'target-title';
  titleEl.textContent = task.title;
  titleEl.title = 'Double-click to edit target';
  titleEl.addEventListener('dblclick', () => startInlineTargetEdit(content, task));

  content.appendChild(titleEl);
  top.append(checkBtn, content);

  const metaRow = document.createElement('div');
  metaRow.className = 'target-meta-row';

  const badges = document.createElement('div');
  badges.className = 'target-badges';

  const totalSecs = (Number(task.durationMinutes) || 25) * 60;
  const remSecs = typeof task.remainingSeconds === 'number' ? task.remainingSeconds : totalSecs;

  const durBadge = document.createElement('span');
  durBadge.className = 'duration-badge';
  durBadge.textContent =
    isRunning || remSecs < totalSecs
      ? `${formatCountdown(remSecs)} / ${formatDuration(task.durationMinutes)}`
      : formatDuration(task.durationMinutes);
  durBadge.title = 'Click to change duration';
  durBadge.addEventListener('click', () => {
    if (isRunning) return;
    // Replace the duration badge with an inline number input
    const wrapper = document.createElement('span');
    wrapper.className = 'duration-edit-inline';

    const inp = document.createElement('input');
    inp.type = 'number';
    inp.className = 'dur-inline-input';
    inp.min = '1';
    inp.max = '480';
    inp.value = String(task.durationMinutes);
    inp.setAttribute('aria-label', 'Duration in minutes');

    const label = document.createElement('span');
    label.className = 'mono-meta';
    label.textContent = 'min';

    wrapper.append(inp, label);
    durBadge.replaceWith(wrapper);
    inp.focus();
    inp.select();

    const commit = async () => {
      const parsed = Math.max(1, Math.min(480, Math.round(Number(inp.value))));
      if (Number.isFinite(parsed) && parsed !== task.durationMinutes) {
        task.durationMinutes = parsed;
        task.remainingSeconds = parsed * 60;
        await persistState();
      }
      renderAll();
    };

    inp.addEventListener('blur', commit);
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        inp.blur();
      } else if (ev.key === 'Escape') {
        renderAll();
      }
    });
  });
  badges.appendChild(durBadge);

  if (task.carriedFrom) {
    const carryBadge = document.createElement('span');
    carryBadge.className = 'carryover-badge';
    carryBadge.textContent = 'From yesterday';
    carryBadge.title = `Carried over from ${task.carriedFrom}`;
    badges.appendChild(carryBadge);
  }

  const actions = document.createElement('div');
  actions.className = 'target-actions';

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = `card-icon-btn ${isRunning ? 'is-play-active' : ''}`;
  playBtn.title = isRunning ? 'Pause timer' : 'Start focus timer';
  playBtn.innerHTML = isRunning
    ? '<svg viewBox="0 0 12 12" fill="currentColor"><rect x="2.5" y="2" width="2.5" height="8" rx="0.7"/><rect x="7" y="2" width="2.5" height="8" rx="0.7"/></svg>'
    : '<svg viewBox="0 0 12 12" fill="currentColor"><path d="M3 2.2v7.6a.4.4 0 0 0 .6.34l6.2-3.8a.4.4 0 0 0 0-.68L3.6 1.86A.4.4 0 0 0 3 2.2Z"/></svg>';
  playBtn.addEventListener('click', () => {
    if (task.completed) return;
    if (isRunning) {
      stopTimer();
      renderAll();
    } else {
      startTimer(task.id);
    }
  });

  if (remSecs < totalSecs && !task.completed) {
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'card-icon-btn';
    resetBtn.title = 'Reset timer';
    resetBtn.innerHTML =
      '<svg viewBox="0 0 12 12" fill="none"><path d="M2.5 5.5A3.8 3.8 0 1 1 3.6 8.6M2.5 2.5v3h3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    resetBtn.addEventListener('click', async () => {
      if (activeTimerTaskId === task.id) stopTimer();
      task.remainingSeconds = task.durationMinutes * 60;
      await persistState();
      renderAll();
    });
    actions.appendChild(resetBtn);
  }

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'card-icon-btn is-delete';
  delBtn.title = 'Remove target';
  delBtn.innerHTML =
    '<svg viewBox="0 0 12 12" fill="none"><path d="M3 3l6 6M9 3L3 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  delBtn.addEventListener('click', async () => {
    if (activeTimerTaskId === task.id) stopTimer();
    const key = getLocalDateKey();
    appState.days[key] = getTodayTasks().filter((t) => t.id !== task.id);
    await persistState();
    renderAll();
  });

  actions.prepend(playBtn);
  actions.appendChild(delBtn);
  metaRow.append(badges, actions);

  card.append(top, metaRow);

  if (totalSecs > 0 && (isRunning || remSecs < totalSecs)) {
    const pct = Math.max(0, Math.min(100, ((totalSecs - remSecs) / totalSecs) * 100));
    const bar = document.createElement('div');
    bar.className = 'target-progress-bar';
    bar.style.width = `${pct}%`;
    card.appendChild(bar);
  }

  return card;
}

function startInlineTargetEdit(container, task) {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'target-inline-edit';
  input.value = task.title;
  input.maxLength = 120;

  container.innerHTML = '';
  container.appendChild(input);
  input.focus();
  input.select();

  const commit = async () => {
    const val = input.value.trim();
    if (val && val !== task.title) {
      task.title = val;
      await persistState();
    }
    renderAll();
  };

  input.addEventListener('blur', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      input.blur();
    } else if (e.key === 'Escape') {
      renderAll();
    }
  });
}

function startTimer(taskId) {
  stopTimer();
  const tasks = getTodayTasks();
  const task = tasks.find((t) => t.id === taskId);
  if (!task) return;

  if (typeof task.remainingSeconds !== 'number' || task.remainingSeconds <= 0) {
    task.remainingSeconds = (Number(task.durationMinutes) || 25) * 60;
  }

  activeTimerTaskId = taskId;
  renderAll();

  timerInterval = setInterval(async () => {
    const currentTasks = getTodayTasks();
    const current = currentTasks.find((t) => t.id === activeTimerTaskId);
    if (!current || current.completed) {
      stopTimer();
      renderAll();
      return;
    }

    current.remainingSeconds = Math.max(0, (current.remainingSeconds || 0) - 1);
    if (current.remainingSeconds === 0) {
      stopTimer();
      playGentleChime();
      window.widgetAPI.showNotification(
        'Target Time Complete',
        `"${current.title}" (${formatDuration(current.durationMinutes)}) finished.`
      );
      await persistState();
      renderAll();
      return;
    }

    // Persist every 10 seconds to minimize disk writes while keeping state resilient
    if (current.remainingSeconds % 10 === 0) {
      await persistState();
    }
    renderTargets();
    renderCollapsedSummary();
  }, 1000);
}

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  activeTimerTaskId = null;
}

function renderNotes() {
  const notes = Array.isArray(appState.notes) ? appState.notes : [];
  el.notesCountPill.textContent = String(notes.length);

  if (el.scratchpadInput.value !== (appState.scratchpad || '')) {
    el.scratchpadInput.value = appState.scratchpad || '';
  }
  updateScratchStats();

  el.notesSearchWrap.hidden = notes.length < 3;

  const query = notesSearchQuery.trim().toLowerCase();
  const sorted = [...notes].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
  });

  const filtered = query
    ? sorted.filter(
        (n) =>
          (n.title || '').toLowerCase().includes(query) ||
          (n.body || '').toLowerCase().includes(query)
      )
    : sorted;

  el.notesList.innerHTML = '';
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = query
      ? `<div class="empty-serif">No matching notes</div><div class="empty-desc">Try a different keyword.</div>`
      : `<div class="empty-serif">Capture fast, keep it light.</div><div class="empty-desc">Your top scratchpad auto-saves as you type. Press Save Note (or Ctrl+Enter) to file a mini note card.</div>`;
    el.notesList.appendChild(empty);
    return;
  }

  for (const note of filtered) {
    el.notesList.appendChild(createNoteCard(note));
  }
}

function createNoteCard(note) {
  const card = document.createElement('div');
  card.className = 'note-card';
  if (note.tagColor && note.tagColor !== 'none') {
    card.dataset.color = note.tagColor;
  }

  if (note.title || note.pinned) {
    const head = document.createElement('div');
    head.className = 'note-card-header';

    const title = document.createElement('div');
    title.className = 'note-card-title';
    title.textContent = note.title || 'Untitled';
    head.appendChild(title);

    if (note.pinned) {
      const pin = document.createElement('span');
      pin.className = 'pin-badge';
      pin.textContent = 'PINNED';
      head.appendChild(pin);
    }
    card.appendChild(head);
  }

  const body = document.createElement('div');
  body.className = 'note-card-body';
  body.textContent = note.body;
  body.title = 'Double-click to edit note';
  body.addEventListener('dblclick', () => {
    const textarea = document.createElement('textarea');
    textarea.className = 'note-card-edit';
    textarea.value = note.body;
    body.replaceWith(textarea);
    textarea.focus();

    const commit = async () => {
      const nextBody = textarea.value.trim();
      if (nextBody && nextBody !== note.body) {
        note.body = nextBody;
        note.updatedAt = Date.now();
        await persistState();
      }
      renderNotes();
    };
    textarea.addEventListener('blur', commit);
    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        textarea.blur();
      } else if (e.key === 'Escape') {
        renderNotes();
      }
    });
  });

  const footer = document.createElement('div');
  footer.className = 'note-card-footer';

  const time = document.createElement('span');
  time.className = 'mono-meta';
  time.textContent = formatNoteTime(note.updatedAt || note.createdAt || Date.now());

  const actions = document.createElement('div');
  actions.className = 'target-actions';

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = `card-icon-btn ${note.pinned ? 'is-play-active' : ''}`;
  pinBtn.title = note.pinned ? 'Unpin note' : 'Pin note to top';
  pinBtn.innerHTML =
    '<svg viewBox="0 0 12 12" fill="none"><path d="M7.3 1.7a.7.7 0 0 1 1 0l2 2a.7.7 0 0 1 0 1L8.9 6.1l.3 2.2a.4.4 0 0 1-.7.35L6.5 6.65 3.8 9.35a.35.35 0 0 1-.5-.5l2.7-2.7-2-2a.4.4 0 0 1 .35-.7l2.2.3.75-2.05Z" stroke="currentColor" stroke-width="1.1"/></svg>';
  pinBtn.addEventListener('click', async () => {
    note.pinned = !note.pinned;
    await persistState();
    renderNotes();
  });

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'card-icon-btn';
  copyBtn.title = 'Copy note';
  copyBtn.innerHTML =
    '<svg viewBox="0 0 12 12" fill="none"><rect x="4" y="4" width="6" height="6.5" rx="1.2" stroke="currentColor" stroke-width="1.1"/><path d="M8 4V2.7A1.2 1.2 0 0 0 6.8 1.5H2.7A1.2 1.2 0 0 0 1.5 2.7v4.6A1.2 1.2 0 0 0 2.7 8.5H4" stroke="currentColor" stroke-width="1.1"/></svg>';
  copyBtn.addEventListener('click', async () => {
    const text = note.title ? `${note.title}\n${note.body}` : note.body;
    await navigator.clipboard.writeText(text);
    copyBtn.style.color = 'var(--accent-teal)';
    setTimeout(() => {
      copyBtn.style.color = '';
    }, 900);
  });

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'card-icon-btn is-delete';
  delBtn.title = 'Delete note';
  delBtn.innerHTML =
    '<svg viewBox="0 0 12 12" fill="none"><path d="M3 3l6 6M9 3L3 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  delBtn.addEventListener('click', async () => {
    appState.notes = appState.notes.filter((n) => n.id !== note.id);
    await persistState();
    renderAll();
  });

  actions.append(pinBtn, copyBtn, delBtn);
  footer.append(time, actions);

  card.append(body, footer);
  return card;
}

function updateScratchStats() {
  const len = el.scratchpadInput.value.length;
  el.scratchStats.textContent = `${len} char${len === 1 ? '' : 's'}`;
}

async function saveNoteFromComposer() {
  const body = el.scratchpadInput.value.trim();
  const title = el.noteTitleInput.value.trim();
  if (!body && !title) return;

  const newNote = {
    id: uid('note'),
    title,
    body: body || title,
    pinned: false,
    tagColor: selectedTagColor,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };

  appState.notes.unshift(newNote);
  appState.scratchpad = '';
  el.noteTitleInput.value = '';
  el.scratchpadInput.value = '';
  updateScratchStats();
  el.scratchStatus.textContent = 'Saved';
  await persistState();
  renderAll();
}

function renderAll() {
  applyThemeAndControls();
  renderTargets();
  renderNotes();
  renderCollapsedSummary();
}

function bindEvents() {
  // Stick to screen toggle (header + settings)
  const toggleStick = async () => {
    const next = !appState.settings.stickToScreen;
    appState = await window.widgetAPI.setStickToScreen(next);
    applyThemeAndControls();
  };
  el.stickToggleBtn.addEventListener('click', toggleStick);
  el.settingsStickSwitch.addEventListener('click', toggleStick);

  // Lock position
  el.settingsLockSwitch.addEventListener('click', async () => {
    const next = !appState.settings.lockPosition;
    appState = await window.widgetAPI.updateSettings({ lockPosition: next });
    applyThemeAndControls();
  });

  // Collapse / expand
  el.collapseBtn.addEventListener('click', async () => {
    const next = !appState.settings.collapsed;
    el.settingsPopover.hidden = true;
    appState = await window.widgetAPI.setCollapsed(next);
    renderAll();
  });

  // Hide to tray
  el.hideBtn.addEventListener('click', () => {
    window.widgetAPI.hideWidget();
  });

  // Settings popover
  el.settingsBtn.addEventListener('click', () => {
    el.settingsPopover.hidden = !el.settingsPopover.hidden;
  });
  el.closeSettingsBtn.addEventListener('click', () => {
    el.settingsPopover.hidden = true;
  });

  // Theme buttons
  el.themeLightBtn.addEventListener('click', async () => {
    appState = await window.widgetAPI.updateSettings({ theme: 'light' });
    applyThemeAndControls();
  });
  el.themeDarkBtn.addEventListener('click', async () => {
    appState = await window.widgetAPI.updateSettings({ theme: 'dark' });
    applyThemeAndControls();
  });

  // Opacity slider
  el.opacitySlider.addEventListener('input', async (e) => {
    const pct = Number(e.target.value);
    el.opacityValueLabel.textContent = `${pct}%`;
    appState = await window.widgetAPI.setOpacity(pct / 100);
  });

  // Dock buttons
  document.querySelectorAll('.dock-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      appState = await window.widgetAPI.dockWindow(btn.dataset.corner);
    });
  });

  // Startup toggle
  el.settingsStartupSwitch.addEventListener('click', async () => {
    const next = !appState.settings.launchOnStartup;
    appState = await window.widgetAPI.updateSettings({ launchOnStartup: next });
    applyThemeAndControls();
  });

  // Quit
  el.quitWidgetBtn.addEventListener('click', () => {
    window.widgetAPI.quitApp();
  });

  // Slide tabs
  el.tabTargets.addEventListener('click', () => setActiveSlide(0));
  el.tabNotes.addEventListener('click', () => setActiveSlide(1));

  // Carryover drawer toggle
  el.carryoverToggleBtn.addEventListener('click', () => {
    carryoverExpanded = !carryoverExpanded;
    renderTargets();
  });

  // Duration preset chips
  document.querySelectorAll('.dur-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.dur-chip').forEach((c) => c.classList.remove('is-selected'));
      chip.classList.add('is-selected');
      selectedDurationMins = Number(chip.dataset.mins);
      el.customDurationInput.value = String(selectedDurationMins);
    });
  });

  el.customDurationInput.addEventListener('input', () => {
    const val = Math.max(1, Math.min(480, Math.round(Number(el.customDurationInput.value) || 25)));
    selectedDurationMins = val;
    document.querySelectorAll('.dur-chip').forEach((c) => {
      c.classList.toggle('is-selected', Number(c.dataset.mins) === val);
    });
  });

  // Add target form
  el.targetForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = el.targetTitleInput.value.trim();
    if (!title) return;
    const tasks = getTodayTasks();
    if (tasks.length >= MAX_TARGETS) return;

    const mins = Math.max(1, Math.min(480, Math.round(Number(el.customDurationInput.value) || selectedDurationMins || 25)));
    tasks.push({
      id: uid('task'),
      title,
      durationMinutes: mins,
      remainingSeconds: mins * 60,
      completed: false,
      carriedFrom: null,
      createdAt: Date.now()
    });
    el.targetTitleInput.value = '';
    await persistState();
    renderAll();
  });

  // Scratchpad live auto-save
  el.scratchpadInput.addEventListener('input', () => {
    updateScratchStats();
    el.scratchStatus.textContent = 'Saving...';
    appState.scratchpad = el.scratchpadInput.value;
    clearTimeout(scratchSaveDebounce);
    scratchSaveDebounce = setTimeout(async () => {
      await persistState();
      el.scratchStatus.textContent = 'Saved';
    }, 300);
  });

  el.noteTitleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      el.scratchpadInput.focus();
    }
  });

  el.scratchpadInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      saveNoteFromComposer();
    }
  });

  el.saveNoteBtn.addEventListener('click', saveNoteFromComposer);

  // Tag color dots
  document.querySelectorAll('.tag-dot-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tag-dot-btn').forEach((b) => b.classList.remove('is-selected'));
      btn.classList.add('is-selected');
      selectedTagColor = btn.dataset.color || 'none';
    });
  });

  // Notes search
  el.notesSearchInput.addEventListener('input', (e) => {
    notesSearchQuery = e.target.value;
    renderNotes();
  });

  // Keyboard shortcuts inside widget
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'Tab') {
      e.preventDefault();
      const next = appState.settings.activeSlide === 1 ? 0 : 1;
      setActiveSlide(next);
    } else if (e.altKey && e.key === '1') {
      e.preventDefault();
      setActiveSlide(0);
    } else if (e.altKey && e.key === '2') {
      e.preventDefault();
      setActiveSlide(1);
    } else if (e.key === 'Escape' && !el.settingsPopover.hidden) {
      el.settingsPopover.hidden = true;
    }
  });

  // Main process sync events
  window.widgetAPI.onStateSync((nextState) => {
    appState = nextState;
    renderAll();
  });

  window.widgetAPI.onSwitchSlide((slideIndex) => {
    setActiveSlide(slideIndex);
  });
}

async function init() {
  appState = await window.widgetAPI.getState();
  bindEvents();
  renderAll();
}

init();
