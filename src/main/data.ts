import type {
  AgyConnectionState,
  AgyCreditsSummary,
  AgyPoolQuota,
  AgyQuotaSnapshot,
  DeepSeekBalance,
  EnabledSources,
  QuotaSnapshot,
  QuotaWindow,
  RingProviderKey,
} from '../shared/types';

type RawWindow = {
  usedPercent?: number;
  windowDurationMins?: number | null;
  resetsAt?: number | null;
};

type RawRateLimit = {
  primary?: RawWindow | null;
  secondary?: RawWindow | null;
  limitId?: string | null;
};

export type RateLimitResponse = {
  rateLimits?: RawRateLimit | null;
  rateLimitsByLimitId?: Record<string, RawRateLimit> | null;
  rateLimitResetCredits?: { availableCount?: number } | null;
};

export type AccountResponse = {
  account?: { type?: string; email?: string | null; planType?: string | null } | null;
  requiresOpenaiAuth?: boolean;
};

export type DeepSeekBalanceResponse = {
  is_available?: boolean;
  balance_infos?: Array<{
    currency?: string;
    total_balance?: number | string | null;
    granted_balance?: number | string | null;
    topped_up_balance?: number | string | null;
  }>;
};

export type DockedTarget =
  | { kind: 'deepseek'; balance: DeepSeekBalance | null }
  | {
      kind: 'ring';
      provider: RingProviderKey;
      providerShortLabel: string;
      window: QuotaWindow | null;
      cached: boolean;
      multiRingProviders: boolean;
    };

export function clampPercent(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(100 - value)));
}

