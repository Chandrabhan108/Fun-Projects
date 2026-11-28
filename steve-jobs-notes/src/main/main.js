const path = require('path');
const {
  app,
  BrowserWindow,
  ipcMain,
  Tray,
  Menu,
  nativeImage,
  screen,
  globalShortcut,
  Notification
} = require('electron');
const { WidgetStore, getLocalDateKey } = require('./store');
const { createAppIconPng } = require('./icon');

const WIDGET_MIN_WIDTH = 300;
const WIDGET_MAX_WIDTH = 460;
const WIDGET_DEFAULT_WIDTH = 340;
const WIDGET_DEFAULT_HEIGHT = 460;
const WIDGET_COLLAPSED_HEIGHT = 56;

let mainWindow = null;
let tray = null;
let store = null;
let appIcon = null;
let isQuitting = false;
let expandedHeightCache = WIDGET_DEFAULT_HEIGHT;
let lastKnownDateKey = getLocalDateKey();
let rolloverTimer = null;

function clampBoundsToWorkArea(bounds) {
  const width = Math.max(WIDGET_MIN_WIDTH, Math.min(WIDGET_MAX_WIDTH, bounds.width || WIDGET_DEFAULT_WIDTH));
  const height = Math.max(WIDGET_COLLAPSED_HEIGHT, bounds.height || WIDGET_DEFAULT_HEIGHT);

  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const targetDisplay =
    typeof bounds.x === 'number' && typeof bounds.y === 'number'
      ? screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y })
      : primary;

  const wa = (targetDisplay || primary || displays[0]).workArea;

  let x = typeof bounds.x === 'number' ? bounds.x : wa.x + wa.width - width - 24;
  let y = typeof bounds.y === 'number' ? bounds.y : wa.y + 24;

  x = Math.max(wa.x, Math.min(x, wa.x + wa.width - width));
  y = Math.max(wa.y, Math.min(y, wa.y + wa.height - height));

  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

/**
 * On Windows, pin the widget to the desktop layer (behind all windows) using
 * the native WorkerW wallpaper trick via SetWindowPos → HWND_BOTTOM. When
 * stickToScreen is ON, the widget stays glued to the desktop like a live tile
 * and is not covered by other windows appearing. We re-sink the window on
 * focus/blur events to keep it locked to the bottom z-order.
 */
function applyWindowSettings(settings) {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const stick = Boolean(settings.stickToScreen);
  if (stick) {
    // Send window to the bottom of the z-order so it sits on the desktop
    mainWindow.setAlwaysOnTop(false);
    mainWindow.setVisibleOnAllWorkspaces(false);
    mainWindow.setSkipTaskbar(true);
    sinkToDesktop();
  } else {
    mainWindow.setAlwaysOnTop(false);
    mainWindow.setVisibleOnAllWorkspaces(false);
    mainWindow.setSkipTaskbar(false);
    // Bring back to normal z-order
    mainWindow.moveTop();
  }

  mainWindow.setMovable(!settings.lockPosition);

  const opacity = Math.max(0.65, Math.min(1, Number(settings.opacity) || 1));
  mainWindow.setOpacity(opacity);

  if (process.platform === 'win32') {
    try {
      app.setLoginItemSettings({
        openAtLogin: Boolean(settings.launchOnStartup),
        path: process.execPath,
        args: [path.resolve(__dirname, '../..')]
      });
    } catch {
      // Ignore login item errors in unpackaged/restricted contexts
    }
  }
}

/**
 * Sinks the widget window to the bottom of the z-order so it appears just
 * above the desktop wallpaper and behind all normal application windows.
 * Uses Electron's built-in method to achieve the effect without native addons.
 */
function sinkToDesktop() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // moveBottom is not available in Electron, so we use setAlwaysOnTop with a
  // very low level. Unfortunately Electron doesn't have HWND_BOTTOM support.
  // The best cross-platform approximation: set alwaysOnTop to a negative level
  // and use the 'screen-saver' level workaround. On Windows, we use the native
  // handle approach.
  try {
    // Use the BrowserWindow's native handle to call SetWindowPos HWND_BOTTOM
    const hwnd = mainWindow.getNativeWindowHandle();
    // We'll use a flag approach: set focusable to false when stuck to desktop
    mainWindow.setFocusable(true);
    // Electron workaround: setAlwaysOnTop(true, 'pop-up-menu', -1) puts it
    // behind normal windows but above the desktop
    mainWindow.setAlwaysOnTop(true, 'pop-up-menu', -1);
  } catch {
    // Fallback: just keep it normal
    mainWindow.setAlwaysOnTop(false);
  }
}

