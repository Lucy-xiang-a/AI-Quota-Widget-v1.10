const api = window.codexQuota;
const $ = (id) => document.getElementById(id);
let settings;
let snapshot;
let agyCliInfo = { found: false, resolvedPath: null, configuredPath: '', installCommand: 'irm https://antigravity.google/cli/install.ps1 | iex' };
let currentView = 'compact';
let returnView = 'compact';
let lastDockEdge = 'left';
let viewTransitionSeq = 0;
let isDockTransitioning = false;
let resizeState = null;
let dockDrag = null;
let suppressDockClick = false;
let suppressDockClickTimer = null;
let topbarLongPressTimer = null;
let viewTouched = false;
let isRefreshing = false;
let activeAppliedTheme = null;
let activeThemeTransition = null;
let themeRequestSeq = 0;
let pendingThemeTarget = null;

const PROVIDER_SECTION_IDS = {
  codex: 'expanded-codex-content',
  gemini: 'expanded-gemini-content',
  geminiThirdParty: 'expanded-thirdparty-content',
  deepseek: 'expanded-deepseek-card',
};

const compactView = $('compact-view');
const dockedView = $('docked-view');
const expandedView = $('expanded-view');
const settingsView = $('settings-view');
const themeSegmented = $('theme-segmented');
const RING_CIRCUMFERENCE = 2 * Math.PI * 18;
const compactAmount = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

function getEnabledSources(s = settings) {
  if (s?.enabledSources && typeof s.enabledSources === 'object') {
    const e = s.enabledSources;
    if (e.codex || e.gemini || e.geminiThirdParty || e.deepseek) return e;
  }
  const legacy = s?.quotaSource;
  if (legacy === 'deepseek') return { codex: false, gemini: false, geminiThirdParty: false, deepseek: true };
  if (legacy === 'both') return { codex: true, gemini: false, geminiThirdParty: false, deepseek: true };
  if (legacy === 'codex') return { codex: true, gemini: false, geminiThirdParty: false, deepseek: false };
  return { codex: true, gemini: true, geminiThirdParty: true, deepseek: false };
}

function countRingProviders(enabled) {
  return Number(Boolean(enabled.codex)) + Number(Boolean(enabled.gemini)) + Number(Boolean(enabled.geminiThirdParty));
}

function countTotalSources(enabled) {
  return countRingProviders(enabled) + Number(Boolean(enabled.deepseek));
}

function updateCompactScale() {
  const scale = Math.max(0.75, Math.min(1.75, settings?.compactScale ?? 1));
  compactView.style.setProperty('--compact-scale', scale.toFixed(3));
  const enabled = getEnabledSources();
  const ringCount = countRingProviders(enabled);
  const totalCount = countTotalSources(enabled);
  const narrowAt = 0.90;
  compactView.dataset.narrow = String((settings?.compactWidthFactor ?? 1) < narrowAt);
  compactView.dataset.ringCount = String(ringCount);
  compactView.dataset.deepseek = String(Boolean(enabled.deepseek));
  compactView.dataset.gridCols = totalCount <= 1 ? '1' : '2';
  compactView.dataset.singleProviderDual = String(totalCount === 1 && ringCount === 1);
}

updateCompactScale();

const VIEW_ANIM_CLASSES = [
  'view-invisible',
  'view-enter',
  'view-exit',
  'view-enter-from-left',
  'view-enter-from-right',
  'view-exit-to-dock-left',
  'view-exit-to-dock-right',
  'docked-enter',
  'docked-exit',
];

function viewElementFor(view) {
  if (view === 'compact') return compactView;
  if (view === 'docked') return dockedView;
  if (view === 'expanded') return expandedView;
  return settingsView;
}

