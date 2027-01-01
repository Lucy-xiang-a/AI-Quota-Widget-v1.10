const { app, BrowserWindow, ipcMain, screen } = require('electron');
const assert = require('node:assert/strict');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const runtime = process.argv[2] ? resolve(process.argv[2]) : join(__dirname, '..', 'dist');
const { viewSize, compactSizeForWidth, compactSizeForHorizontalWidth, dragDockedBounds, fitWindowBounds, snapDockedPosition } = require(join(runtime, 'main', 'window-layout'));
const { mapRateLimitResponse, parseAgyUsageResponse, staleSnapshot } = require(join(runtime, 'main', 'data'));
const { defaultSettings, ensureAtLeastOneSource, deriveLegacyQuotaSource } = require(join(runtime, 'main', 'settings'));

const output = join(__dirname, '..', 'output', 'ui-check');
mkdirSync(output, { recursive: true });
app.setPath('userData', join(output, 'profile'));
app.setPath('sessionData', join(output, 'profile'));
app.setPath('crashDumps', join(output, 'crashes'));
app.disableHardwareAcceleration();

let window;
let settings = {
  ...defaultSettings,
  enabledSources: { codex: true, gemini: true, geminiThirdParty: true, deepseek: true },
  quotaSource: 'both',
};
let view = 'compact';
let resizeCalls = 0;
let savedResize = false;
let refreshCalls = 0;
let contextMenuCalls = 0;
let lastDockedSnap = null;

const nowSec = Math.floor(Date.now() / 1000);
const sampleAgy = parseAgyUsageResponse({
  planName: 'Google AI Pro',
  aiCredits: { remaining: 420, total: 500 },
  groups: [
    {
      name: 'Gemini Models',
      buckets: [
        { id: 'gemini-5h', window: '5h', remaining_fraction: 0.76, reset_time: nowSec + 3 * 3600 + 25 * 60 },
        { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.64, reset_time: nowSec + 4 * 86400 + 6 * 3600 },
      ],
    },
    {
      name: 'Claude and GPT models',
      buckets: [
        { id: '3p-5h', window: '5h', remaining_fraction: 0.45, reset_time: nowSec + 1 * 3600 + 48 * 60 },
        { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.25, reset_time: nowSec + 5 * 86400 + 2 * 3600 },
      ],
    },
  ],
}, 'C:\\Users\\1\\AppData\\Local\\agy\\bin\\agy.exe');

const snapshot = {
  primary: { label: '5小时', remainingPercent: 88, windowDurationMins: 300, resetsAt: nowSec + 4 * 3600 + 12 * 60 },
  secondary: { label: '1周', remainingPercent: 72, windowDurationMins: 10080, resetsAt: nowSec + 6 * 86400 + 5 * 3600 },
  state: 'connected',
  updatedAt: Date.now(),
  planType: 'plus',
  agy: sampleAgy,
  deepseek: { totalBalance: 3.85, state: 'connected', updatedAt: Date.now() },
};

function resize() {
  const size = viewSize(view, settings.enabledSources, settings.compactScale, settings.compactWidthFactor);
  window.setContentSize(size.width, size.height, false);
}