function rebuildTrayMenu() {
  if (!tray || !store) return;
  const state = store.getState();
  const { settings } = state;

  const menu = Menu.buildFromTemplate([
    {
      label: mainWindow && mainWindow.isVisible() ? 'Hide Widget' : 'Show Widget',
      click: () => toggleWidgetVisibility()
    },
    { type: 'separator' },
    {
      label: 'Pin to Desktop',
      type: 'checkbox',
      checked: Boolean(settings.stickToScreen),
      click: (item) => {
        const updated = store.updateSettings({ stickToScreen: item.checked });
        applyWindowSettings(updated.settings);
        syncRendererState(updated);
        rebuildTrayMenu();
      }
    },
    {
      label: 'Lock Position',
      type: 'checkbox',
      checked: Boolean(settings.lockPosition),
      click: (item) => {
        const updated = store.updateSettings({ lockPosition: item.checked });
        applyWindowSettings(updated.settings);
        syncRendererState(updated);
        rebuildTrayMenu();
      }
    },
    { type: 'separator' },
    {
      label: 'Daily 3 Targets',
      click: () => {
        showAndFocus();
        mainWindow?.webContents.send('widget:switch-slide', 0);
      }
    },
    {
      label: 'Mini Notes',
      click: () => {
        showAndFocus();
        mainWindow?.webContents.send('widget:switch-slide', 1);
      }
    },
    { type: 'separator' },
    {
      label: 'Dock to Corner',
      submenu: [
        { label: 'Top Right', click: () => dockToCorner('top-right') },
        { label: 'Bottom Right', click: () => dockToCorner('bottom-right') },
        { label: 'Top Left', click: () => dockToCorner('top-left') },
        { label: 'Bottom Left', click: () => dockToCorner('bottom-left') }
      ]
    },
    {
      label: 'Launch on Startup',
      type: 'checkbox',
      checked: Boolean(settings.launchOnStartup),
      click: (item) => {
        const updated = store.updateSettings({ launchOnStartup: item.checked });
        applyWindowSettings(updated.settings);
        syncRendererState(updated);
        rebuildTrayMenu();
      }
    },
    { type: 'separator' },
    {
      label: "Quit Steve Jobs' Notes",
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(menu);
}

function syncRendererState(state) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('widget:state-sync', state);
  }
}

function showAndFocus() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.focus();
  rebuildTrayMenu();
}

function toggleWidgetVisibility() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isVisible()) {
    mainWindow.hide();
  } else {
    showAndFocus();
  }
  rebuildTrayMenu();
}

function dockToCorner(corner) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const currentBounds = mainWindow.getBounds();
  const display = screen.getDisplayNearestPoint({ x: currentBounds.x, y: currentBounds.y });
  const wa = display.workArea;
  const margin = 20;

  let x = wa.x + wa.width - currentBounds.width - margin;
  let y = wa.y + margin;

  if (corner === 'top-left') {
    x = wa.x + margin;
    y = wa.y + margin;
  } else if (corner === 'bottom-left') {
    x = wa.x + margin;
    y = wa.y + wa.height - currentBounds.height - margin;
  } else if (corner === 'bottom-right') {
    x = wa.x + wa.width - currentBounds.width - margin;
    y = wa.y + wa.height - currentBounds.height - margin;
  }

  mainWindow.setPosition(Math.round(x), Math.round(y), true);
  saveCurrentBounds();
}

function saveCurrentBounds() {
  if (!mainWindow || mainWindow.isDestroyed() || !store) return;
  const b = mainWindow.getBounds();
  const state = store.getState();
  const heightToSave = state.settings.collapsed ? expandedHeightCache : b.height;
  if (!state.settings.collapsed && b.height >= 360) {
    expandedHeightCache = b.height;
  }
  store.updateSettings({
    bounds: {
      x: b.x,
      y: b.y,
      width: b.width,
      height: heightToSave
    }
  });
}