function clearViewAnimClasses(el) {
  if (!el) return;
  clearTimeout(el._enterTimer);
  el.classList.remove(...VIEW_ANIM_CLASSES);
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function estimateDockEdge() {
  const availWidth = window.screen?.availWidth || 1920;
  const availLeft = window.screen?.availLeft || 0;
  const centerX = window.screenX + (window.outerWidth || window.innerWidth || 0) / 2;
  return centerX <= availLeft + availWidth / 2 ? 'left' : 'right';
}

function triggerViewEnter(view, enterClass = null) {
  if (document.hidden || reducedMotionQuery.matches) return;
  const el = viewElementFor(view);
  const cls = enterClass || (view === 'docked' ? 'docked-enter' : 'view-enter');
  clearViewAnimClasses(el);
  el.classList.add(cls);
  el._enterTimer = setTimeout(() => el.classList.remove(cls), 340);
}

function renderView(view, animate = false, edge = undefined, fromView = currentView) {
  const wasDocked = fromView === 'docked';
  const prev = fromView;
  const keyboardFocus = document.activeElement?.matches(':focus-visible');
  if (edge === 'left' || edge === 'right') lastDockEdge = edge;
  if (wasDocked && view !== 'docked') clearDockDrag();
  if (view === 'settings' && (prev === 'compact' || prev === 'expanded')) {
    returnView = prev;
  }
  currentView = view;
  for (const v of ['compact', 'docked', 'expanded', 'settings']) {
    const el = viewElementFor(v);
    if (v !== view) clearViewAnimClasses(el);
    el.classList.toggle('hidden', v !== view);
  }
  if (animate && prev !== view) {
    let enterClass = null;
    if (view === 'compact' && prev === 'docked') {
      enterClass = lastDockEdge === 'right' ? 'view-enter-from-right' : 'view-enter-from-left';
    } else if (view === 'docked') {
      enterClass = 'docked-enter';
    }
    triggerViewEnter(view, enterClass);
  } else {
    clearViewAnimClasses(viewElementFor(view));
  }
  if (view === 'settings') {
    if (animate && !reducedMotionQuery.matches) {
      setTimeout(() => { if (currentView === 'settings') void refreshAgyCliStatus(); }, 220);
    } else {
      void refreshAgyCliStatus();
    }
  }
  if (keyboardFocus && view === 'docked') dockedView.focus({ preventScroll: true });
  if (keyboardFocus && wasDocked && view === 'compact') $('expand-button').focus({ preventScroll: true });
}

async function showView(view, options = false) {
  viewTouched = true;
  const opts = typeof options === 'boolean' ? { animate: options } : (options || {});
  const animate = Boolean(opts.animate);
  const skipExit = Boolean(opts.skipExit);
  const targetProvider = opts.targetProvider || null;
  const seq = ++viewTransitionSeq;
  const prev = currentView;

  if (view === 'settings' && (prev === 'compact' || prev === 'expanded')) {
    returnView = prev;
  }

  const wantAnim = animate && prev !== view && !document.hidden && !reducedMotionQuery.matches;
  if (!wantAnim) {
    const res = await api.setView(view);
    if (seq !== viewTransitionSeq) return;
    renderView(view, false, res?.edge, prev);
    if (targetProvider) {
      const section = $(PROVIDER_SECTION_IDS[targetProvider]);
      if (section && !section.classList.contains('hidden')) {
        section.scrollIntoView({ behavior: 'instant', block: 'nearest' });
      }
    }
    return;
  }

  const prevEl = viewElementFor(prev);
  const nextEl = viewElementFor(view);

  if (!skipExit) {
    clearViewAnimClasses(prevEl);
    prevEl.classList.add(prev === 'docked' ? 'docked-exit' : 'view-exit');
    await waitMs(prev === 'docked' ? 52 : 62);
    if (seq !== viewTransitionSeq) return;
    prevEl.classList.add('view-invisible');
    await nextFrame();
    if (seq !== viewTransitionSeq) return;
  }

  // Swap DOM invisibly BEFORE resizing HWND to eliminate stretched-DOM flash
  clearViewAnimClasses(nextEl);
  nextEl.classList.add('view-invisible');
  for (const v of ['compact', 'docked', 'expanded', 'settings']) {
    const el = viewElementFor(v);
    if (v !== view) clearViewAnimClasses(el);
    el.classList.toggle('hidden', v !== view);
  }
  if (prev === 'docked' && view !== 'docked') clearDockDrag();
  currentView = view;

  const res = await api.setView(view);
  if (seq !== viewTransitionSeq) return;
  const resolvedEdge = res?.edge || lastDockEdge;
  if (res?.edge === 'left' || res?.edge === 'right') lastDockEdge = res.edge;

  // Pre-scroll target provider while invisible so scroll never fights scale-in
  let targetSection = null;
  if (targetProvider) {
    const sec = $(PROVIDER_SECTION_IDS[targetProvider]);
    if (sec && !sec.classList.contains('hidden')) {
      targetSection = sec;
      sec.scrollIntoView({ behavior: 'instant', block: 'nearest' });
    }
  }

  await nextFrame();
  if (seq !== viewTransitionSeq) return;

  nextEl.classList.remove('view-invisible');
  const enterClass = (view === 'compact' && prev === 'docked')
    ? (resolvedEdge === 'right' ? 'view-enter-from-right' : 'view-enter-from-left')
    : 'view-enter';
  triggerViewEnter(view, enterClass);

  if (targetSection) {
    setTimeout(() => {
      if (currentView !== 'expanded') return;
      targetSection.classList.remove('section-highlight');
      void targetSection.offsetWidth;
      targetSection.classList.add('section-highlight');
      clearTimeout(targetSection._highlightTimer);
      targetSection._highlightTimer = setTimeout(() => targetSection.classList.remove('section-highlight'), 980);
    }, 150);
  }
  if (view === 'settings') {
    setTimeout(() => { if (currentView === 'settings') void refreshAgyCliStatus(); }, 220);
  }
}

async function dockFromUser(isTrusted) {
  viewTouched = true;
  const seq = ++viewTransitionSeq;
  const wantAnim = Boolean(isTrusted) && currentView === 'compact' && !document.hidden && !reducedMotionQuery.matches;
  if (!wantAnim) {
    await api.dock();
    return;
  }

  isDockTransitioning = true;
  try {
    const predictedEdge = lastDockEdge || estimateDockEdge();
    clearViewAnimClasses(compactView);
    compactView.classList.add(predictedEdge === 'right' ? 'view-exit-to-dock-right' : 'view-exit-to-dock-left');
    await waitMs(65);
    if (seq !== viewTransitionSeq) return;
    compactView.classList.add('view-invisible');
    await nextFrame();
    if (seq !== viewTransitionSeq) return;

    clearViewAnimClasses(dockedView);
    dockedView.classList.add('view-invisible');
    compactView.classList.add('hidden');
    clearViewAnimClasses(compactView);
    dockedView.classList.remove('hidden');
    currentView = 'docked';

    const res = await api.dock();
    if (seq !== viewTransitionSeq) return;
    if (res?.edge === 'left' || res?.edge === 'right') lastDockEdge = res.edge;

    await nextFrame();
    if (seq !== viewTransitionSeq) return;
    dockedView.classList.remove('view-invisible');
    triggerViewEnter('docked', 'docked-enter');
  } finally {
    isDockTransitioning = false;
  }
}

async function openExpandedToProvider(providerKey, animate = false) {
  await showView('expanded', { animate, targetProvider: providerKey });
}

function percent(win) { return win?.remainingPercent == null ? '--' : `${win.remainingPercent}%`; }

function resetText(win) {
  if (!win?.resetsAt) {
    return win?.remainingPercent === 100 ? '满额 · 使用后开始计时' : '重置时间未知';
  }
  const seconds = Math.max(0, Math.floor(win.resetsAt - Date.now() / 1000));
  if (!seconds) return '等待额度更新';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}天${hours}小时后重置`;
  return hours ? `${hours}小时${minutes}分后重置` : `${Math.max(1, minutes)}分后重置`;
}

function setProgress(id, value) {
  const node = $(id);
  const pct = value == null ? null : Math.max(0, Math.min(100, Math.round(value)));
  node.style.width = `${pct ?? 0}%`;
  node.dataset.level = ringLevel(pct);
}

function ringLevel(value) {
  if (value == null) return 'empty';
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  if (pct === 0) return 'empty';
  if (pct >= 51) return 'green';
  if (pct >= 11) return 'yellow';
  return 'red';
}

function pickPreferredCompactWindow(primary, secondary) {
  const windows = [primary, secondary].filter(Boolean);
  if (windows.length === 0) return null;
  const fiveHour = windows.find((w) => w.windowDurationMins === 300 || w.label === '5小时');
  return fiveHour ?? windows[0];
}

function formatCompactResetText(win, narrow = false) {
  if (!win || (win.remainingPercent == null && !win.resetsAt)) {
    return { text: '', title: '', depleted: false };
  }
  const depleted = win.remainingPercent === 0;
  if (!win.resetsAt) {
    if (win.remainingPercent === 100) {
      return { text: '满额', title: '满额 · 使用后开始计时', depleted: false };
    }
    return { text: '', title: '重置时间未知', depleted: false };
  }
  const seconds = Math.max(0, Math.floor(win.resetsAt - Date.now() / 1000));
  const title = resetText(win);
  if (seconds <= 0) {
    return { text: narrow ? '<1m' : '即将重置', title: '即将重置', depleted };
  }
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  let duration;
  if (days > 0) duration = hours > 0 ? `${days}d${hours}h` : `${days}d`;
  else if (hours > 0) duration = minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`;
  else if (minutes > 0) duration = `${minutes}m`;
  else duration = '<1m';
  return { text: narrow ? duration : `${duration}重置`, title, depleted };
}

function renderRing(ringId, valueId, labelId, win, fallbackLabel = '5小时', resetId = null) {
  const ring = $(ringId);
  const valueNode = $(valueId);
  const pct = win?.remainingPercent == null ? null : Math.max(0, Math.min(100, Math.round(win.remainingPercent)));
  valueNode.textContent = pct == null ? '--' : `${pct}%`;
  ring.dataset.level = ringLevel(pct);
  ring.style.strokeDasharray = `${RING_CIRCUMFERENCE}`;
  ring.style.strokeDashoffset = `${pct == null || pct === 0 ? RING_CIRCUMFERENCE : RING_CIRCUMFERENCE * (1 - pct / 100)}`;
  const label = win?.label ?? fallbackLabel;
  $(labelId).textContent = label;
  if (labelId.startsWith('compact-')) valueNode.parentElement.setAttribute('aria-label', `${label}额度`);
  if (resetId) {
    const resetEl = $(resetId);
    if (resetEl) {
      const info = formatCompactResetText(win, compactView.dataset.narrow === 'true');
      resetEl.textContent = info.text;
      resetEl.title = info.title;
      resetEl.dataset.depleted = String(Boolean(info.depleted));
      resetEl.classList.toggle('hidden', !info.text);
    }
  }
}