ipcMain.handle('quota:get', () => snapshot);
ipcMain.handle('quota:refresh', () => { refreshCalls += 1; return snapshot; });
ipcMain.handle('settings:get', () => settings);
ipcMain.handle('deepseek:key:status', () => false);
ipcMain.handle('agy:cli:status', () => ({
  found: true,
  resolvedPath: 'C:\\Users\\1\\AppData\\Local\\agy\\bin\\agy.exe',
  configuredPath: settings.agyCliPath || '',
  installCommand: 'irm https://antigravity.google/cli/install.ps1 | iex',
}));
ipcMain.handle('agy:cli:set-path', (_event, p) => {
  settings = { ...settings, agyCliPath: p || '' };
  window.webContents.send('settings:update', settings);
  return {
    found: Boolean(p),
    resolvedPath: p || null,
    configuredPath: settings.agyCliPath,
    installCommand: 'irm https://antigravity.google/cli/install.ps1 | iex',
  };
});
ipcMain.handle('view:set', (_event, next) => {
  const prevEdge = view === 'docked' ? (lastDockedSnap?.edge || 'left') : undefined;
  view = next;
  resize();
  return prevEdge ? { edge: prevEdge } : {};
});
ipcMain.handle('window:dock', () => {
  view = 'docked';
  resize();
  const edge = lastDockedSnap?.edge || 'left';
  window.webContents.send('view:request', { view, animate: false, edge });
  return { edge };
});
ipcMain.on('window:move-docked', (_event, payload) => {
  if (view !== 'docked') return;
  const bounds = window.getBounds();
  const displays = screen.getAllDisplays();
  const display = screen.getDisplayMatching(bounds);
  const size = viewSize('docked', settings.enabledSources);
  if (typeof payload === 'number') {
    window.setBounds(fitWindowBounds({ ...bounds, ...size, y: Math.round(payload) }, display.workArea), false);
    return;
  }
  if (!payload || typeof payload !== 'object' || payload.phase === 'start' || !Number.isFinite(payload.y)) return;
  const hasX = typeof payload.x === 'number' && Number.isFinite(payload.x);
  if (payload.phase === 'end' && hasX) {
    const snapped = snapDockedPosition({ x: Math.round(payload.x), y: Math.round(payload.y) }, size, displays, display);
    lastDockedSnap = snapped.position;
    window.setBounds(snapped.bounds, false);
    return;
  }
  if (hasX) {
    window.setBounds(dragDockedBounds({ x: Math.round(payload.x), y: Math.round(payload.y) }, bounds, size, displays, display), false);
    return;
  }
  window.setBounds(fitWindowBounds({ ...bounds, ...size, y: Math.round(payload.y) }, display.workArea), false);
});
ipcMain.handle('window:show-context-menu', () => {
  contextMenuCalls += 1;
});
ipcMain.handle('window:resize-compact', (_event, width, persist, mode) => {
  resizeCalls += 1;
  const size = mode === 'horizontal'
    ? compactSizeForHorizontalWidth(settings.enabledSources, width, settings.compactScale)
    : compactSizeForWidth(settings.enabledSources, width, settings.compactWidthFactor);
  settings = { ...settings, compactScale: size.scale, compactWidthFactor: size.widthFactor };
  resize();
  if (persist) {
    savedResize = true;
    window.webContents.send('settings:update', settings);
  }
  return size;
});
ipcMain.handle('settings:update', (_event, patch) => {
  const nextEnabled = patch.enabledSources
    ? ensureAtLeastOneSource(patch.enabledSources, settings.enabledSources)
    : settings.enabledSources;
  settings = {
    ...settings,
    ...patch,
    enabledSources: nextEnabled,
    quotaSource: deriveLegacyQuotaSource(nextEnabled),
  };
  resize();
  window.webContents.send('settings:update', settings);
  return settings;
});

const pause = () => new Promise((resolve) => setTimeout(resolve, 80));
const evaluate = (code) => window.webContents.executeJavaScript(code);
const sendPointer = (event) => {
  const origin = window.getContentBounds();
  window.webContents.sendInputEvent({ ...event, globalX: origin.x + event.x, globalY: origin.y + event.y });
};

const combos = [
  { name: 'codex-only', enabled: { codex: true, gemini: false, geminiThirdParty: false, deepseek: false } },
  { name: 'gemini-only', enabled: { codex: false, gemini: true, geminiThirdParty: false, deepseek: false } },
  { name: 'deepseek-only', enabled: { codex: false, gemini: false, geminiThirdParty: false, deepseek: true } },
  { name: 'codex-deepseek', enabled: { codex: true, gemini: false, geminiThirdParty: false, deepseek: true } },
  { name: 'three-rings', enabled: { codex: true, gemini: true, geminiThirdParty: true, deepseek: false } },
  { name: 'all-four', enabled: { codex: true, gemini: true, geminiThirdParty: true, deepseek: true } },
];