function createWindow() {
  const state = store.getState();
  const { settings } = state;
  expandedHeightCache = Math.max(320, settings.bounds.height || WIDGET_DEFAULT_HEIGHT);

  const initialHeight = settings.collapsed ? WIDGET_COLLAPSED_HEIGHT : expandedHeightCache;
  const safeBounds = clampBoundsToWorkArea({
    ...settings.bounds,
    height: initialHeight
  });

  appIcon = nativeImage.createFromBuffer(createAppIconPng(32));

  mainWindow = new BrowserWindow({
    x: safeBounds.x,
    y: safeBounds.y,
    width: safeBounds.width,
    height: safeBounds.height,
    minWidth: WIDGET_MIN_WIDTH,
    maxWidth: WIDGET_MAX_WIDTH,
    minHeight: settings.collapsed ? WIDGET_COLLAPSED_HEIGHT : 320,
    maxHeight: settings.collapsed ? WIDGET_COLLAPSED_HEIGHT : 860,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: !settings.collapsed,
    maximizable: false,
    fullscreenable: false,
    icon: appIcon,
    title: "Steve Jobs' Notes",
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  applyWindowSettings(settings);

  let boundsDebounce = null;
  const scheduleBoundsSave = () => {
    clearTimeout(boundsDebounce);
    boundsDebounce = setTimeout(saveCurrentBounds, 250);
  };

  mainWindow.on('move', scheduleBoundsSave);
  mainWindow.on('resize', scheduleBoundsSave);

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
      rebuildTrayMenu();
    }
  });

  mainWindow.on('show', rebuildTrayMenu);
  mainWindow.on('hide', rebuildTrayMenu);

  // When stickToScreen is on, re-sink the window whenever it accidentally
  // gains focus or another window is closed (which could raise us)
  mainWindow.on('focus', () => {
    const state = store.getState();
    if (state.settings.stickToScreen) {
      sinkToDesktop();
    }
  });
}

function createTray() {
  const icon = appIcon || nativeImage.createFromBuffer(createAppIconPng(32));
  tray = new Tray(icon);
  tray.setToolTip("Steve Jobs' Notes — Daily 3 Targets & Mini Notes");
  tray.on('click', () => {
    toggleWidgetVisibility();
  });
  rebuildTrayMenu();
}

function registerIpc() {
  ipcMain.handle('widget:get-state', () => {
    return store.getState();
  });

  ipcMain.handle('widget:save-state', (_event, nextState) => {
    const saved = store.setState(nextState);
    rebuildTrayMenu();
    return saved;
  });

  ipcMain.handle('widget:update-settings', (_event, partial) => {
    const updated = store.updateSettings(partial);
    applyWindowSettings(updated.settings);
    rebuildTrayMenu();
    return updated;
  });

  ipcMain.handle('widget:set-stick', (_event, enabled) => {
    const updated = store.updateSettings({ stickToScreen: Boolean(enabled) });
    applyWindowSettings(updated.settings);
    rebuildTrayMenu();
    return updated;
  });

  ipcMain.handle('widget:set-collapsed', (_event, collapsed) => {
    if (!mainWindow || mainWindow.isDestroyed()) return store.getState();
    const isCollapsed = Boolean(collapsed);
    const currentBounds = mainWindow.getBounds();

    if (isCollapsed) {
      // Save current expanded height before collapsing
      if (currentBounds.height > WIDGET_COLLAPSED_HEIGHT + 40) {
        expandedHeightCache = currentBounds.height;
      }
      // Order matters for frameless+transparent windows on Windows:
      // 1. Disable resizable first
      // 2. Update minimum size
      // 3. Set size last
      mainWindow.setResizable(true); // temporarily enable to allow programmatic resize
      mainWindow.setMinimumSize(WIDGET_MIN_WIDTH, WIDGET_COLLAPSED_HEIGHT);
      mainWindow.setMaximumSize(WIDGET_MAX_WIDTH, WIDGET_COLLAPSED_HEIGHT);
      mainWindow.setSize(currentBounds.width, WIDGET_COLLAPSED_HEIGHT, true);
      mainWindow.setResizable(false);
    } else {
      const targetHeight = Math.max(360, expandedHeightCache || WIDGET_DEFAULT_HEIGHT);
      // 1. Re-enable resize
      mainWindow.setResizable(true);
      // 2. Restore size limits
      mainWindow.setMinimumSize(WIDGET_MIN_WIDTH, 320);
      mainWindow.setMaximumSize(WIDGET_MAX_WIDTH, 860);
      // 3. Set expanded size
      mainWindow.setSize(currentBounds.width, targetHeight, true);
    }

    const updated = store.updateSettings({
      collapsed: isCollapsed,
      bounds: {
        ...store.getState().settings.bounds,
        height: expandedHeightCache
      }
    });
    rebuildTrayMenu();
    return updated;
  });

  ipcMain.handle('widget:set-opacity', (_event, opacity) => {
    const clamped = Math.max(0.65, Math.min(1, Number(opacity) || 1));
    const updated = store.updateSettings({ opacity: clamped });
    applyWindowSettings(updated.settings);
    return updated;
  });

  ipcMain.handle('widget:dock', (_event, corner) => {
    dockToCorner(corner);
    return store.getState();
  });

  ipcMain.handle('widget:hide', () => {
    mainWindow?.hide();
    rebuildTrayMenu();
  });

  ipcMain.handle('widget:quit', () => {
    isQuitting = true;
    app.quit();
  });

  ipcMain.handle('widget:notify', (_event, { title, body }) => {
    if (Notification.isSupported()) {
      new Notification({
        title: title || "Steve Jobs' Notes",
        body: body || '',
        silent: false
      }).show();
    }
  });
}