export function clampRemainingPercent(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function quotaRingLevel(value: number | null | undefined): 'green' | 'yellow' | 'red' | 'empty' {
  if (value == null) return 'empty';
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  if (pct === 0) return 'empty';
  if (pct >= 51) return 'green';
  if (pct >= 11) return 'yellow';
  return 'red';
}

export function labelForDuration(minutes: number | null | undefined): string {
  if (!minutes || minutes <= 0) return '额度';
  if (minutes === 300) return '5小时';
  if (minutes === 10080) return '1周';
  if (minutes >= 1440 && minutes % 1440 === 0) return `${minutes / 1440}天`;
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60}小时`;
  return `${minutes}分钟`;
}

function toWindow(raw: RawWindow | null | undefined, previous?: QuotaWindow | null): QuotaWindow | null {
  if (!raw) return null;
  const duration = raw.windowDurationMins ?? previous?.windowDurationMins ?? null;
  const remaining = clampPercent(raw.usedPercent);
  const used = typeof raw.usedPercent === 'number' && Number.isFinite(raw.usedPercent) ? raw.usedPercent : null;
  return {
    label: labelForDuration(duration),
    remainingPercent: remaining ?? previous?.remainingPercent ?? null,
    usedPercent: used === null ? previous?.usedPercent ?? null : Math.max(0, Math.min(100, Math.round(used))),
    windowDurationMins: duration,
    resetsAt: raw.resetsAt ?? previous?.resetsAt ?? null,
  };
}

function codexBucket(response: RateLimitResponse): RawRateLimit | null {
  const legacy = response.rateLimits;
  return response.rateLimitsByLimitId?.codex
    ?? (legacy && (!legacy.limitId || legacy.limitId === 'codex') ? legacy : null);
}

export function orderQuotaWindows(first: QuotaWindow | null, second: QuotaWindow | null): Pick<QuotaSnapshot, 'primary' | 'secondary'> {
  if (!first) return { primary: second, secondary: null };
  if (first.windowDurationMins != null && second?.windowDurationMins != null) {
    if (first.windowDurationMins === second.windowDurationMins) return { primary: first, secondary: null };
    if (first.windowDurationMins > second.windowDurationMins) return { primary: second, secondary: first };
  }
  return { primary: first, secondary: second };
}

function orderManyWindows(windows: QuotaWindow[]): { primary: QuotaWindow | null; secondary: QuotaWindow | null } {
  if (windows.length === 0) return { primary: null, secondary: null };
  const sorted = [...windows].sort((a, b) => {
    const da = a.windowDurationMins ?? Number.MAX_SAFE_INTEGER;
    const db = b.windowDurationMins ?? Number.MAX_SAFE_INTEGER;
    return da - db;
  });
  const deduped: QuotaWindow[] = [];
  for (const win of sorted) {
    if (win.windowDurationMins != null && deduped.some((item) => item.windowDurationMins === win.windowDurationMins)) continue;
    deduped.push(win);
  }
  return orderQuotaWindows(deduped[0] ?? null, deduped[1] ?? null);
}

export function pickPreferredCompactWindow(
  primary: QuotaWindow | null | undefined,
  secondary: QuotaWindow | null | undefined,
): QuotaWindow | null {
  const windows = [primary, secondary].filter((w): w is QuotaWindow => Boolean(w));
  if (windows.length === 0) return null;
  const fiveHour = windows.find((w) => w.windowDurationMins === 300 || w.label === '5小时');
  return fiveHour ?? windows[0];
}

export function pickMostUrgentWindow(
  primary: QuotaWindow | null | undefined,
  secondary: QuotaWindow | null | undefined,
): QuotaWindow | null {
  if (!primary) return secondary ?? null;
  if (!secondary) return primary;
  const pPct = primary.remainingPercent;
  const sPct = secondary.remainingPercent;
  if (pPct != null && sPct != null) {
    return sPct < pPct ? secondary : primary;
  }
  if (pPct == null && sPct != null) return secondary;
  return primary;
}

export function hasUsableDeepSeekBalance(balance: DeepSeekBalance | null | undefined): boolean {
  return Boolean(
    balance
    && balance.totalBalance != null
    && Number.isFinite(balance.totalBalance)
    && balance.totalBalance > 0
    && balance.state !== 'unavailable'
    && balance.state !== 'missing_key',
  );
}

export function pickDockedTarget(
  snapshot: QuotaSnapshot | null | undefined,
  enabled: EnabledSources,
): DockedTarget {
  const candidates: Array<{
    provider: RingProviderKey;
    providerShortLabel: string;
    window: QuotaWindow | null;
    cached: boolean;
  }> = [];

  const codexStale = Boolean(
    snapshot && (snapshot.source === 'cache' || !['connected', 'refreshing'].includes(snapshot.state)),
  );
  const agy = snapshot?.agy ?? null;
  const agyStale = Boolean(
    agy && (agy.source === 'cache' || !['connected', 'refreshing'].includes(agy.state)),
  );

  if (enabled.codex) {
    const win = pickPreferredCompactWindow(snapshot?.primary, snapshot?.secondary);
    candidates.push({
      provider: 'codex',
      providerShortLabel: 'Codex',
      window: win,
      cached: Boolean(win?.remainingPercent != null && codexStale),
    });
  }
  if (enabled.gemini) {
    const win = pickPreferredCompactWindow(agy?.gemini?.primary, agy?.gemini?.secondary);
    candidates.push({
      provider: 'gemini',
      providerShortLabel: 'Gemini',
      window: win,
      cached: Boolean(win?.remainingPercent != null && agyStale),
    });
  }
  if (enabled.geminiThirdParty) {
    const win = pickPreferredCompactWindow(agy?.thirdParty?.primary, agy?.thirdParty?.secondary);
    candidates.push({
      provider: 'geminiThirdParty',
      providerShortLabel: 'Gemini的第三方',
      window: win,
      cached: Boolean(win?.remainingPercent != null && agyStale),
    });
  }

  if (candidates.length === 0) {
    return { kind: 'deepseek', balance: snapshot?.deepseek ?? null };
  }

  const multiRingProviders = candidates.length > 1;

  // Tier 1: lowest remainingPercent strictly greater than 0%
  let bestPositive: (typeof candidates)[number] | null = null;
  let lowestPositive: number | null = null;
  for (const item of candidates) {
    const pct = item.window?.remainingPercent ?? null;
    if (pct == null || pct <= 0) continue;
    if (lowestPositive === null || pct < lowestPositive) {
      lowestPositive = pct;
      bestPositive = item;
    }
  }
  if (bestPositive) {
    return {
      kind: 'ring',
      provider: bestPositive.provider,
      providerShortLabel: bestPositive.providerShortLabel,
      window: bestPositive.window,
      cached: bestPositive.cached,
      multiRingProviders,
    };
  }

  // Tier 2: all ring providers are 0% or unavailable -> fall back to DeepSeek if enabled with positive balance
  if (enabled.deepseek && hasUsableDeepSeekBalance(snapshot?.deepseek)) {
    return { kind: 'deepseek', balance: snapshot?.deepseek ?? null };
  }

  // Tier 3: among depleted (0%) ring providers, pick the one resetting soonest
  let bestDepleted: (typeof candidates)[number] | null = null;
  let earliestReset = Infinity;
  for (const item of candidates) {
    if (item.window?.remainingPercent !== 0) continue;
    const resetsAt = item.window.resetsAt && item.window.resetsAt > 0 ? item.window.resetsAt : Infinity;
    if (!bestDepleted || resetsAt < earliestReset) {
      bestDepleted = item;
      earliestReset = resetsAt;
    }
  }
  const chosen = bestDepleted ?? candidates[0];

  return {
    kind: 'ring',
    provider: chosen.provider,
    providerShortLabel: chosen.providerShortLabel,
    window: chosen.window,
    cached: chosen.cached,
    multiRingProviders,
  };
}

export function mapRateLimitResponse(
  account: AccountResponse,
  response: RateLimitResponse,
  previous?: QuotaSnapshot,
): QuotaSnapshot {
  const bucket = codexBucket(response);
  const available = response.rateLimitResetCredits?.availableCount;
  return {
    accountEmail: account.account?.email ?? previous?.accountEmail ?? null,
    planType: account.account?.planType ?? previous?.planType ?? null,
    ...orderQuotaWindows(toWindow(bucket?.primary), toWindow(bucket?.secondary)),
    availableResets: typeof available === 'number' ? available : previous?.availableResets ?? null,
    updatedAt: Date.now(),
    source: 'app-server',
    state: 'connected',
    agy: previous?.agy ?? null,
    deepseek: previous?.deepseek ?? null,
  };
}

export function mergeRateLimitUpdate(previous: QuotaSnapshot, update: RateLimitResponse): QuotaSnapshot {
  const bucket = codexBucket(update);
  const prior = [previous.primary, previous.secondary];
  const incoming = [bucket?.primary, bucket?.secondary].filter(
    (raw): raw is RawWindow => raw?.windowDurationMins != null,
  );
  if (incoming.length === 0) return previous;
  const windows = incoming.length === 2 ? [null, null] as (QuotaWindow | null)[] : [...prior];
  for (const [index, raw] of incoming.entries()) {
    const match = prior.findIndex((window) => window?.windowDurationMins === raw.windowDurationMins);
    const open = windows.indexOf(null);
    const target = incoming.length === 2 ? index : match >= 0 ? match : open >= 0 ? open : index;
    windows[target] = toWindow(raw, match >= 0 ? prior[match] : null);
  }
  return {
    ...previous,
    ...orderQuotaWindows(windows[0], windows[1]),
    availableResets: typeof update.rateLimitResetCredits?.availableCount === 'number'
      ? update.rateLimitResetCredits.availableCount
      : previous.availableResets,
    updatedAt: Date.now(),
    source: 'app-server',
    state: 'connected',
    agy: previous.agy ?? null,
    deepseek: previous.deepseek ?? null,
    error: undefined,
  };
}

export function formatCountdown(resetsAt: number | null, now = Date.now()): string {
  if (!resetsAt) return '重置时间未知';
  const seconds = Math.max(0, Math.floor(resetsAt - now / 1000));
  if (seconds <= 0) return '即将重置';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}天${hours}小时后重置`;
  if (hours > 0) return `${hours}小时${minutes}分后重置`;
  return `${Math.max(1, minutes)}分后重置`;
}

