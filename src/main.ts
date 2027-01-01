import { app, BrowserWindow, Menu, Tray, nativeImage, ipcMain, powerMonitor, screen, shell } from 'electron';
import { join } from 'node:path';
import { LocalState } from './main/settings';
import { CodexClient } from './main/codex-client';
import { AgyClient, AGY_INSTALL_COMMAND } from './main/agy-client';
import { DeepSeekClient } from './main/deepseek-client';
import {
  anchoredWindowBounds, compactDockEdge, compactSize, compactSizeForWidth, compactSizeForHorizontalWidth,
  dockPositionFromBounds, dragDockedBounds, edgeWindowBounds, fitWindowBounds, nearestDockEdge, restoreDockPosition,
  snapDockedPosition, startupBounds, viewSize,
} from './main/window-layout';
import type { DockEdge, DockPosition } from './main/window-layout';
import type { DockedMovePayload, PinMode, QuotaSnapshot, ViewMode, WidgetSettings } from './shared/types';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let viewMode: ViewMode = 'compact';
let lastDockPosition: DockPosition | null = null;
let isDraggingDocked = false;
let dockedDragResetTimer: NodeJS.Timeout | null = null;
let dockSnapTimer: NodeJS.Timeout | null = null;
let lastContextMenuAt = 0;
let appliedSkipTaskbar: boolean | null = null;
let appliedMinimizable: boolean | null = null;
let appliedTopLevel: string | null = null;
let settings: WidgetSettings;
let state: LocalState;
let client: CodexClient;
let agyClient: AgyClient;
let deepSeekClient: DeepSeekClient;
let latestSnapshot: QuotaSnapshot | null = null;

function isAgySourceEnabled(s: WidgetSettings = settings): boolean {
  return Boolean(s?.enabledSources?.gemini || s?.enabledSources?.geminiThirdParty);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

if (gotLock) {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (viewMode === 'docked') {
      const targetView = settings?.compact !== false ? 'compact' : 'expanded';
      const edge = changeView(targetView);
      sendViewRequest(mainWindow, targetView, true, edge);
    }
    mainWindow.show();
    mainWindow.focus();
  });
  app.whenReady().then(async () => {
    app.setAppUserModelId('com.local.codexquotawidget');
    state = new LocalState(app.getPath('userData'));
    await state.load();
    settings = state.getSettings();
    viewMode = settings.compact ? 'compact' : 'expanded';
    latestSnapshot = state.getSnapshot();
    createWindow();
    createTray();
    applyStartupSetting();
    client = new CodexClient(latestSnapshot, settings.refreshIntervalSec * 1000);
    agyClient = new AgyClient(latestSnapshot?.agy ?? null, {
      intervalMs: settings.refreshIntervalSec * 1000,
      customCliPath: settings.agyCliPath,
      enabled: isAgySourceEnabled(settings),
    });
    deepSeekClient = new DeepSeekClient(
      state.getDeepSeekApiKey(),
      latestSnapshot?.deepseek ?? null,
      settings.refreshIntervalSec * 1000,
    );
    client.on('snapshot', (snapshot) => publishSnapshot(snapshot));
    agyClient.on('snapshot', (agy) => publishSnapshot({ ...(latestSnapshot ?? client.getSnapshot()), agy }));
    deepSeekClient.on('balance', (balance) => publishSnapshot({ ...(latestSnapshot ?? client.getSnapshot()), deepseek: balance }));
    await Promise.all([client.start(), agyClient.start(), deepSeekClient.start()]);
    publishSnapshot(client.getSnapshot());
  });
  app.on('before-quit', () => {
    isQuitting = true;
    cancelDockSnapAnimation();
    client?.stop();
    agyClient?.stop();
    deepSeekClient?.stop();
  });
}