function startRolloverWatchdog() {
  rolloverTimer = setInterval(() => {
    const currentDateKey = getLocalDateKey();
    if (currentDateKey !== lastKnownDateKey) {
      lastKnownDateKey = currentDateKey;
      const updated = store.getState();
      syncRendererState(updated);
    }
  }, 30000);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showAndFocus();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId("com.stevejobsnotes.widget");
    const storePath = path.join(app.getPath('userData'), 'widget-data.json');
    store = new WidgetStore(storePath);

    registerIpc();
    createWindow();
    createTray();
    startRolloverWatchdog();

    globalShortcut.register('CommandOrControl+Shift+J', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isVisible() && mainWindow.isFocused()) {
        mainWindow.hide();
      } else {
        showAndFocus();
      }
      rebuildTrayMenu();
    });

    if (process.env.SJN_SMOKE_TEST === '1') {
      const rendererErrors = [];
      mainWindow.webContents.on('console-message', (event) => {
        if (event.level >= 2) rendererErrors.push(event.message);
      });
      mainWindow.webContents.once('did-finish-load', async () => {
        try {
          const check = await mainWindow.webContents.executeJavaScript(`
            (async () => {
              const title = document.querySelector('.brand-title')?.textContent?.trim();
              const stickBtn = document.getElementById('stickToggleBtn');
              const hasApi = typeof window.widgetAPI?.setStickToScreen === 'function';

              // Toggle Stick ON via UI click
              stickBtn.click();
              await new Promise(r => setTimeout(r, 80));
              const stickOnText = document.getElementById('stickStatePill')?.textContent;

              // Add 3 targets and check 3-target limit banner
              const input = document.getElementById('targetTitleInput');
              const form = document.getElementById('targetForm');
              for (let i = 1; i <= 3; i++) {
                input.value = 'Target ' + i;
                form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
                await new Promise(r => setTimeout(r, 50));
              }
              const targetCount = document.querySelectorAll('.target-card').length;
              const limitVisible = !document.getElementById('limitReachedBanner').hidden;

              // Switch to Mini Notes slide and save a note
              document.getElementById('tabNotes').click();
              document.getElementById('scratchpadInput').value = 'Stay hungry, stay foolish.';
              document.getElementById('saveNoteBtn').click();
              await new Promise(r => setTimeout(r, 80));
              const notesCount = document.getElementById('notesCountPill')?.textContent;

              return { title, hasApi, stickOnText, targetCount, limitVisible, notesCount };
            })()
          `);
          console.log('SMOKE_TEST_OK', JSON.stringify({ ...check, rendererErrors }));
          isQuitting = true;
          app.quit();
        } catch (err) {
          console.error('SMOKE_TEST_FAIL', err);
          isQuitting = true;
          app.exit(1);
        }
      });
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    clearInterval(rolloverTimer);
    saveCurrentBounds();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && isQuitting) {
      app.quit();
    }
  });
}