export function formatCompactResetText(
  win: Pick<QuotaWindow, 'remainingPercent' | 'resetsAt'> | null | undefined,
  narrow = false,
  now = Date.now(),
): { text: string; title: string; depleted: boolean } {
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
  const seconds = Math.max(0, Math.floor(win.resetsAt - now / 1000));
  const title = formatCountdown(win.resetsAt, now);
  if (seconds <= 0) {
    return { text: narrow ? '<1m' : '即将重置', title, depleted };
  }
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  let duration: string;
  if (days > 0) duration = hours > 0 ? `${days}d${hours}h` : `${days}d`;
  else if (hours > 0) duration = minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`;
  else if (minutes > 0) duration = `${minutes}m`;
  else duration = '<1m';
  return { text: narrow ? duration : `${duration}重置`, title, depleted };
}

export function staleSnapshot(previous: QuotaSnapshot | null, state: QuotaSnapshot['state'], error: string): QuotaSnapshot {
  return {
    accountEmail: previous?.accountEmail ?? null,
    planType: previous?.planType ?? null,
    primary: previous?.primary ?? null,
    secondary: previous?.secondary ?? null,
    availableResets: previous?.availableResets ?? null,
    updatedAt: previous?.updatedAt ?? null,
    source: previous ? 'cache' : 'none',
    state,
    agy: previous?.agy ?? null,
    deepseek: previous?.deepseek ?? null,
    error,
  };
}

function parseBalanceAmount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function parseDeepSeekBalance(response: DeepSeekBalanceResponse): DeepSeekBalance {
  const info = response.balance_infos?.find((item) => item.currency === 'CNY') ?? response.balance_infos?.[0];
  const isAvailable = response.is_available === true;
  if (!isAvailable) {
    return {
      isAvailable,
      currency: info?.currency ?? 'CNY',
      totalBalance: parseBalanceAmount(info?.total_balance),
      grantedBalance: parseBalanceAmount(info?.granted_balance),
      toppedUpBalance: parseBalanceAmount(info?.topped_up_balance),
      updatedAt: Date.now(),
      state: 'unavailable',
      error: 'DeepSeek 余额暂不可用',
    };
  }
  return {
    isAvailable,
    currency: info?.currency ?? 'CNY',
    totalBalance: parseBalanceAmount(info?.total_balance),
    grantedBalance: parseBalanceAmount(info?.granted_balance),
    toppedUpBalance: parseBalanceAmount(info?.topped_up_balance),
    updatedAt: Date.now(),
    state: 'connected',
  };
}

export function staleDeepSeekBalance(
  previous: DeepSeekBalance | null,
  state: DeepSeekBalance['state'],
  error: string,
): DeepSeekBalance {
  return {
    isAvailable: previous?.isAvailable ?? null,
    currency: previous?.currency ?? 'CNY',
    totalBalance: previous?.totalBalance ?? null,
    grantedBalance: previous?.grantedBalance ?? null,
    toppedUpBalance: previous?.toppedUpBalance ?? null,
    updatedAt: previous?.updatedAt ?? null,
    state,
    error,
  };
}

function extractJsonPayload(raw: unknown): Record<string, any> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, any>;
  if (typeof raw !== 'string') throw new Error('Antigravity 返回格式无效');
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Antigravity 返回为空');
  try {
    return JSON.parse(trimmed) as Record<string, any>;
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, any>;
    }
    throw new Error('无法解析 agy usage JSON 输出');
  }
}

function durationFromAgyBucket(bucket: Record<string, any>): number | null {
  if (typeof bucket.windowDurationMins === 'number' && bucket.windowDurationMins > 0) {
    return Math.round(bucket.windowDurationMins);
  }
  if (typeof bucket.window_duration_mins === 'number' && bucket.window_duration_mins > 0) {
    return Math.round(bucket.window_duration_mins);
  }
  const token = String(bucket.window ?? bucket.period ?? bucket.bucketId ?? bucket.id ?? '').toLowerCase();
  if (!token) return null;
  if (/(?:^|[-_\s])5\s*h(?:ours?)?(?:$|[-_\s])|^5h$/.test(token)) return 300;
  if (/weekly|week|(?:^|[-_\s])7\s*d(?:ays?)?(?:$|[-_\s])|^7d$/.test(token)) return 10080;
  if (/monthly|month|(?:^|[-_\s])30\s*d(?:ays?)?(?:$|[-_\s])|^30d$/.test(token)) return 43200;
  if (/daily|day|(?:^|[-_\s])24\s*h(?:ours?)?(?:$|[-_\s])|^1d$/.test(token)) return 1440;
  const hoursMatch = token.match(/(?:^|[-_\s])(\d+)\s*h(?:ours?)?(?:$|[-_\s])/);
  if (hoursMatch) return Number(hoursMatch[1]) * 60;
  const daysMatch = token.match(/(?:^|[-_\s])(\d+)\s*d(?:ays?)?(?:$|[-_\s])/);
  if (daysMatch) return Number(daysMatch[1]) * 1440;
  return null;
}

function parseResetTimestampSec(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const asNumber = Number(raw);
    if (Number.isFinite(asNumber) && asNumber > 0) {
      return asNumber > 1e12 ? Math.floor(asNumber / 1000) : Math.floor(asNumber);
    }
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && ms > 0) return Math.floor(ms / 1000);
  }
  return null;
}

function parseAgyBucket(bucket: Record<string, any>): QuotaWindow | null {
  if (!bucket || typeof bucket !== 'object') return null;
  const duration = durationFromAgyBucket(bucket);
  const rawFraction = bucket.remaining_fraction ?? bucket.remainingFraction;
  const rawRemainingPct = bucket.remaining_percent ?? bucket.remainingPercent;
  const rawUsedFraction = bucket.used_fraction ?? bucket.usedFraction;
  const rawUsedPct = bucket.used_percent ?? bucket.usedPercent;

  let remainingPercent: number | null = null;
  if (typeof rawFraction === 'number' && Number.isFinite(rawFraction)) {
    remainingPercent = clampRemainingPercent(rawFraction * 100);
  } else if (typeof rawRemainingPct === 'number' && Number.isFinite(rawRemainingPct)) {
    remainingPercent = clampRemainingPercent(rawRemainingPct);
  } else if (typeof rawUsedFraction === 'number' && Number.isFinite(rawUsedFraction)) {
    remainingPercent = clampRemainingPercent((1 - rawUsedFraction) * 100);
  } else if (typeof rawUsedPct === 'number' && Number.isFinite(rawUsedPct)) {
    remainingPercent = clampPercent(rawUsedPct);
  }

  const resetsAt = parseResetTimestampSec(
    bucket.reset_time ?? bucket.resetTime ?? bucket.resets_at ?? bucket.resetsAt,
  );
  const fallbackLabel = typeof bucket.label === 'string' && bucket.label.trim()
    ? bucket.label.trim()
    : labelForDuration(duration);

  return {
    label: duration ? labelForDuration(duration) : fallbackLabel,
    remainingPercent,
    usedPercent: remainingPercent == null ? null : Math.max(0, Math.min(100, 100 - remainingPercent)),
    windowDurationMins: duration,
    resetsAt,
  };
}

function isThirdPartyGroup(name: string, buckets: Record<string, any>[]): boolean {
  if (/claude|gpt|anthropic|third[-_\s]?party|partner|\b3p\b/i.test(name)) return true;
  return buckets.some((b) => /^(?:3p|third[-_]?party|claude|partner)[-_]/i.test(String(b?.bucketId ?? b?.id ?? '')));
}

function isGeminiGroup(name: string, buckets: Record<string, any>[]): boolean {
  if (/gemini/i.test(name)) return true;
  return buckets.some((b) => /^gemini[-_]/i.test(String(b?.bucketId ?? b?.id ?? '')));
}

function extractAgyCredits(data: Record<string, any>): AgyCreditsSummary | null {
  const raw = data.credits ?? data.ai_credits ?? data.aiCredits ?? data.overage_credits ?? data.overageCredits;
  if (raw == null) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { label: 'AI Credits', remainingText: `${raw} 点可用` };
  }
  if (typeof raw === 'string' && raw.trim()) {
    return { label: 'AI Credits', remainingText: raw.trim() };
  }
  if (typeof raw === 'object') {
    const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : 'AI Credits';
    if (typeof raw.summary === 'string' && raw.summary.trim()) {
      return { label, remainingText: raw.summary.trim() };
    }
    const remaining = parseBalanceAmount(raw.remaining ?? raw.available ?? raw.balance ?? raw.remainingCredits);
    const total = parseBalanceAmount(raw.total ?? raw.limit ?? raw.totalCredits);
    if (remaining != null && total != null) {
      return { label, remainingText: `剩余 ${remaining} / ${total} 点` };
    }
    if (remaining != null) {
      return { label, remainingText: `剩余 ${remaining} 点` };
    }
  }
  return null;
}

export function emptyAgyPool(): AgyPoolQuota {
  return { primary: null, secondary: null, available: false };
}

export function parseAgyUsageResponse(
  rawPayload: unknown,
  cliResolvedPath: string | null = null,
): AgyQuotaSnapshot {
  const payload = extractJsonPayload(rawPayload);
  const status = typeof payload.status === 'string' ? payload.status.toUpperCase() : '';
  if (status === 'ERROR' || status === 'FAILED') {
    const errMsg = payload.error?.message ?? payload.error ?? payload.message ?? 'agy usage 返回错误';
    throw new Error(String(errMsg));
  }
  if (payload.error) {
    const errMsg = typeof payload.error === 'string' ? payload.error : payload.error?.message ?? 'agy usage 请求失败';
    throw new Error(String(errMsg));
  }

  const data = (payload.command?.data ?? payload.data ?? payload) as Record<string, any>;
  const rawGroups = Array.isArray(data.groups)
    ? data.groups
    : Array.isArray(data.quota_groups)
      ? data.quota_groups
      : Array.isArray(data.quotaGroups)
        ? data.quotaGroups
        : [];

  const geminiWindows: QuotaWindow[] = [];
  const thirdPartyWindows: QuotaWindow[] = [];
  let sawGeminiGroup = false;
  let sawThirdPartyGroup = false;

  for (const group of rawGroups) {
    if (!group || typeof group !== 'object') continue;
    const name = String(group.displayName ?? group.display_name ?? group.name ?? group.id ?? '');
    const buckets: Record<string, any>[] = Array.isArray(group.buckets) ? group.buckets : [];
    const parsedWindows = buckets.map(parseAgyBucket).filter((item): item is QuotaWindow => item !== null);

    if (isThirdPartyGroup(name, buckets)) {
      sawThirdPartyGroup = true;
      thirdPartyWindows.push(...parsedWindows);
    } else if (isGeminiGroup(name, buckets) || rawGroups.length === 1) {
      sawGeminiGroup = true;
      geminiWindows.push(...parsedWindows);
    }
  }

  if (rawGroups.length === 0 && Array.isArray(data.buckets)) {
    for (const bucket of data.buckets) {
      const win = parseAgyBucket(bucket);
      if (!win) continue;
      if (/^(?:3p|third[-_]?party|claude|partner)[-_]/i.test(String(bucket?.bucketId ?? bucket?.id ?? ''))) {
        sawThirdPartyGroup = true;
        thirdPartyWindows.push(win);
      } else {
        sawGeminiGroup = true;
        geminiWindows.push(win);
      }
    }
  }

  const geminiOrdered = orderManyWindows(geminiWindows);
  const thirdPartyOrdered = orderManyWindows(thirdPartyWindows);
  const credits = extractAgyCredits(data);
  const rawPlan = data.plan_name ?? data.planName ?? data.plan ?? data.tier ?? data.plan_type ?? data.planType;
  const planSummary = typeof rawPlan === 'string' && rawPlan.trim() ? rawPlan.trim() : null;

  const hasAnyPool = sawGeminiGroup || sawThirdPartyGroup || Boolean(credits);
  return {
    gemini: {
      ...geminiOrdered,
      available: sawGeminiGroup || geminiOrdered.primary !== null,
    },
    thirdParty: {
      ...thirdPartyOrdered,
      available: sawThirdPartyGroup || thirdPartyOrdered.primary !== null,
    },
    credits,
    planSummary,
    updatedAt: Date.now(),
    source: 'agy-cli',
    state: hasAnyPool ? 'connected' : 'unavailable',
    cliResolvedPath,
    ...(hasAnyPool ? {} : { error: typeof data.summary === 'string' ? data.summary : '当前账号未返回分段额度池' }),
  };
}

export function staleAgySnapshot(
  previous: AgyQuotaSnapshot | null,
  state: AgyConnectionState,
  error: string,
  cliResolvedPath: string | null = previous?.cliResolvedPath ?? null,
): AgyQuotaSnapshot {
  return {
    gemini: previous?.gemini ?? emptyAgyPool(),
    thirdParty: previous?.thirdParty ?? emptyAgyPool(),
    credits: previous?.credits ?? null,
    planSummary: previous?.planSummary ?? null,
    updatedAt: previous?.updatedAt ?? null,
    source: previous?.updatedAt != null ? 'cache' : 'none',
    state,
    cliResolvedPath,
    error,
  };
}