function createWindow(): void {
  const size = viewSize(viewMode, settings.enabledSources, settings.compactScale, settings.compactWidthFactor);
  const window = new BrowserWindow({
    ...startupBounds(size, screen.getPrimaryDisplay().workArea),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    roundedCorners: false,
    resizable: false,
    icon: iconPath(),
    show: false,
    skipTaskbar: false,
    webPreferences: { preload: join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  mainWindow = window;
  appliedSkipTaskbar = false;
  appliedMinimizable = true;
  appliedTopLevel = null;
  window.setMenuBarVisibility(false);
  window.webContents.on('did-finish-load', () => sendViewRequest(window, viewMode, false, lastDockPosition?.edge));
  window.loadFile(join(__dirname, 'renderer', 'index.html'));
  window.once('ready-to-show', () => { applyWindowSize(); window.show(); });
  window.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    hideOrReturnToDock(window);
  });
  window.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: 'deny' }; });

  if (process.platform === 'win32') {
    window.hookWindowMessage(0x0313, () => {
      window.setEnabled(false);
      window.setEnabled(true);
      setImmediate(() => showWidgetContextMenu(window));
    });
  }

  let recoveryQueued = false;
  const recoverDockedWindow = () => {
    if (viewMode !== 'docked' || isQuitting || recoveryQueued) return;
    recoveryQueued = true;
    setImmediate(() => {
      recoveryQueued = false;
      keepDockedVisible(window, true);
    });
  };
  window.on('hide', recoverDockedWindow);
  window.on('minimize', recoverDockedWindow);
  window.on('restore', recoverDockedWindow);
  window.on('blur', recoverDockedWindow);
  window.on('always-on-top-changed', (_event, onTop) => { if (!onTop) recoverDockedWindow(); });
  powerMonitor.on('resume', recoverDockedWindow);
  const visibilityCheck = setInterval(() => keepDockedVisible(window), 2_000).unref();

  let manualCompactMove = false;
  window.on('will-move', () => { manualCompactMove = viewMode === 'compact'; });
  window.on('moved', () => {
    if (!manualCompactMove) return;
    manualCompactMove = false;
    if (viewMode !== 'compact' || !window.isVisible() || window.isMinimized()) return;

    const bounds = window.getBounds();
    const display = screen.getDisplayMatching(bounds);
    const edge = compactDockEdge(bounds, display.workArea);
    if (!edge) return;

    showDocked(window, dockPositionFromBounds(bounds, viewSize('docked', settings.enabledSources), display, edge));
  });

  const repositionDocked = () => {
    if (viewMode === 'docked') applyWindowSize();
  };
  screen.on('display-metrics-changed', repositionDocked);
  screen.on('display-removed', repositionDocked);
  window.once('closed', () => {
    cancelDockSnapAnimation();
    clearDockedDragFlag();
    clearInterval(visibilityCheck);
    powerMonitor.removeListener('resume', recoverDockedWindow);
    screen.removeListener('display-metrics-changed', repositionDocked);
    screen.removeListener('display-removed', repositionDocked);
  });
}

function sendViewRequest(window: BrowserWindow, view: ViewMode, animate = false, edge?: DockEdge): void {
  if (window.isDestroyed()) return;
  window.webContents.send('view:request', { view, animate, ...(edge ? { edge } : {}) });
}

function showAndRestoreFromTray(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (viewMode === 'docked') {
    const targetView = settings?.compact !== false ? 'compact' : 'expanded';
    const edge = changeView(targetView);
    sendViewRequest(mainWindow, targetView, true, edge);
  }
  mainWindow.show();
  mainWindow.focus();
}

async function refreshAll(force = true): Promise<QuotaSnapshot | null> {
  const tasks: Promise<unknown>[] = [
    client?.refresh() ?? Promise.resolve(latestSnapshot ?? state?.getSnapshot()),
    deepSeekClient?.refresh(),
  ];
  if (agyClient && (isAgySourceEnabled() || force)) {
    if (isAgySourceEnabled()) tasks.push(agyClient.refresh(force));
  }
  const [codexSnapshot] = await Promise.all(tasks);
  const current = (codexSnapshot as QuotaSnapshot | null) ?? latestSnapshot ?? state?.getSnapshot();
  if (current) publishSnapshot(current);
  return latestSnapshot ?? current ?? null;
}

function createTray(): void {
  const trayPath = app.isPackaged ? join(process.resourcesPath, 'tray.png') : join(app.getAppPath(), 'assets', 'tray.png');
  const trayIcon = nativeImage.createFromPath(trayPath);
  const trayHiDpiPath = app.isPackaged ? join(process.resourcesPath, 'tray@2x.png') : join(app.getAppPath(), 'assets', 'tray@2x.png');
  const trayHiDpi = nativeImage.createFromPath(trayHiDpiPath);
  if (!trayHiDpi.isEmpty()) trayIcon.addRepresentation({ scaleFactor: 2, buffer: trayHiDpi.toPNG() });
  tray = new Tray(trayIcon);
  tray.setToolTip('AI 额度');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示额度', click: () => showAndRestoreFromTray() },
    { label: '刷新额度', click: () => void refreshAll(true) },
    { label: '偏好设置', click: () => {
      if (!mainWindow) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      const edge = changeView('settings');
      sendViewRequest(mainWindow, 'settings', true, edge);
      mainWindow.show();
      mainWindow.focus();
    } },
    { type: 'separator' },
    { label: '退出组件', click: () => app.quit() },
  ]));
  tray.on('click', () => {
    if (!mainWindow) return;
    if (viewMode === 'docked') { showAndRestoreFromTray(); return; }
    if (mainWindow.isMinimized()) { mainWindow.restore(); mainWindow.show(); mainWindow.focus(); return; }
    if (mainWindow.isVisible()) hideOrReturnToDock(mainWindow);
    else { mainWindow.show(); mainWindow.focus(); }
  });
}

function iconPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'icon-white.png') : join(app.getAppPath(), 'assets', 'codex.png');
}

function publishSnapshot(snapshot: QuotaSnapshot): void {
  latestSnapshot = {
    ...snapshot,
    agy: agyClient?.getSnapshot() ?? snapshot.agy ?? latestSnapshot?.agy ?? null,
    deepseek: deepSeekClient?.getBalance() ?? snapshot.deepseek ?? latestSnapshot?.deepseek ?? null,
  };
  void state?.saveSnapshot(latestSnapshot);
  mainWindow?.webContents.send('quota:update', latestSnapshot);
}

function applyStartupSetting(): void {
  app.setLoginItemSettings({ openAtLogin: settings.launchAtStartup, args: ['--autostart'] });
}

function clearDockedDragFlag(): void {
  isDraggingDocked = false;
  if (dockedDragResetTimer) {
    clearTimeout(dockedDragResetTimer);
    dockedDragResetTimer = null;
  }
}

function cancelDockSnapAnimation(): void {
  if (dockSnapTimer) {
    clearInterval(dockSnapTimer);
    dockSnapTimer = null;
  }
}

function animateDockedBounds(window: BrowserWindow, target: { x: number; y: number; width: number; height: number }): void {
  cancelDockSnapAnimation();
  if (window.isDestroyed() || viewMode !== 'docked') return;
  const start = window.getBounds();
  const dist = Math.hypot(target.x - start.x, target.y - start.y);
  if (dist <= 2) {
    if (target.x !== start.x || target.y !== start.y) window.setBounds(target, false);
    return;
  }
  const duration = Math.max(140, Math.min(220, Math.round(110 + dist * 0.14)));
  const startedAt = performance.now();
  dockSnapTimer = setInterval(() => {
    if (window.isDestroyed() || viewMode !== 'docked') {
      cancelDockSnapAnimation();
      return;
    }
    const t = Math.min(1, (performance.now() - startedAt) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    const x = Math.round(start.x + (target.x - start.x) * eased);
    const y = Math.round(start.y + (target.y - start.y) * eased);
    window.setBounds({ x, y, width: target.width, height: target.height }, false);
    if (t >= 1) cancelDockSnapAnimation();
  }, 12);
}

function showWidgetContextMenu(window: BrowserWindow): void {
  if (window.isDestroyed() || isQuitting) return;
  const now = Date.now();
  if (now - lastContextMenuAt < 180) return;
  lastContextMenuAt = now;

  const openView = (target: Exclude<ViewMode, 'docked'>) => {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    const edge = changeView(target);
    sendViewRequest(window, target, true, edge);
    window.show();
    window.focus();
  };

  const dockNow = () => {
    if (window.isDestroyed() || viewMode !== 'compact') return;
    const bounds = window.getBounds();
    const display = screen.getDisplayMatching(bounds);
    const size = viewSize('docked', settings.enabledSources);
    const edge = nearestDockEdge(bounds, display.workArea);
    showDocked(window, lastDockPosition ?? dockPositionFromBounds(bounds, size, display, edge));
  };

  const hideToTray = () => {
    if (window.isDestroyed()) return;
    clearDockedDragFlag();
    cancelDockSnapAnimation();
    if (viewMode === 'docked') {
      const targetView = settings?.compact !== false ? 'compact' : 'expanded';
      const edge = changeView(targetView);
      sendViewRequest(window, targetView, false, edge);
    }
    window.hide();
  };

  const items: Electron.MenuItemConstructorOptions[] = [
    { label: '刷新额度', click: () => void refreshAll(true) },
  ];

  if (viewMode === 'compact') {
    items.push(
      { label: '展开详情', click: () => openView('expanded') },
      { label: '收回圆球', click: dockNow },
    );
  } else if (viewMode === 'docked') {
    items.push(
      { label: '展开迷你块', click: () => openView('compact') },
      { label: '展开详情', click: () => openView('expanded') },
    );
  } else if (viewMode === 'expanded') {
    items.push({ label: '返回迷你块', click: () => openView('compact') });
  } else {
    items.push({ label: '返回迷你块', click: () => openView('compact') });
  }

  if (viewMode !== 'settings') {
    items.push({ label: '偏好设置', click: () => openView('settings') });
  }

  items.push(
    { type: 'separator' },
    { label: '隐藏到托盘', click: hideToTray },
    { label: '退出组件', click: () => { isQuitting = true; app.quit(); } },
  );

  Menu.buildFromTemplate(items).popup({ window });
}

function changeView(view: Exclude<ViewMode, 'docked'>): DockEdge | undefined {
  clearDockedDragFlag();
  cancelDockSnapAnimation();
  const previousEdge = viewMode === 'docked' ? lastDockPosition?.edge : undefined;
  viewMode = view;
  applyWindowSize(previousEdge);
  return previousEdge;
}

function showDocked(window: BrowserWindow, position: DockPosition, notify = true): DockEdge {
  clearDockedDragFlag();
  cancelDockSnapAnimation();
  lastDockPosition = position;
  viewMode = 'docked';
  applyWindowSize();
  keepDockedVisible(window, true);
  if (notify) sendViewRequest(window, viewMode, true, position.edge);
  return position.edge;
}

function keepDockedVisible(window: BrowserWindow, raise = false): void {
  if (isQuitting || viewMode !== 'docked' || isDraggingDocked || Boolean(dockSnapTimer) || window.isDestroyed()) return;

  const wasHidden = !window.isVisible() || window.isMinimized();
  if (!window.isAlwaysOnTop()) window.setAlwaysOnTop(true, 'screen-saver');
  if (wasHidden) window.showInactive();
  if (window.isMinimized()) window.restore();
  if (lastDockPosition && (wasHidden || raise)) {
    const bounds = window.getBounds();
    const next = dockedBounds(lastDockPosition, window);
    if (Math.abs(bounds.x - next.x) > 1 || Math.abs(bounds.y - next.y) > 1
      || Math.abs(bounds.width - next.width) > 1 || Math.abs(bounds.height - next.height) > 1) {
      window.setBounds(next, false);
    }
  }
  if (raise) window.moveTop();
}

function hideOrReturnToDock(window: BrowserWindow): void {
  if (viewMode === 'docked') keepDockedVisible(window, true);
  else if (lastDockPosition) showDocked(window, lastDockPosition);
  else window.hide();
}

function dockedBounds(position: DockPosition, window: BrowserWindow) {
  const size = viewSize('docked', settings.enabledSources);
  const currentDisplay = screen.getDisplayMatching(window.getBounds());
  const restored = restoreDockPosition(position, size, screen.getAllDisplays(), currentDisplay);
  lastDockPosition = restored.position;
  return restored.bounds;
}

function applyWindowSize(edge?: DockEdge): void {
  if (!mainWindow) return;
  cancelDockSnapAnimation();
  const docked = viewMode === 'docked';
  if (appliedSkipTaskbar !== docked) {
    mainWindow.setSkipTaskbar(docked);
    appliedSkipTaskbar = docked;
  }
  const minimizable = !docked;
  if (appliedMinimizable !== minimizable) {
    mainWindow.setMinimizable(minimizable);
    appliedMinimizable = minimizable;
  }
  const nextSize = viewSize(viewMode, settings.enabledSources, settings.compactScale, settings.compactWidthFactor);
  const bounds = mainWindow.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  let nextBounds;
  if (viewMode === 'docked' && lastDockPosition) nextBounds = dockedBounds(lastDockPosition, mainWindow);
  else if (edge) nextBounds = edgeWindowBounds(bounds, nextSize, area, edge, false);
  else nextBounds = anchoredWindowBounds(bounds, nextSize, area);
  if (bounds.width !== nextBounds.width || bounds.height !== nextBounds.height || bounds.x !== nextBounds.x || bounds.y !== nextBounds.y) {
    mainWindow.setBounds(nextBounds, false);
  }
  const desiredTop = docked
    ? 'screen-saver'
    : viewMode === 'compact'
      ? 'floating'
      : settings.pinMode === 'always'
        ? 'floating'
        : 'off';
  if (appliedTopLevel !== desiredTop) {
    if (desiredTop === 'off') mainWindow.setAlwaysOnTop(false, 'floating');
    else mainWindow.setAlwaysOnTop(true, desiredTop as 'screen-saver' | 'floating');
    appliedTopLevel = desiredTop;
  }
}

function applyPinMode(mode: PinMode): void {
  if (!mainWindow) return;
  const desiredTop = mode === 'always' ? 'floating' : 'off';
  if (appliedTopLevel !== desiredTop) {
    mainWindow.setAlwaysOnTop(mode === 'always', 'floating');
    appliedTopLevel = desiredTop;
  }
}

ipcMain.handle('quota:get', () => {
  const current = latestSnapshot ?? client?.getSnapshot() ?? state?.getSnapshot();
  if (!current) return current;
  return {
    ...current,
    agy: agyClient?.getSnapshot() ?? current.agy ?? null,
    deepseek: deepSeekClient?.getBalance() ?? current.deepseek ?? null,
  };
});
ipcMain.handle('quota:refresh', async () => refreshAll(true));
ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:update', async (_event, patch: Partial<WidgetSettings>) => {
  const safePatch = patch && typeof patch === 'object' ? patch : {};
  settings = await state.updateSettings(safePatch);
  if ('refreshIntervalSec' in safePatch) {
    client?.setIntervalMs(settings.refreshIntervalSec * 1000);
    deepSeekClient?.setIntervalMs(settings.refreshIntervalSec * 1000);
    agyClient?.setIntervalMs(settings.refreshIntervalSec * 1000);
  }
  if ('agyCliPath' in safePatch) {
    agyClient?.setCustomCliPath(settings.agyCliPath);
  }
  if ('enabledSources' in safePatch || 'quotaSource' in safePatch) {
    agyClient?.setEnabled(isAgySourceEnabled(settings));
  }
  if ('launchAtStartup' in safePatch) {
    applyStartupSetting();
  }
  if (
    'pinMode' in safePatch
    || 'enabledSources' in safePatch
    || 'quotaSource' in safePatch
    || 'compactScale' in safePatch
    || 'compactWidthFactor' in safePatch
  ) {
    applyWindowSize();
  }
  mainWindow?.webContents.send('settings:update', settings);
  return settings;
});
ipcMain.handle('view:set', (_event, view: Exclude<ViewMode, 'docked'>) => {
  if (view === 'compact' || view === 'expanded' || view === 'settings') {
    const edge = changeView(view);
    return edge ? { edge } : {};
  }
  return {};
});
ipcMain.handle('window:dock', (event) => {
  const window = mainWindow;
  if (!window || viewMode !== 'compact' || event.sender !== window.webContents) return {};

  const bounds = window.getBounds();
  const display = screen.getDisplayMatching(bounds);
  const size = viewSize('docked', settings.enabledSources);
  const edge = nearestDockEdge(bounds, display.workArea);
  const finalEdge = showDocked(window, lastDockPosition ?? dockPositionFromBounds(bounds, size, display, edge));
  return { edge: finalEdge };
});
ipcMain.on('window:move-docked', (event, payload: DockedMovePayload) => {
  const window = mainWindow;
  if (!window || viewMode !== 'docked' || !lastDockPosition || event.sender !== window.webContents) return;

  const size = viewSize('docked', settings.enabledSources);
  const bounds = window.getBounds();

  if (typeof payload === 'number') {
    if (!Number.isFinite(payload)) return;
    cancelDockSnapAnimation();
    const area = screen.getDisplayMatching(bounds).workArea;
    const next = dockedBounds({ ...lastDockPosition, offsetY: Math.round(payload) - area.y }, window);
    if (next.y !== bounds.y || next.x !== bounds.x) window.setBounds(next, false);
    return;
  }

  if (!payload || typeof payload !== 'object') return;
  if (payload.phase === 'start') {
    cancelDockSnapAnimation();
    return;
  }
  if (typeof payload.y !== 'number' || !Number.isFinite(payload.y)) return;
  const hasX = typeof payload.x === 'number' && Number.isFinite(payload.x);
  const displays = screen.getAllDisplays();
  const fallbackDisplay = screen.getDisplayMatching(bounds);

  if (payload.phase === 'end') {
    clearDockedDragFlag();
    if (hasX) {
      const snapped = snapDockedPosition(
        { x: Math.round(payload.x as number), y: Math.round(payload.y) },
        size,
        displays,
        fallbackDisplay,
      );
      lastDockPosition = snapped.position;
      if (payload.animate) animateDockedBounds(window, snapped.bounds);
      else if (snapped.bounds.x !== bounds.x || snapped.bounds.y !== bounds.y) window.setBounds(snapped.bounds, false);
      return;
    }
    const area = fallbackDisplay.workArea;
    const next = dockedBounds({ ...lastDockPosition, offsetY: Math.round(payload.y) - area.y }, window);
    if (next.y !== bounds.y || next.x !== bounds.x) window.setBounds(next, false);
    return;
  }

  cancelDockSnapAnimation();
  isDraggingDocked = true;
  if (dockedDragResetTimer) clearTimeout(dockedDragResetTimer);
  dockedDragResetTimer = setTimeout(() => { isDraggingDocked = false; dockedDragResetTimer = null; }, 2500).unref();

  if (hasX) {
    const next = dragDockedBounds(
      { x: Math.round(payload.x as number), y: Math.round(payload.y) },
      bounds,
      size,
      displays,
      fallbackDisplay,
    );
    if (next.x !== bounds.x || next.y !== bounds.y) window.setBounds(next, false);
    return;
  }

  const area = fallbackDisplay.workArea;
  const next = dockedBounds({ ...lastDockPosition, offsetY: Math.round(payload.y) - area.y }, window);
  if (next.y !== bounds.y || next.x !== bounds.x) window.setBounds(next, false);
});
ipcMain.handle('window:show-context-menu', (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  showWidgetContextMenu(mainWindow);
});
ipcMain.handle('window:resize-compact', async (_event, requestedWidth: number, persist = false, mode = 'scale') => {
  if (!mainWindow || viewMode !== 'compact') return compactSize(settings.enabledSources, settings.compactScale, settings.compactWidthFactor);
  const size = mode === 'horizontal'
    ? compactSizeForHorizontalWidth(settings.enabledSources, requestedWidth, settings.compactScale)
    : compactSizeForWidth(settings.enabledSources, requestedWidth, settings.compactWidthFactor);
  const { width, height, scale, widthFactor } = size;
  const bounds = mainWindow.getBounds();
  mainWindow.setBounds(fitWindowBounds({ ...bounds, width, height }, screen.getDisplayMatching(bounds).workArea), false);
  settings = { ...settings, compactScale: scale, compactWidthFactor: widthFactor };
  if (persist) {
    settings = await state.updateSettings({ compactScale: scale, compactWidthFactor: widthFactor });
    mainWindow.webContents.send('settings:update', settings);
  }
  return size;
});
ipcMain.handle('deepseek:key:status', () => Boolean(state?.getDeepSeekApiKey()));
ipcMain.handle('deepseek:key:set', async (_event, key: string) => {
  const configured = await state.setDeepSeekApiKey(typeof key === 'string' ? key : '');
  deepSeekClient?.setApiKey(state.getDeepSeekApiKey());
  settings = await state.updateSettings({ deepseekApiKeySet: configured });
  void deepSeekClient?.refresh();
  mainWindow?.webContents.send('settings:update', settings);
  return configured;
});
ipcMain.handle('deepseek:key:clear', async () => {
  await state.clearDeepSeekApiKey();
  deepSeekClient?.setApiKey(null);
  settings = await state.updateSettings({ deepseekApiKeySet: false });
  mainWindow?.webContents.send('settings:update', settings);
});
ipcMain.handle('agy:cli:status', () => {
  if (!agyClient) {
    return { found: false, resolvedPath: null, configuredPath: settings?.agyCliPath ?? '', installCommand: AGY_INSTALL_COMMAND };
  }
  return agyClient.getCliStatus(true);
});
ipcMain.handle('agy:cli:set-path', async (_event, cliPath: string) => {
  const cleaned = typeof cliPath === 'string' ? cliPath.trim() : '';
  settings = await state.updateSettings({ agyCliPath: cleaned });
  agyClient?.setCustomCliPath(settings.agyCliPath);
  const status = agyClient?.getCliStatus(true) ?? {
    found: false,
    resolvedPath: null,
    configuredPath: settings.agyCliPath,
    installCommand: AGY_INSTALL_COMMAND,
  };
  if (isAgySourceEnabled(settings)) {
    void agyClient?.refresh(true);
  }
  mainWindow?.webContents.send('settings:update', settings);
  return status;
});
ipcMain.handle('window:minimize', () => { if (viewMode !== 'docked') mainWindow?.minimize(); });
ipcMain.handle('window:hide', () => { if (mainWindow) hideOrReturnToDock(mainWindow); });
ipcMain.handle('app:quit', () => { isQuitting = true; app.quit(); });