app.whenReady().then(async () => {
  window = new BrowserWindow({
    width: 548, height: 88, frame: false, show: false,
    transparent: true, backgroundColor: '#00000000', hasShadow: false, roundedCorners: false,
    webPreferences: {
      preload: join(runtime, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    },
  });
  await window.loadFile(join(runtime, 'renderer', 'index.html'));
  await pause();

  // Verify orange-white light theme vs unchanged dark theme
  for (const theme of ['light', 'dark']) {
    settings = { ...settings, theme };
    window.webContents.send('settings:update', settings);
    await pause();
    const themeVars = await evaluate(`(() => {
      const cs = getComputedStyle(document.body);
      const headerBg = getComputedStyle(document.querySelector('#expanded-view .window-header')).backgroundImage;
      return {
        accent: cs.getPropertyValue('--accent').trim(),
        switchOn: cs.getPropertyValue('--switch-on').trim(),
        ringGreen: cs.getPropertyValue('--ring-green').trim(),
        bg: cs.getPropertyValue('--bg').trim(),
        headerBg,
      };
    })()`);
    if (theme === 'light') {
      assert.equal(themeVars.accent, '#f97316', 'light theme must use orange accent');
      assert.equal(themeVars.switchOn, '#f97316', 'light theme switches must be orange');
      assert.equal(themeVars.ringGreen, '#1e9e63', 'ring semantic green must remain green');
      assert.match(themeVars.headerBg, /linear-gradient/, 'light theme header must feature warm apricot-orange glow');
    } else {
      assert.equal(themeVars.switchOn, '#39c985', 'dark theme switch color must remain unchanged');
      assert.equal(themeVars.headerBg, 'none', 'dark theme header must remain transparent without gradient');
    }
  }

  for (const combo of combos) {
    const isDsOnly = !combo.enabled.codex && !combo.enabled.gemini && !combo.enabled.geminiThirdParty && combo.enabled.deepseek;
    for (const theme of ['light', 'dark']) {
      const scales = [0.75, 1, 1.75];
      const widths = [1, 0.93, isDsOnly ? 0.85 : 0.72];
      for (const scale of scales) {
        for (const widthFactor of widths) {
          settings = {
            ...settings,
            enabledSources: combo.enabled,
            quotaSource: deriveLegacyQuotaSource(combo.enabled),
            theme,
            compactScale: scale,
            compactWidthFactor: widthFactor,
          };
          view = 'compact';
          resize();
          window.webContents.send('settings:update', settings);
          window.webContents.send('view:request', 'compact');
          await pause();

          const result = await evaluate(`(() => {
            const root = document.getElementById('compact-view');
            const rect = root.getBoundingClientRect();
            const visibleEls = [
              document.getElementById('compact-refresh-button'),
              document.getElementById('dock-button'),
              document.getElementById('compact-settings-button'),
              document.getElementById('expand-button'),
              document.getElementById('compact-status'),
              ...[...root.querySelectorAll('.compact-provider:not(.hidden) .provider-icon')],
              ...[...root.querySelectorAll('.compact-provider:not(.hidden) .compact-provider-label')],
              ...[...root.querySelectorAll('.compact-provider:not(.hidden) .compact-ring-item:not(.hidden) strong')],
              ...[...root.querySelectorAll('.compact-provider:not(.hidden) .compact-ring-item:not(.hidden) .compact-ring-label')],
              ...[...root.querySelectorAll('.compact-provider:not(.hidden) .compact-ring-item:not(.hidden) .compact-ring-reset:not(.hidden)')],
              ...(!document.getElementById('compact-deepseek').classList.contains('hidden') ? [document.getElementById('compact-deepseek-balance')] : []),
            ];
            const errors = [];
            for (const el of visibleEls) {
              const r = el.getBoundingClientRect();
              if (!r.width || !r.height || r.left < 0 || r.top < 0 || r.right > rect.right + 0.5 || r.bottom > rect.bottom + 0.5 || el.scrollWidth > el.clientWidth + 1) {
                errors.push(el.id || el.textContent);
              }
            }
            const topbar = root.querySelector('.compact-topbar').getBoundingClientRect();
            const brand = root.querySelector('.compact-brand').getBoundingClientRect();
            const controls = root.querySelector('.compact-actions').getBoundingClientRect();
            const providers = root.querySelector('.compact-providers').getBoundingClientRect();
            if (brand.right > controls.left + 0.5) errors.push('topbar brand overlaps controls');
            if (topbar.bottom > providers.top + 0.5) errors.push('topbar overlaps grid');

            for (const row of ['0', '1']) {
              const rowLabels = [...root.querySelectorAll('.compact-provider:not(.hidden)[data-row="' + row + '"] .compact-provider-label')]
                .map(el => el.getBoundingClientRect().top);
              if (rowLabels.length > 1 && Math.max(...rowLabels) - Math.min(...rowLabels) > 1.5) {
                errors.push('unaligned row ' + row + ' labels');
              }
            }
            return {
              errors,
              thirdPartyTitle: document.getElementById('compact-thirdparty-title')?.textContent,
              thirdPartyLabel: document.getElementById('compact-thirdparty-primary-label')?.textContent,
              thirdPartyPct: document.getElementById('compact-thirdparty-primary-value')?.textContent,
              thirdPartyReset: document.getElementById('compact-thirdparty-primary-reset')?.textContent,
            };
          })()`);

          assert.deepEqual(result.errors, [], `${combo.name}/${theme}/${scale}/${widthFactor}: clipped or overlapping elements: ${result.errors.join(', ')}`);
          if (combo.name === 'all-four') {
            assert.equal(result.thirdPartyTitle, 'Gemini的第三方', 'third-party block title must clearly say Gemini的第三方');
            assert.equal(result.thirdPartyLabel, '5小时', 'single-ring compact mode must prioritize the 5-hour window');
            assert.equal(result.thirdPartyPct, '45%');
            if (widthFactor >= 0.9) {
              assert.match(result.thirdPartyReset, /重置$/, 'normal compact mode must show compact reset countdown suffix');
            } else {
              assert.match(result.thirdPartyReset, /^[0-9]+[dhm]/, 'narrow compact mode must show ultra-compact reset duration');
            }
          }

          const shot = await window.webContents.capturePage();
          const bitmap = shot.toBitmap();
          const { width, height } = shot.getSize();
          for (const pixel of [0, width - 1, width * (height - 1), width * height - 1]) {
            assert.equal(bitmap[pixel * 4 + 3], 0, `${combo.name}/${theme}/${scale}: corner must be transparent`);
          }
          if (scale === 1 && widthFactor === 1) {
            writeFileSync(join(output, `${combo.name}-${theme}.png`), shot.toPNG());
          }
          if (combo.name === 'all-four' && theme === 'light' && scale === 1 && widthFactor === 0.72) {
            writeFileSync(join(output, `all-four-narrow-light.png`), shot.toPNG());
          }
        }
      }
    }

    // Check expanded & settings views for each combo
    settings = { ...settings, compactScale: 1, compactWidthFactor: 1, theme: 'light' };
    resize();
    window.webContents.send('settings:update', settings);
    await pause();
    await evaluate(`document.getElementById('expand-button').click()`);
    await pause();
    assert.equal(view, 'expanded');
    const footerFits = await evaluate(`(() => {
      const footer = document.querySelector('.panel-footer').getBoundingClientRect();
      const settingsBtn = document.getElementById('expanded-settings-button').getBoundingClientRect();
      const cards = [...document.querySelectorAll('#expanded-view .provider-section:not(.hidden)')].map(el => ({
        r: el.getBoundingClientRect(),
        overflow: el.scrollHeight > el.clientHeight + 2,
      }));
      const noOverlap = cards.every((c, i) => !c.overflow && (i === 0 || cards[i - 1].r.bottom <= c.r.top + 0.5));
      return footer.bottom <= innerHeight + 1 && footer.height >= 52 && settingsBtn.right <= innerWidth && noOverlap;
    })()`);
    assert.ok(footerFits, `${combo.name}: panel footer and settings button must fit`);
    writeFileSync(join(output, `expanded-${combo.name}-light.png`), (await window.webContents.capturePage()).toPNG());
    await evaluate(`document.getElementById('expanded-compact-button').click()`);
    await pause();
  }

  // Capture settings screenshot in new orange-white theme & test return-view + segmented control + compact toggle
  settings = {
    ...settings,
    theme: 'light',
    enabledSources: { codex: true, gemini: true, geminiThirdParty: true, deepseek: true },
    quotaSource: 'both',
  };
  window.webContents.send('settings:update', settings);
  await pause();

  // One-click refresh directly from mini block topbar
  refreshCalls = 0;
  await evaluate(`document.getElementById('compact-refresh-button').click()`);
  await pause();
  assert.equal(refreshCalls, 1, 'compact refresh button must trigger quota refresh directly');

  // Expanded -> Settings -> Back must return to Expanded without mutating settings.compact
  await evaluate(`document.getElementById('expand-button').click()`);
  await pause();
  assert.equal(view, 'expanded');
  await evaluate(`document.getElementById('expanded-settings-button').click()`);
  await pause();
  assert.equal(view, 'settings');
  writeFileSync(join(output, 'settings-orange-light.png'), (await window.webContents.capturePage()).toPNG());

  // Toggling startup mini-mode must NOT kick user out of settings
  await evaluate(`document.getElementById('compact-toggle').click()`);
  await pause();
  assert.equal(view, 'settings', 'toggling mini-mode preference must stay in settings');
  assert.equal(settings.compact, false);

  // Clicking theme segmented control switches rapidly without race or stuck class
  await evaluate(`document.querySelector('[data-theme-value="dark"]').click()`);
  await evaluate(`document.querySelector('[data-theme-value="light"]').click()`);
  await evaluate(`document.querySelector('[data-theme-value="dark"]').click()`);
  await pause();
  assert.equal(settings.theme, 'dark');
  assert.equal(await evaluate(`document.getElementById('theme-segmented').dataset.value`), 'dark');
  await evaluate(`document.querySelector('[data-theme-value="light"]').click()`);
  await pause();
  assert.equal(settings.theme, 'light');
  assert.equal(await evaluate(`document.documentElement.classList.contains('theme-sweeping')`), false);

  // Back returns to expanded (origin view), without forcing settings.compact back to true
  await evaluate(`document.getElementById('back-button').click()`);
  await pause();
  assert.equal(view, 'expanded', 'back button must return to previous view (expanded)');
  assert.equal(settings.compact, false, 'returning from settings must not overwrite compact preference');

  // Return to compact for resize & docked tests
  await evaluate(`document.getElementById('expanded-compact-button').click()`);
  await pause();
  assert.equal(view, 'compact');

  // Clicking a mini-block card directly expands and focuses that provider section
  await evaluate(`document.getElementById('compact-thirdparty').click()`);
  await pause();
  assert.equal(view, 'expanded', 'clicking a mini-block card must open expanded view');
  await evaluate(`document.getElementById('expanded-compact-button').click()`);
  await pause();
  assert.equal(view, 'compact');

  // Right-click on compact view triggers custom context menu
  contextMenuCalls = 0;
  await evaluate(`document.getElementById('compact-view').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
  await pause();
  assert.equal(contextMenuCalls, 1, 'right-click on compact view must open custom context menu');

  // Test resize handles & coalescing (including diagonal screenY drag and isPrimary guard)
  window.showInactive();
  await pause();
  resizeCalls = 0;
  savedResize = false;
  await evaluate(`(() => {
    document.getElementById('compact-resize-handle').dispatchEvent(new PointerEvent('pointerdown', { screenX: 100, screenY: 100, isPrimary: true }));
    for (let x = 101; x <= 145; x++) window.dispatchEvent(new PointerEvent('pointermove', { screenX: x, screenY: x, isPrimary: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { screenX: 145, screenY: 145, isPrimary: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(resizeCalls > 0 && resizeCalls <= 3, 'rapid pointer events must be coalesced');
  assert.ok(savedResize, 'final resize must be saved');
  assert.ok(settings.compactScale > 1);

  // Pure vertical pull on bottom-right resize handle must also scale proportionally
  const scaleBeforeVert = settings.compactScale;
  resizeCalls = 0;
  savedResize = false;
  await evaluate(`(() => {
    document.getElementById('compact-resize-handle').dispatchEvent(new PointerEvent('pointerdown', { screenX: 100, screenY: 100, isPrimary: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { screenX: 100, screenY: 140, isPrimary: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { screenX: 100, screenY: 140, isPrimary: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 250));
  assert.ok(savedResize, 'vertical diagonal resize must persist');
  assert.ok(settings.compactScale > scaleBeforeVert, 'dragging bottom-right handle downward must scale up');

  const heightBefore = window.getContentSize()[1];
  const widthBefore = window.getContentSize()[0];
  resizeCalls = 0;
  savedResize = false;
  await evaluate(`(() => {
    document.getElementById('compact-width-handle').dispatchEvent(new PointerEvent('pointerdown', { screenX: 220, isPrimary: true }));
    for (let x = 219; x >= 110; x--) window.dispatchEvent(new PointerEvent('pointermove', { screenX: x, isPrimary: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { screenX: 110, isPrimary: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(resizeCalls > 0 && resizeCalls <= 3);
  assert.ok(savedResize);
  assert.ok(Math.abs(window.getContentSize()[1] - heightBefore) <= 1, 'horizontal resize must retain height');
  assert.ok(window.getContentSize()[0] < widthBefore);
  assert.equal(await evaluate(`document.getElementById('compact-view').dataset.narrow`), 'true');

  // Test docked ball urgent provider selection across all 4 sources
  settings.compactScale = 1;
  settings.compactWidthFactor = 1;
  settings.theme = 'light';
  window.webContents.send('settings:update', settings);
  window.webContents.send('quota:update', snapshot);
  await pause();
  await evaluate(`document.getElementById('dock-button').click()`);
  await pause();
  assert.equal(view, 'docked');
  assert.ok(Math.abs(window.getContentSize()[0] - 76) <= 1 && Math.abs(window.getContentSize()[1] - 76) <= 1);
  // Comparing 5h quotas across Codex (88%), Gemini (76%), Third-Party (45%) -> picks Third-Party 5h 45%!
  assert.equal(await evaluate(`document.getElementById('docked-percent').textContent`), '45%');
  assert.equal(await evaluate(`document.getElementById('docked-label').textContent.replace(/\\s+/g, '')`), 'Gemini的第三方');
  assert.equal(await evaluate(`document.getElementById('docked-ring').dataset.level`), 'yellow');
  const dockedFonts = await evaluate(`(() => ({
    pctSize: parseFloat(getComputedStyle(document.getElementById('docked-percent')).fontSize),
    labelSize: parseFloat(getComputedStyle(document.getElementById('docked-label')).fontSize),
  }))()`);
  assert.ok(dockedFonts.pctSize >= 15, 'docked percentage font must be enlarged');
  assert.ok(dockedFonts.labelSize >= 10, 'text under percentage in docked ball must be readable without clipping');
  const ballShot = await window.webContents.capturePage();
  assert.equal(ballShot.toBitmap()[3], 0, 'docked ball corners must be transparent');
  writeFileSync(join(output, 'docked-urgent-orange-light.png'), ballShot.toPNG());

  // Right-click on docked ball triggers custom context menu
  contextMenuCalls = 0;
  await evaluate(`document.getElementById('docked-view').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`);
  await pause();
  assert.equal(contextMenuCalls, 1, 'right-click on docked ball must open custom context menu');

  // Horizontal drag across midline snaps docked ball to opposite edge
  lastDockedSnap = null;
  const workArea = screen.getDisplayMatching(window.getBounds()).workArea;
  window.setBounds({ x: workArea.x + 8, y: workArea.y + 200, width: 76, height: 76 }, false);
  await pause();
  await evaluate(`(() => {
    const ball = document.getElementById('docked-view');
    ball.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, screenX: 40, screenY: 240, isPrimary: true, pointerType: 'mouse' }));
    ball.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, screenX: ${workArea.x + Math.round(workArea.width * 0.78)}, screenY: 280, isPrimary: true, pointerType: 'mouse' }));
    ball.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, screenX: ${workArea.x + Math.round(workArea.width * 0.78)}, screenY: 280, isPrimary: true, pointerType: 'mouse' }));
  })()`);
  await pause();
  assert.equal(lastDockedSnap?.edge, 'right', 'dragging docked ball past horizontal midline must snap to opposite edge');

  // Docked ball 0% fallback tests:
  // 1) Third-Party hits 0% -> skip 0% Third-Party, pick next lowest positive (Gemini 76%)
  const thirdPartyZeroSnap = {
    ...snapshot,
    agy: {
      ...sampleAgy,
      thirdParty: {
        ...sampleAgy.thirdParty,
        primary: { ...sampleAgy.thirdParty.primary, remainingPercent: 0 },
      },
    },
  };
  window.webContents.send('quota:update', thirdPartyZeroSnap);
  await pause();
  assert.equal(await evaluate(`document.getElementById('docked-codex').classList.contains('hidden')`), false);
  assert.equal(await evaluate(`document.getElementById('docked-percent').textContent`), '76%', 'when 3P is 0%, docked ball must switch to next lowest >0% model (Gemini)');
  assert.equal(await evaluate(`document.getElementById('docked-label').textContent`), 'Gemini');

  // 2) All 3 ring models hit 0%, DeepSeek has ¥ 3.85 -> docked ball falls back to DeepSeek
  const allRingsZeroSnap = {
    ...snapshot,
    primary: { ...snapshot.primary, remainingPercent: 0, resetsAt: nowSec + 5000 },
    agy: {
      ...sampleAgy,
      gemini: { ...sampleAgy.gemini, primary: { ...sampleAgy.gemini.primary, remainingPercent: 0, resetsAt: nowSec + 1800 } },
      thirdParty: { ...sampleAgy.thirdParty, primary: { ...sampleAgy.thirdParty.primary, remainingPercent: 0, resetsAt: nowSec + 3600 } },
    },
  };
  window.webContents.send('quota:update', allRingsZeroSnap);
  await pause();
  assert.equal(await evaluate(`document.getElementById('docked-deepseek').classList.contains('hidden')`), false, 'when all AI models hit 0%, docked ball must fall back to DeepSeek balance');
  assert.equal(await evaluate(`document.getElementById('docked-amount').textContent`), '¥ 3.85');

  // 3) All 3 ring models hit 0% AND DeepSeek is 0 -> fall back to soonest-resetting 0% model (Gemini)
  window.webContents.send('quota:update', {
    ...allRingsZeroSnap,
    deepseek: { totalBalance: 0, state: 'connected', updatedAt: Date.now() },
  });
  await pause();
  assert.equal(await evaluate(`document.getElementById('docked-codex').classList.contains('hidden')`), false);
  assert.equal(await evaluate(`document.getElementById('docked-percent').textContent`), '0%');
  assert.equal(await evaluate(`document.getElementById('docked-label').textContent`), 'Gemini', 'when all models and DeepSeek are 0, docked ball must show soonest-resetting 0% model');

  // Restore original snapshot before single-provider check
  window.webContents.send('quota:update', snapshot);
  await pause();

  // Also capture single-provider docked ball showing enlarged "5小时"
  settings = {
    ...settings,
    enabledSources: { codex: true, gemini: false, geminiThirdParty: false, deepseek: false },
  };
  window.webContents.send('settings:update', settings);
  await pause();
  assert.equal(await evaluate(`document.getElementById('docked-label').textContent`), '5小时');
  writeFileSync(join(output, 'docked-codex-5h-light.png'), (await window.webContents.capturePage()).toPNG());

  // Keyboard Enter on docked ball restores compact view
  const keyboard = window.webContents.debugger;
  keyboard.attach('1.3');
  const tab = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 };
  await keyboard.sendCommand('Input.dispatchKeyEvent', { ...tab, type: 'rawKeyDown' });
  await keyboard.sendCommand('Input.dispatchKeyEvent', { ...tab, type: 'keyUp' });
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
  await keyboard.sendCommand('Input.dispatchKeyEvent', { ...enter, type: 'keyDown', text: '\r' });
  await keyboard.sendCommand('Input.dispatchKeyEvent', { ...enter, type: 'keyUp' });
  await pause();
  keyboard.detach();
  assert.equal(view, 'compact', 'Enter on docked ball must restore compact view');
  assert.equal(await evaluate(`document.getElementById('compact-view').classList.contains('view-invisible')`), false, 'restored compact view must be visible');

  console.log('PASS: orange-white light theme, unchanged dark theme, 4-provider combinations, urgent ring selection, and docked ball');
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