function codexStateText(state) {
  if (state === 'connected') return snapshot?.updatedAt ? `${Math.max(0, Math.floor((Date.now() - snapshot.updatedAt) / 60000))} 分钟前更新` : '刚刚更新';
  if (state === 'refreshing') return '正在刷新';
  if (state === 'unauthenticated') return snapshot?.error ?? '请先登录 Codex';
  if (state === 'cli_missing') return '未找到 Codex CLI，请确认已安装并登录';
  return snapshot?.error || (snapshot?.updatedAt ? `连接异常 · ${new Date(snapshot.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '等待连接');
}

function agyStateText(agy) {
  if (!agy) return '等待检测 Antigravity CLI';
  if (agy.state === 'connected') return agy.updatedAt ? `${Math.max(0, Math.floor((Date.now() - agy.updatedAt) / 60000))} 分钟前更新` : '刚刚更新';
  if (agy.state === 'refreshing') return '正在刷新';
  if (agy.state === 'cli_missing') return agy.error || '未检测到 agy CLI，请在偏好设置复制安装命令或指定路径';
  if (agy.state === 'unauthenticated') return agy.error || '请在终端运行 agy 登录 Google 账号';
  if (agy.state === 'unavailable') return agy.error || '当前账号未返回分段额度池';
  return agy.error || '读取异常，保留最近数据';
}

function deepSeekText(balance) {
  if (!balance) return '未配置 DeepSeek API Key';
  if (balance.state === 'missing_key') return '请在偏好设置中填写 API Key';
  if (balance.state === 'unavailable') return balance.error || '余额不可用';
  if (balance.state === 'error') return balance.error || '连接异常，保留最近数据';
  return balance.updatedAt ? `${Math.max(0, Math.floor((Date.now() - balance.updatedAt) / 60000))} 分钟前更新` : '刚刚更新';
}

function deepSeekAmount(balance) {
  if (!balance || balance.totalBalance == null) return '¥ --';
  return `¥ ${balance.totalBalance.toFixed(2)}`;
}

function computeAggregateStatus(next, enabled) {
  if (isRefreshing) {
    return { dotState: 'refreshing', text: '正在刷新额度…' };
  }
  const problems = [];
  const timestamps = [];
  let anyRefreshing = false;
  let anyConnected = false;

  if (enabled.codex) {
    if (next?.updatedAt) timestamps.push(next.updatedAt);
    if (next?.state === 'refreshing') anyRefreshing = true;
    else if (next?.state === 'connected') anyConnected = true;
    else problems.push({ state: next?.state || 'error', text: codexStateText(next?.state) });
  }
  if (enabled.gemini || enabled.geminiThirdParty) {
    const agy = next?.agy;
    if (agy?.updatedAt) timestamps.push(agy.updatedAt);
    if (agy?.state === 'refreshing') anyRefreshing = true;
    else if (agy?.state === 'connected') anyConnected = true;
    else problems.push({ state: agy?.state || 'cli_missing', text: agyStateText(agy) });
  }
  if (enabled.deepseek) {
    const ds = next?.deepseek;
    if (ds?.updatedAt) timestamps.push(ds.updatedAt);
    if (ds?.state === 'connected') anyConnected = true;
    else problems.push({ state: ds?.state || 'missing_key', text: deepSeekText(ds) });
  }

  if (problems.length > 0) {
    return { dotState: problems[0].state, text: problems[0].text };
  }
  if (anyRefreshing) {
    return { dotState: 'refreshing', text: '正在刷新' };
  }
  if (anyConnected) {
    const newest = timestamps.length > 0 ? Math.max(...timestamps) : null;
    const text = newest ? `${Math.max(0, Math.floor((Date.now() - newest) / 60000))} 分钟前更新` : '刚刚更新';
    return { dotState: 'connected', text };
  }
  return { dotState: 'error', text: '等待连接' };
}

function shortWindowTag(win) {
  const label = win?.label ?? '5小时';
  if (label === '5小时') return '5h';
  if (label === '1周') return '1周';
  return label;
}

function hasUsableDeepSeekBalance(balance) {
  return Boolean(
    balance
    && balance.totalBalance != null
    && Number.isFinite(balance.totalBalance)
    && balance.totalBalance > 0
    && balance.state !== 'unavailable'
    && balance.state !== 'missing_key',
  );
}

function renderDocked(next) {
  const enabled = getEnabledSources();
  const candidates = [];
  const codexCached = Boolean(next && (next.source === 'cache' || !['connected', 'refreshing'].includes(next.state)));
  const agy = next?.agy;
  const agyCached = Boolean(agy && (agy.source === 'cache' || !['connected', 'refreshing'].includes(agy.state)));

  if (enabled.codex) {
    const win = pickPreferredCompactWindow(next?.primary, next?.secondary);
    candidates.push({
      key: 'codex',
      shortName: 'Codex',
      fullName: 'Codex',
      win,
      cached: Boolean(win?.remainingPercent != null && codexCached),
      statusText: codexStateText(next?.state),
    });
  }
  if (enabled.gemini) {
    const win = pickPreferredCompactWindow(agy?.gemini?.primary, agy?.gemini?.secondary);
    candidates.push({
      key: 'gemini',
      shortName: 'Gemini',
      fullName: 'Gemini 模型',
      win,
      cached: Boolean(win?.remainingPercent != null && agyCached),
      statusText: agyStateText(agy),
    });
  }
  if (enabled.geminiThirdParty) {
    const win = pickPreferredCompactWindow(agy?.thirdParty?.primary, agy?.thirdParty?.secondary);
    candidates.push({
      key: 'geminiThirdParty',
      shortName: 'Gemini\n的第三方',
      fullName: 'Gemini的第三方',
      win,
      cached: Boolean(win?.remainingPercent != null && agyCached),
      statusText: agyStateText(agy),
    });
  }

  // Tier 1: lowest remainingPercent strictly greater than 0%
  let bestPositive = null;
  let lowestPositive = null;
  for (const item of candidates) {
    const pct = item.win?.remainingPercent ?? null;
    if (pct == null || pct <= 0) continue;
    if (lowestPositive === null || pct < lowestPositive) {
      lowestPositive = pct;
      bestPositive = item;
    }
  }

  // Tier 2: fall back to DeepSeek only when no enabled ring provider has > 0% quota
  const showDeepSeek = candidates.length === 0
    || (!bestPositive && Boolean(enabled.deepseek) && hasUsableDeepSeekBalance(next?.deepseek));

  $('docked-codex').classList.toggle('hidden', showDeepSeek);
  $('docked-deepseek').classList.toggle('hidden', !showDeepSeek);

  let details;
  let cached = false;
  if (showDeepSeek) {
    const balance = next?.deepseek;
    const fullAmount = deepSeekAmount(balance);
    cached = balance?.totalBalance != null && (balance.state === 'error' || balance.state === 'missing_key');
    $('docked-amount').textContent = Math.abs(balance?.totalBalance ?? 0) >= 1000
      ? `¥ ${compactAmount.format(balance.totalBalance)}`
      : fullAmount;
    details = `DeepSeek 余额 ${fullAmount} · ${deepSeekText(balance)}`;
  } else {
    let chosen = bestPositive;
    if (!chosen) {
      // Tier 3: among depleted (0%) models, pick the one resetting soonest
      let bestDepleted = null;
      let earliestReset = Infinity;
      for (const item of candidates) {
        if (item.win?.remainingPercent !== 0) continue;
        const resetsAt = item.win.resetsAt && item.win.resetsAt > 0 ? item.win.resetsAt : Infinity;
        if (!bestDepleted || resetsAt < earliestReset) {
          bestDepleted = item;
          earliestReset = resetsAt;
        }
      }
      chosen = bestDepleted ?? candidates[0];
    }
    cached = chosen.cached;
    const multi = candidates.length > 1;
    const isStandard5h = !chosen.win || chosen.win.windowDurationMins === 300 || chosen.win.label === '5小时';
    const displayLabel = multi
      ? (isStandard5h || cached ? chosen.shortName : `${chosen.shortName}·${shortWindowTag(chosen.win)}`)
      : (chosen.win?.label ?? '5小时');
    renderRing('docked-ring', 'docked-percent', 'docked-label', chosen.win ? { ...chosen.win, label: displayLabel } : null, displayLabel);
    $('docked-label').dataset.multiline = String(displayLabel.includes('\n'));
    const periodLabel = chosen.win?.label ?? '5小时';
    const resetInfo = chosen.win?.resetsAt ? ` · ${resetText(chosen.win)}` : '';
    details = `${chosen.fullName} ${periodLabel}额度 ${$('docked-percent').textContent}${resetInfo} · ${chosen.statusText}`;
  }

  dockedView.toggleAttribute('data-cached', Boolean(cached));
  dockedView.setAttribute('aria-label', `${details}${cached ? ' · 上次已知用量' : ''} · 展开迷你块`);
}

function resolveEffectiveDark(theme) {
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return darkQuery.matches;
}

function syncThemeSegmented(theme) {
  if (!themeSegmented) return;
  const value = theme === 'light' || theme === 'dark' ? theme : 'system';
  themeSegmented.dataset.value = value;
  for (const btn of themeSegmented.querySelectorAll('.segment-option')) {
    btn.setAttribute('aria-checked', String(btn.dataset.themeValue === value));
  }
}

function applyThemeImmediate(theme) {
  activeAppliedTheme = theme;
  document.body.classList.toggle('theme-light', theme === 'light');
  document.body.classList.toggle('theme-dark', theme === 'dark');
  syncThemeSegmented(theme);
}

function applyTheme(theme, animated = false) {
  const prevDark = activeAppliedTheme === null ? null : resolveEffectiveDark(activeAppliedTheme);
  const nextDark = resolveEffectiveDark(theme);
  const visualChanged = prevDark !== null && prevDark !== nextDark;
  const canSweep = animated && visualChanged && !document.hidden && !reducedMotionQuery.matches
    && typeof document.startViewTransition === 'function';

  if (!canSweep) {
    if (activeThemeTransition) {
      try { activeThemeTransition.skipTransition?.(); } catch { /* ignore */ }
      activeThemeTransition = null;
      document.documentElement.classList.remove('theme-sweeping');
    }
    applyThemeImmediate(theme);
    return;
  }

  if (activeThemeTransition) {
    try { activeThemeTransition.skipTransition?.(); } catch { /* ignore */ }
    activeThemeTransition = null;
  }

  const radius = currentView === 'docked'
    ? '50%'
    : currentView === 'compact'
      ? `${(16 * Math.max(0.75, Math.min(1.75, settings?.compactScale ?? 1))).toFixed(1)}px`
      : '15px';
  document.documentElement.style.setProperty('--vt-radius', radius);
  document.documentElement.classList.add('theme-sweeping');

  const transition = document.startViewTransition(() => {
    applyThemeImmediate(theme);
  });
  activeThemeTransition = transition;
  transition.finished.finally(() => {
    if (activeThemeTransition === transition) {
      activeThemeTransition = null;
      document.documentElement.classList.remove('theme-sweeping');
    }
  });
}

function renderCompactPool(prefix, primary, secondary, singleRingMode, titleId, singleTitle, multiTitle) {
  if (titleId) $(titleId).textContent = singleRingMode ? multiTitle : singleTitle;
  const primaryItemId = prefix ? `compact-${prefix}-primary-window` : 'compact-primary-window';
  const secondaryItemId = prefix ? `compact-${prefix}-secondary-window` : 'compact-secondary-window';
  const pRing = prefix ? `compact-${prefix}-primary-ring` : 'compact-primary-ring';
  const pVal = prefix ? `compact-${prefix}-primary-value` : 'compact-primary-value';
  const pLab = prefix ? `compact-${prefix}-primary-label` : 'compact-primary-label';
  const pReset = prefix ? `compact-${prefix}-primary-reset` : 'compact-primary-reset';
  const sRing = prefix ? `compact-${prefix}-secondary-ring` : 'compact-secondary-ring';
  const sVal = prefix ? `compact-${prefix}-secondary-value` : 'compact-secondary-value';
  const sLab = prefix ? `compact-${prefix}-secondary-label` : 'compact-secondary-label';
  const sReset = prefix ? `compact-${prefix}-secondary-reset` : 'compact-secondary-reset';

  if (singleRingMode) {
    const preferred = pickPreferredCompactWindow(primary, secondary);
    $(primaryItemId).classList.remove('hidden');
    $(secondaryItemId).classList.add('hidden');
    renderRing(pRing, pVal, pLab, preferred, '5小时', pReset);
  } else {
    const showPrimary = Boolean(primary || !secondary);
    const showSecondary = Boolean(secondary || !primary);
    $(primaryItemId).classList.toggle('hidden', !showPrimary);
    $(secondaryItemId).classList.toggle('hidden', !showSecondary);
    renderRing(pRing, pVal, pLab, primary, '5小时', pReset);
    renderRing(sRing, sVal, sLab, secondary, '1周', sReset);
  }
}

function renderExpandedPool(ids, primary, secondary) {
  const showPrimary = Boolean(primary || !secondary);
  const showSecondary = Boolean(secondary || !primary);
  $(ids.primaryCard).classList.toggle('hidden', !showPrimary);
  $(ids.secondaryCard).classList.toggle('hidden', !showSecondary);
  $(ids.divider).classList.toggle('hidden', !showPrimary || !showSecondary);
  $(ids.primaryLabel).textContent = primary?.label ?? '5小时';
  $(ids.secondaryLabel).textContent = secondary?.label ?? '1周';
  $(ids.primaryPercent).textContent = percent(primary);
  $(ids.secondaryPercent).textContent = percent(secondary);
  setProgress(ids.primaryProgress, primary?.remainingPercent);
  setProgress(ids.secondaryProgress, secondary?.remainingPercent);
  $(ids.primaryReset).textContent = resetText(primary);
  $(ids.secondaryReset).textContent = resetText(secondary);
}

function syncCompactGridCells(enabled) {
  const cells = [
    { id: 'compact-codex', visible: Boolean(enabled.codex) },
    { id: 'compact-gemini', visible: Boolean(enabled.gemini) },
    { id: 'compact-thirdparty', visible: Boolean(enabled.geminiThirdParty) },
    { id: 'compact-deepseek', visible: Boolean(enabled.deepseek) },
  ];
  const visibleEls = [];
  for (const cell of cells) {
    const el = $(cell.id);
    el.classList.toggle('hidden', !cell.visible);
    delete el.dataset.col;
    delete el.dataset.row;
    delete el.dataset.cardIndex;
    if (cell.visible) visibleEls.push(el);
  }
  const cols = visibleEls.length <= 1 ? 1 : 2;
  visibleEls.forEach((el, idx) => {
    el.dataset.col = String(cols === 1 ? 0 : idx % 2);
    el.dataset.row = String(cols === 1 ? 0 : Math.floor(idx / 2));
    el.dataset.cardIndex = String(idx);
  });
}

function syncExpandedSections(enabled) {
  const sections = [
    { id: 'expanded-codex-content', visible: enabled.codex },
    { id: 'expanded-gemini-content', visible: enabled.gemini },
    { id: 'expanded-thirdparty-content', visible: enabled.geminiThirdParty },
    { id: 'expanded-deepseek-card', visible: enabled.deepseek },
  ];
  for (const sec of sections) {
    $(sec.id).classList.toggle('hidden', !sec.visible);
  }
}

function applyQuotaSource() {
  const enabled = getEnabledSources();
  const legacySource = settings?.quotaSource ?? 'codex';
  compactView.dataset.source = legacySource;
  expandedView.dataset.source = legacySource;

  syncCompactGridCells(enabled);
  syncExpandedSections(enabled);

  $('codex-section-header').classList.toggle('hidden', !(enabled.codex && (enabled.gemini || enabled.geminiThirdParty)));
  $('expanded-title').textContent = 'AI 额度';

  updateCompactScale();
}

function render(next) {
  snapshot = next;
  updateCompactScale();
  const enabled = getEnabledSources();
  const totalCount = countTotalSources(enabled);
  const singleRingMode = totalCount >= 2;

  const primary = next?.primary;
  const secondary = next?.secondary;
  const agy = next?.agy;
  const geminiPool = agy?.gemini;
  const thirdPartyPool = agy?.thirdParty;
  const deepseek = next?.deepseek;

  renderCompactPool('', primary, secondary, singleRingMode, 'compact-codex-title', 'Codex 额度', 'Codex');
  renderCompactPool('gemini', geminiPool?.primary, geminiPool?.secondary, singleRingMode, 'compact-gemini-title', 'Gemini 模型', 'Gemini');
  renderCompactPool('thirdparty', thirdPartyPool?.primary, thirdPartyPool?.secondary, singleRingMode, 'compact-thirdparty-title', 'Gemini的第三方', 'Gemini的第三方');

  renderExpandedPool({
    primaryCard: 'primary-window',
    secondaryCard: 'secondary-window',
    divider: 'quota-divider',
    primaryLabel: 'primary-label',
    secondaryLabel: 'secondary-label',
    primaryPercent: 'primary-percent',
    secondaryPercent: 'secondary-percent',
    primaryProgress: 'primary-progress',
    secondaryProgress: 'secondary-progress',
    primaryReset: 'primary-reset',
    secondaryReset: 'secondary-reset',
  }, primary, secondary);

  const resets = next?.availableResets;
  $('reset-count').textContent = resets == null ? '暂无可用重置' : `${resets} 次可用重置`;
  $('codex-section-meta').textContent = next?.planType ? next.planType[0].toUpperCase() + next.planType.slice(1) : '';

  renderExpandedPool({
    primaryCard: 'gemini-primary-window',
    secondaryCard: 'gemini-secondary-window',
    divider: 'gemini-quota-divider',
    primaryLabel: 'gemini-primary-label',
    secondaryLabel: 'gemini-secondary-label',
    primaryPercent: 'gemini-primary-percent',
    secondaryPercent: 'gemini-secondary-percent',
    primaryProgress: 'gemini-primary-progress',
    secondaryProgress: 'gemini-secondary-progress',
    primaryReset: 'gemini-primary-reset',
    secondaryReset: 'gemini-secondary-reset',
  }, geminiPool?.primary, geminiPool?.secondary);

  const agyMeta = agy?.planSummary || (agy?.state === 'connected' ? '已连接 agy' : agy?.source === 'cache' ? '缓存旧值' : '');
  $('gemini-section-meta').textContent = agyMeta;
  const credits = agy?.credits;
  $('gemini-credits-line').textContent = credits ? `${credits.label} · ${credits.remainingText}` : '';
  $('gemini-credits-line').classList.toggle('hidden', !credits);
  const geminiNeedHint = !agy || agy.state !== 'connected' || !geminiPool?.available;
  const geminiHintText = !agy || agy.state !== 'connected'
    ? agyStateText(agy)
    : !geminiPool?.available ? '当前账号未返回 Gemini 模型分段额度' : '';
  $('gemini-hint-line').textContent = geminiHintText;
  $('gemini-hint-line').classList.toggle('hidden', !(geminiNeedHint && geminiHintText));

  renderExpandedPool({
    primaryCard: 'thirdparty-primary-window',
    secondaryCard: 'thirdparty-secondary-window',
    divider: 'thirdparty-quota-divider',
    primaryLabel: 'thirdparty-primary-label',
    secondaryLabel: 'thirdparty-secondary-label',
    primaryPercent: 'thirdparty-primary-percent',
    secondaryPercent: 'thirdparty-secondary-percent',
    primaryProgress: 'thirdparty-primary-progress',
    secondaryProgress: 'thirdparty-secondary-progress',
    primaryReset: 'thirdparty-primary-reset',
    secondaryReset: 'thirdparty-secondary-reset',
  }, thirdPartyPool?.primary, thirdPartyPool?.secondary);

  $('thirdparty-section-meta').textContent = thirdPartyPool?.available ? (agy?.source === 'cache' ? '缓存旧值' : 'Claude / GPT') : '';
  const thirdPartyHintText = !agy || agy.state !== 'connected'
    ? agyStateText(agy)
    : !thirdPartyPool?.available ? '当前账号套餐未包含或未启用第三方模型池' : '';
  $('thirdparty-hint-line').textContent = thirdPartyHintText;
  $('thirdparty-hint-line').classList.toggle('hidden', !thirdPartyHintText);

  const agg = computeAggregateStatus(next, enabled);
  $('updated-line').textContent = agg.text;
  $('compact-status').title = agg.text;
  $('compact-status').dataset.state = agg.dotState;
  $('footer-status').dataset.state = agg.dotState;

  const planParts = [];
  if (enabled.codex) {
    planParts.push(next?.planType ? next.planType[0].toUpperCase() + next.planType.slice(1) : 'Codex');
  }
  if (enabled.gemini || enabled.geminiThirdParty) {
    planParts.push(agy?.planSummary || 'Antigravity');
  }
  if (enabled.deepseek && planParts.length === 0) {
    planParts.push('DeepSeek');
  }
  const anyCached = (enabled.codex && next?.state !== 'connected' && next?.updatedAt != null)
    || ((enabled.gemini || enabled.geminiThirdParty) && agy?.state !== 'connected' && agy?.updatedAt != null);
  $('account-line').textContent = `${planParts.join(' · ')} · ${anyCached ? '上次已知用量' : '剩余用量'}`;

  const accountSummary = [
    next?.accountEmail ? `Codex: ${next.accountEmail}` : null,
    agy?.state === 'connected' ? 'Antigravity: 已连接' : null,
  ].filter(Boolean).join(' · ') || '未连接账号';
  $('settings-account').textContent = accountSummary;

  $('compact-deepseek-balance').textContent = deepSeekAmount(deepseek);
  $('compact-deepseek-balance').title = deepSeekAmount(deepseek);
  $('deepseek-balance').textContent = deepSeekAmount(deepseek);
  $('deepseek-status').textContent = deepSeekText(deepseek);

  renderDocked(next);
  applyQuotaSource();
}

function renderAgyCliStatus(info = agyCliInfo) {
  agyCliInfo = info || agyCliInfo;
  if (document.activeElement !== $('agy-path-input')) {
    $('agy-path-input').value = agyCliInfo.configuredPath || '';
  }
  if (agyCliInfo.found && agyCliInfo.resolvedPath) {
    $('agy-cli-status').textContent = `已检测到：${agyCliInfo.resolvedPath}（自动轮询 ≥120 秒节流保护）`;
  } else if (agyCliInfo.configuredPath) {
    $('agy-cli-status').textContent = '自定义路径未找到 agy，请检查路径或点右上角复制安装命令';
  } else {
    $('agy-cli-status').textContent = '未检测到本机 agy CLI · 可点「复制安装命令」在 PowerShell 安装并运行 agy 登录';
  }
}

async function refreshAgyCliStatus() {
  if (!api.getAgyCliStatus) return;
  try {
    const status = await api.getAgyCliStatus();
    renderAgyCliStatus(status);
  } catch {
    /* ignore transient IPC failures */
  }
}

function sameNonThemeSettings(a, b) {
  if (!a || !b) return false;
  const ea = getEnabledSources(a);
  const eb = getEnabledSources(b);
  return a.launchAtStartup === b.launchAtStartup
    && a.compact === b.compact
    && a.refreshIntervalSec === b.refreshIntervalSec
    && a.pinMode === b.pinMode
    && a.compactScale === b.compactScale
    && a.compactWidthFactor === b.compactWidthFactor
    && a.quotaSource === b.quotaSource
    && a.agyCliPath === b.agyCliPath
    && a.deepseekApiKeySet === b.deepseekApiKeySet
    && ea.codex === eb.codex
    && ea.gemini === eb.gemini
    && ea.geminiThirdParty === eb.geminiThirdParty
    && ea.deepseek === eb.deepseek;
}

function renderSettings(next) {
  if (pendingThemeTarget && next?.theme !== pendingThemeTarget) {
    return;
  }
  const prevSettings = settings;
  const isThemeOnlyEcho = Boolean(
    prevSettings
    && next
    && next.theme === activeAppliedTheme
    && sameNonThemeSettings(prevSettings, next),
  );
  settings = next;
  if (isThemeOnlyEcho) {
    syncThemeSegmented(next.theme);
    return;
  }

  const enabled = getEnabledSources(next);
  $('startup-toggle').checked = next.launchAtStartup;
  $('compact-toggle').checked = next.compact;
  $('interval-select').value = String(next.refreshIntervalSec);
  $('deepseek-key-status').textContent = next.deepseekApiKeySet ? '已保存到本机' : '未设置';
  $('pin-toggle').checked = next.pinMode === 'always';

  $('source-codex-toggle').checked = Boolean(enabled.codex);
  $('source-gemini-toggle').checked = Boolean(enabled.gemini);
  $('source-thirdparty-toggle').checked = Boolean(enabled.geminiThirdParty);
  $('source-deepseek-toggle').checked = Boolean(enabled.deepseek);

  const activeCount = Number(Boolean(enabled.codex)) + Number(Boolean(enabled.gemini))
    + Number(Boolean(enabled.geminiThirdParty)) + Number(Boolean(enabled.deepseek));
  for (const [id, on] of [
    ['source-codex-toggle', enabled.codex],
    ['source-gemini-toggle', enabled.gemini],
    ['source-thirdparty-toggle', enabled.geminiThirdParty],
    ['source-deepseek-toggle', enabled.deepseek],
  ]) {
    const input = $(id);
    input.disabled = activeCount <= 1 && Boolean(on);
    input.title = input.disabled ? '至少保留 1 项额度显示' : '';
  }

  applyTheme(next.theme, false);
  render(snapshot);
}

async function save(patch) {
  const next = await api.updateSettings(patch);
  renderSettings(next);
  return next;
}

async function toggleSource(key, checked) {
  const current = getEnabledSources();
  const nextEnabled = { ...current, [key]: Boolean(checked) };
  if (!nextEnabled.codex && !nextEnabled.gemini && !nextEnabled.geminiThirdParty && !nextEnabled.deepseek) {
    renderSettings(settings);
    return;
  }
  await save({ enabledSources: nextEnabled });
}

function setRefreshButtonsSpinning(spinning) {
  for (const id of ['compact-refresh-button', 'refresh-button']) {
    const btn = $(id);
    if (!btn) continue;
    btn.classList.toggle('is-refreshing', spinning);
    btn.disabled = spinning;
  }
}

async function triggerRefresh() {
  if (isRefreshing) return;
  isRefreshing = true;
  setRefreshButtonsSpinning(true);
  if (snapshot) render(snapshot);
  const startedAt = Date.now();
  try {
    const next = await api.refresh();
    const elapsed = Date.now() - startedAt;
    if (elapsed < 420 && !document.hidden) {
      await new Promise((resolve) => setTimeout(resolve, 420 - elapsed));
    }
    if (next) {
      snapshot = {
        ...next,
        agy: next.agy ?? snapshot?.agy ?? null,
        deepseek: next.deepseek ?? snapshot?.deepseek ?? null,
      };
    }
  } finally {
    isRefreshing = false;
    setRefreshButtonsSpinning(false);
    if (snapshot) render(snapshot);
  }
}

function selectThemeFromUser(theme, isTrusted) {
  if (!theme || theme === settings?.theme) return;
  const reqSeq = ++themeRequestSeq;
  pendingThemeTarget = theme;
  if (settings) settings = { ...settings, theme };
  applyTheme(theme, Boolean(isTrusted));
  void api.updateSettings({ theme }).then((next) => {
    if (reqSeq !== themeRequestSeq) return;
    pendingThemeTarget = null;
    settings = next;
    syncThemeSegmented(next.theme);
  });
}

function beginResize(event, mode = 'scale') {
  if (currentView !== 'compact' || event.button !== 0 || !event.isPrimary || resizeState) return;
  event.preventDefault();
  const startWidth = document.documentElement.clientWidth || window.innerWidth || window.outerWidth || 336;
  const startHeight = document.documentElement.clientHeight || window.innerHeight || window.outerHeight || 224;
  resizeState = {
    mode,
    pointerId: event.pointerId,
    target: event.currentTarget,
    startX: event.screenX,
    startY: event.screenY,
    startWidth,
    startHeight,
    lastWidth: startWidth,
    frame: 0,
    inFlight: false,
    ending: false,
  };
  if (event.isTrusted) event.currentTarget.setPointerCapture(event.pointerId);
  window.addEventListener('pointermove', resizeMove);
  window.addEventListener('pointerup', endResize);
  window.addEventListener('pointercancel', endResize);
  event.currentTarget.addEventListener('lostpointercapture', endResize);
}

function resizeMove(event) {
  if (!resizeState || event.pointerId !== resizeState.pointerId || resizeState.ending) return;
  const dx = event.screenX - resizeState.startX;
  let delta = dx;
  if (resizeState.mode === 'scale') {
    const aspect = resizeState.startWidth / Math.max(1, resizeState.startHeight);
    const dyScaled = (event.screenY - resizeState.startY) * aspect;
    delta = Math.abs(dx) >= Math.abs(dyScaled) ? dx : dyScaled;
  }
  resizeState.lastWidth = resizeState.startWidth + delta;
  scheduleResize();
}

function scheduleResize() {
  if (!resizeState || resizeState.frame || resizeState.inFlight) return;
  resizeState.frame = requestAnimationFrame(flushResize);
}

async function flushResize() {
  const active = resizeState;
  if (!active) return;
  active.frame = 0;
  active.inFlight = true;
  const width = active.lastWidth;
  const persist = active.ending;
  try {
    const size = await api.resizeCompact(width, persist, active.mode);
    if (currentView === 'compact') {
      const prevNarrow = compactView.dataset.narrow;
      settings.compactScale = size.scale;
      settings.compactWidthFactor = size.widthFactor;
      updateCompactScale();
      if (snapshot && compactView.dataset.narrow !== prevNarrow) render(snapshot);
    }
  } finally {
    active.inFlight = false;
    if (resizeState === active) {
      if (persist) resizeState = null;
      else if (active.ending || active.lastWidth !== width) scheduleResize();
    }
  }
}

function endResize(event) {
  if (!resizeState || event.pointerId !== resizeState.pointerId || resizeState.ending) return;
  window.removeEventListener('pointermove', resizeMove);
  window.removeEventListener('pointerup', endResize);
  window.removeEventListener('pointercancel', endResize);
  resizeState.target.removeEventListener('lostpointercapture', endResize);
  resizeState.ending = true;
  if (resizeState.target.hasPointerCapture(resizeState.pointerId)) resizeState.target.releasePointerCapture(resizeState.pointerId);
  if (!resizeState.inFlight) {
    if (resizeState.frame) {
      cancelAnimationFrame(resizeState.frame);
      resizeState.frame = 0;
    }
    void flushResize();
  } else {
    scheduleResize();
  }
}

function scheduleSuppressDockClickReset() {
  if (suppressDockClickTimer) clearTimeout(suppressDockClickTimer);
  suppressDockClickTimer = setTimeout(() => {
    suppressDockClick = false;
    suppressDockClickTimer = null;
  }, 150);
}

function beginDockDrag(event) {
  if (currentView !== 'docked' || event.button !== 0 || !event.isPrimary || dockDrag) return;
  event.preventDefault();
  api.moveDocked({ phase: 'start' });
  suppressDockClick = false;
  if (suppressDockClickTimer) {
    clearTimeout(suppressDockClickTimer);
    suppressDockClickTimer = null;
  }
  const threshold = event.pointerType === 'touch' ? 11 : 5;
  const drag = {
    id: event.pointerId,
    startX: event.screenX,
    startY: event.screenY,
    windowX: window.screenX,
    windowY: window.screenY,
    targetX: window.screenX,
    targetY: window.screenY,
    sentX: window.screenX,
    sentY: window.screenY,
    threshold,
    moved: false,
    crossEdge: false,
    frame: 0,
    longPressTimer: null,
  };
  if (event.pointerType === 'touch') {
    drag.longPressTimer = setTimeout(() => {
      if (dockDrag !== drag || drag.moved) return;
      suppressDockClick = true;
      clearDockDrag();
      scheduleSuppressDockClickReset();
      if (api.showContextMenu) void api.showContextMenu('docked');
    }, 550);
  }
  dockDrag = drag;
  if (event.isTrusted) dockedView.setPointerCapture(event.pointerId);
}

function trackDockDrag(event) {
  const drag = dockDrag;
  if (!drag || event.pointerId !== drag.id) return;
  const dx = event.screenX - drag.startX;
  const dy = event.screenY - drag.startY;
  if (!drag.moved && Math.hypot(dx, dy) < drag.threshold) return;

  if (drag.longPressTimer) {
    clearTimeout(drag.longPressTimer);
    drag.longPressTimer = null;
  }
  drag.moved = true;
  suppressDockClick = true;
  dockedView.setAttribute('data-dragging', '');
  if (Math.abs(dx) > 20) drag.crossEdge = true;
  drag.targetY = drag.windowY + dy;
  if (drag.crossEdge) drag.targetX = drag.windowX + dx;
  if (!drag.frame) {
    drag.frame = requestAnimationFrame(() => {
      drag.frame = 0;
      sendDockPosition(drag, 'move');
    });
  }
}

function sendDockPosition(drag, phase = 'move', animate = false) {
  if (!drag.moved) return;
  if (phase === 'move' && drag.targetY === drag.sentY && (!drag.crossEdge || drag.targetX === drag.sentX)) return;
  drag.sentY = drag.targetY;
  if (drag.crossEdge) drag.sentX = drag.targetX;
  const payload = drag.crossEdge
    ? { x: drag.targetX, y: drag.targetY, phase, ...(phase === 'end' ? { animate } : {}) }
    : { y: drag.targetY, phase };
  api.moveDocked(payload);
}

function clearDockDrag() {
  if (!dockDrag) return;
  const { id, frame, longPressTimer } = dockDrag;
  dockDrag = null;
  if (longPressTimer) clearTimeout(longPressTimer);
  cancelAnimationFrame(frame);
  dockedView.removeAttribute('data-dragging');
  if (dockedView.hasPointerCapture(id)) dockedView.releasePointerCapture(id);
}

function endDockDrag(event) {
  if (event.pointerId !== dockDrag?.id) return;
  const drag = dockDrag;
  if (event.type === 'pointerup' && drag.moved) {
    trackDockDrag(event);
    const shouldAnimate = Boolean(event.isTrusted) && !reducedMotionQuery.matches;
    sendDockPosition(drag, 'end', shouldAnimate);
  }
  const wasMoved = drag.moved;
  clearDockDrag();
  if (wasMoved) scheduleSuppressDockClickReset();
}

$('compact-refresh-button').onclick = () => { void triggerRefresh(); };
$('refresh-button').onclick = () => { void triggerRefresh(); };
$('expand-button').onclick = (event) => { void showView('expanded', Boolean(event?.isTrusted)); };
$('dock-button').onclick = (event) => { void dockFromUser(Boolean(event?.isTrusted)); };
dockedView.onclick = (event) => {
  if (event.detail === 0 || !suppressDockClick) {
    void showView('compact', {
      animate: Boolean(event?.isTrusted),
      skipExit: event.detail === 0,
    });
  }
};
dockedView.addEventListener('pointerdown', beginDockDrag);
dockedView.addEventListener('pointermove', trackDockDrag);
dockedView.addEventListener('pointerup', endDockDrag);
dockedView.addEventListener('pointercancel', endDockDrag);
dockedView.addEventListener('lostpointercapture', endDockDrag);
$('compact-settings-button').onclick = (event) => { void showView('settings', Boolean(event?.isTrusted)); };
$('expanded-compact-button').onclick = (event) => { void showView('compact', Boolean(event?.isTrusted)); };
$('minimize-button').onclick = () => api.minimize();
$('close-button').onclick = () => api.hide();
$('settings-close-button').onclick = () => api.hide();
$('settings-minimize-button').onclick = () => api.minimize();
$('settings-compact-button').onclick = (event) => { void showView('compact', Boolean(event?.isTrusted)); };
$('expanded-settings-button').onclick = (event) => { void showView('settings', Boolean(event?.isTrusted)); };
$('back-button').onclick = (event) => { void showView(returnView === 'expanded' ? 'expanded' : 'compact', Boolean(event?.isTrusted)); };
$('quit-button').onclick = () => api.quit();
$('startup-toggle').onchange = (event) => { void save({ launchAtStartup: event.target.checked }); };
$('compact-toggle').onchange = (event) => { void save({ compact: event.target.checked }); };
$('pin-toggle').onchange = (event) => { void save({ pinMode: event.target.checked ? 'always' : 'off' }); };
$('interval-select').onchange = (event) => { void save({ refreshIntervalSec: Number(event.target.value) }); };

for (const btn of themeSegmented.querySelectorAll('.segment-option')) {
  btn.addEventListener('click', (event) => {
    selectThemeFromUser(btn.dataset.themeValue, event.isTrusted);
  });
}

themeSegmented.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const options = [...themeSegmented.querySelectorAll('.segment-option')];
  const currentIdx = Math.max(0, options.findIndex((o) => o.dataset.themeValue === themeSegmented.dataset.value));
  const nextIdx = (currentIdx + (event.key === 'ArrowRight' ? 1 : -1) + options.length) % options.length;
  const nextBtn = options[nextIdx];
  nextBtn.focus();
  selectThemeFromUser(nextBtn.dataset.themeValue, event.isTrusted);
});

for (const card of compactView.querySelectorAll('.compact-provider[data-provider]')) {
  card.addEventListener('click', (event) => {
    if (resizeState) return;
    void openExpandedToProvider(card.dataset.provider, Boolean(event?.isTrusted));
  });
  card.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    void openExpandedToProvider(card.dataset.provider, Boolean(event?.isTrusted));
  });
}

function handleWidgetContextMenu(event) {
  if (!api.showContextMenu) return;
  if (event.target?.closest?.('input, textarea, select')) return;
  event.preventDefault();
  void api.showContextMenu(currentView);
}
compactView.addEventListener('contextmenu', handleWidgetContextMenu);
dockedView.addEventListener('contextmenu', handleWidgetContextMenu);
expandedView.querySelector('.window-header')?.addEventListener('contextmenu', handleWidgetContextMenu);

const compactTopbar = compactView.querySelector('.compact-topbar');
if (compactTopbar) {
  const cancelTopbarLongPress = () => {
    if (topbarLongPressTimer) {
      clearTimeout(topbarLongPressTimer);
      topbarLongPressTimer = null;
    }
  };
  compactTopbar.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'touch' || !event.isPrimary || event.target?.closest?.('button')) return;
    cancelTopbarLongPress();
    topbarLongPressTimer = setTimeout(() => {
      topbarLongPressTimer = null;
      if (api.showContextMenu) void api.showContextMenu('compact');
    }, 550);
  });
  compactTopbar.addEventListener('pointermove', cancelTopbarLongPress);
  compactTopbar.addEventListener('pointerup', cancelTopbarLongPress);
  compactTopbar.addEventListener('pointercancel', cancelTopbarLongPress);
}

darkQuery.addEventListener('change', () => {
  if (settings?.theme === 'system') {
    applyTheme('system', true);
  }
});

$('source-codex-toggle').onchange = (event) => { void toggleSource('codex', event.target.checked); };
$('source-gemini-toggle').onchange = (event) => { void toggleSource('gemini', event.target.checked); };
$('source-thirdparty-toggle').onchange = (event) => { void toggleSource('geminiThirdParty', event.target.checked); };
$('source-deepseek-toggle').onchange = (event) => { void toggleSource('deepseek', event.target.checked); };

$('agy-path-save-button').onclick = async () => {
  if (!api.setAgyCliPath) return;
  const val = $('agy-path-input').value.trim();
  const status = await api.setAgyCliPath(val);
  renderAgyCliStatus(status);
};
$('agy-path-clear-button').onclick = async () => {
  if (!api.setAgyCliPath) return;
  $('agy-path-input').value = '';
  const status = await api.setAgyCliPath('');
  renderAgyCliStatus(status);
};
$('agy-copy-install-button').onclick = async () => {
  const cmd = agyCliInfo.installCommand || 'irm https://antigravity.google/cli/install.ps1 | iex';
  try {
    await navigator.clipboard.writeText(cmd);
    const btn = $('agy-copy-install-button');
    btn.textContent = '已复制命令 ✓';
    setTimeout(() => { btn.textContent = '复制安装命令'; }, 2200);
  } catch {
    $('agy-path-input').value = cmd;
    $('agy-path-input').select();
  }
};

$('deepseek-save-button').onclick = async () => {
  const key = $('deepseek-key-input').value.trim();
  if (!key) return;
  const saved = await api.setDeepSeekApiKey(key);
  $('deepseek-key-input').value = '';
  $('deepseek-key-status').textContent = saved ? '已保存到本机' : '未设置';
};
$('deepseek-clear-button').onclick = async () => {
  await api.clearDeepSeekApiKey();
  $('deepseek-key-input').value = '';
  $('deepseek-key-status').textContent = '未设置';
};
$('compact-resize-handle').addEventListener('pointerdown', (event) => beginResize(event));
$('compact-width-handle').addEventListener('pointerdown', (event) => beginResize(event, 'horizontal'));

api.onSnapshot(render);
api.onSettings(renderSettings);
api.onViewRequest((payload) => {
  viewTouched = true;
  const nextView = typeof payload === 'string' ? payload : payload?.view;
  const animate = typeof payload === 'object' ? Boolean(payload?.animate) : false;
  const edge = typeof payload === 'object' ? payload?.edge : undefined;
  if (edge === 'left' || edge === 'right') lastDockEdge = edge;
  if (!nextView) return;
  if (isDockTransitioning && nextView === 'docked') return;
  if (nextView === currentView && !viewElementFor(nextView).classList.contains('hidden')) return;
  renderView(nextView, animate, edge);
});
Promise.all([
  api.getSnapshot(),
  api.getSettings(),
  api.getDeepSeekKeyStatus(),
  api.getAgyCliStatus ? api.getAgyCliStatus() : Promise.resolve(agyCliInfo),
]).then(([initial, initialSettings, _keyStatus, cliInfo]) => {
  renderAgyCliStatus(cliInfo);
  render(initial);
  renderSettings(initialSettings);
  if (!viewTouched) renderView(initialSettings.compact ? 'compact' : 'expanded', false);
});
setInterval(() => { if (snapshot) render(snapshot); }, 30_000);
