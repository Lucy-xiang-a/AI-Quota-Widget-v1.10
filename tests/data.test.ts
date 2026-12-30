import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  formatCompactResetText,
  formatCountdown,
  labelForDuration,
  mapRateLimitResponse,
  mergeRateLimitUpdate,
  parseAgyUsageResponse,
  parseDeepSeekBalance,
  pickDockedTarget,
  pickPreferredCompactWindow,
  quotaRingLevel,
} from '../src/main/data';
import { AgyClient } from '../src/main/agy-client';
import { CodexClient, commandForCliPath } from '../src/main/codex-client';
import { LocalState } from '../src/main/settings';

describe('quota mapping', () => {
  it('maps used percent to remaining percent and labels known windows', () => {
    const snapshot = mapRateLimitResponse({ account: { type: 'chatgpt', email: 'a@b.com', planType: 'plus' } }, {
      rateLimitsByLimitId: { codex: { primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 2000 }, secondary: { usedPercent: 38, windowDurationMins: 10080, resetsAt: 3000 } } },
      rateLimitResetCredits: { availableCount: 3 },
    });
    expect(snapshot.primary?.remainingPercent).toBe(99);
    expect(snapshot.primary?.label).toBe('5小时');
    expect(snapshot.secondary?.remainingPercent).toBe(62);
    expect(snapshot.secondary?.label).toBe('1周');
    expect(snapshot.availableResets).toBe(3);
  });

  it('merges sparse updates without clearing old fields', () => {
    const previous = mapRateLimitResponse({ account: { type: 'chatgpt', email: null, planType: 'plus' } }, { rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 2000 }, secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: 3000 } } });
    const next = mergeRateLimitUpdate(previous, { rateLimits: { primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: 4000 } } });
    expect(next.primary?.remainingPercent).toBe(70);
    expect(next.secondary?.remainingPercent).toBe(80);
  });

  it('orders 5 hour and weekly windows by duration, including reversed API slots', () => {
    const weekly = { usedPercent: 100, windowDurationMins: 10080, resetsAt: 8000 };
    const fiveHours = { usedPercent: 12, windowDurationMins: 300, resetsAt: 2000 };
    const snapshot = mapRateLimitResponse({}, {
      rateLimitsByLimitId: { codex: { primary: weekly, secondary: fiveHours } },
    });
    expect(snapshot.primary).toMatchObject({ label: '5小时', remainingPercent: 88, resetsAt: 2000 });
    expect(snapshot.secondary).toMatchObject({ label: '1周', remainingPercent: 0, resetsAt: 8000 });

    const next = mergeRateLimitUpdate(snapshot, {
      rateLimits: { limitId: 'codex', primary: { ...weekly, usedPercent: 90, resetsAt: null }, secondary: null },
    });
    expect(next.primary).toEqual(snapshot.primary);
    expect(next.secondary).toMatchObject({ label: '1周', remainingPercent: 10, resetsAt: 8000 });
  });

  it('ignores unrelated model buckets and retains the actual period for a monthly-only account', () => {
    const monthly = { usedPercent: 30, windowDurationMins: 43200 };
    const modelOnly = { rateLimits: { limitId: 'codex-model', primary: { usedPercent: 100, windowDurationMins: 300 } } };
    const snapshot = mapRateLimitResponse({}, {
      ...modelOnly,
      rateLimitsByLimitId: { codex: { primary: null, secondary: monthly } },
    });
    expect(snapshot.primary).toMatchObject({ label: '30天', remainingPercent: 70 });
    expect(snapshot.secondary).toBeNull();
    expect(mergeRateLimitUpdate(snapshot, modelOnly)).toBe(snapshot);
    expect(mapRateLimitResponse({}, modelOnly).primary).toBeNull();
  });

  it('refreshes a rejected Codex token once and shares the retry across concurrent reads', async () => {
    const account = { account: { type: 'chatgpt', planType: 'plus' } };
    const request = vi.fn()
      .mockResolvedValueOnce(account)
      .mockImplementationOnce(async () => { throw new Error('401 Unauthorized: token_expired'); })
      .mockResolvedValueOnce(account)
      .mockResolvedValueOnce({ rateLimits: { primary: { usedPercent: 20, windowDurationMins: 300 } } });
    const client = Object.assign(new CodexClient(null), { ensureStarted: async () => {}, request });
    const [first, second] = await Promise.all([client.refresh(), client.refresh()]);
    expect(first).toBe(second);
    expect(first.primary?.remainingPercent).toBe(80);
    expect(first.state).toBe('connected');
    expect(request.mock.calls).toEqual([
      ['account/read', { refreshToken: false }],
      ['account/rateLimits/read', { excludeResetCreditDetails: false }],
      ['account/read', { refreshToken: true }],
      ['account/rateLimits/read', { excludeResetCreditDetails: false }],
    ]);
  });

  it('marks cached quota as requiring sign-in if the refreshed Codex token is also rejected', async () => {
    const account = { account: { type: 'chatgpt' } };
    const cached = mapRateLimitResponse(account, { rateLimits: { primary: { usedPercent: 20, windowDurationMins: 300 } } });
    const request = vi.fn()
      .mockResolvedValueOnce(account)
      .mockImplementationOnce(async () => { throw new Error('401 Unauthorized'); })
      .mockResolvedValueOnce(account)
      .mockImplementationOnce(async () => { throw new Error('401 Unauthorized'); });
    const client = Object.assign(new CodexClient(cached), { ensureStarted: async () => {}, request });
    const result = await client.refresh();
    expect(result).toMatchObject({ source: 'cache', state: 'unauthenticated', error: 'Codex 登录已过期，请重新登录' });
    expect(result.primary).toEqual(cached.primary);
    expect(result.updatedAt).toBe(cached.updatedAt);
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('formats countdowns and compact mini-block reset text for normal and narrow widths', () => {
    expect(formatCountdown(1000, 0)).toBe('16分后重置');
    expect(formatCountdown(0, 0)).toBe('重置时间未知');
    expect(labelForDuration(1440)).toBe('1天');

    const nowMs = 1_700_000_000_000;
    const nowSec = nowMs / 1000;
    expect(formatCompactResetText({ remainingPercent: 75, resetsAt: nowSec + 2 * 3600 + 15 * 60 }, false, nowMs)).toEqual({
      text: '2h15m重置',
      title: '2小时15分后重置',
      depleted: false,
    });
    expect(formatCompactResetText({ remainingPercent: 75, resetsAt: nowSec + 2 * 3600 + 15 * 60 }, true, nowMs)).toEqual({
      text: '2h15m',
      title: '2小时15分后重置',
      depleted: false,
    });
    expect(formatCompactResetText({ remainingPercent: 0, resetsAt: nowSec + 45 * 60 }, false, nowMs)).toEqual({
      text: '45m重置',
      title: '45分后重置',
      depleted: true,
    });
    expect(formatCompactResetText({ remainingPercent: 100, resetsAt: null }, false, nowMs)).toEqual({
      text: '满额',
      title: '满额 · 使用后开始计时',
      depleted: false,
    });
    expect(formatCompactResetText({ remainingPercent: null, resetsAt: null }, false, nowMs)).toEqual({
      text: '',
      title: '',
      depleted: false,
    });
    expect(formatCompactResetText({ remainingPercent: 10, resetsAt: nowSec - 10 }, false, nowMs).text).toBe('即将重置');
    expect(formatCompactResetText({ remainingPercent: 10, resetsAt: nowSec - 10 }, true, nowMs).text).toBe('<1m');
  });

  it('builds Windows commands for executable and shim based CLIs', () => {
    const exists = () => true;
    expect(commandForCliPath('C:\\Tools\\codex.exe', exists)).toEqual({ command: 'C:\\Tools\\codex.exe', args: [] });
    expect(commandForCliPath('C:\\Users\\test\\AppData\\Roaming\\npm\\codex.cmd', exists)).toEqual({ command: 'C:\\Users\\test\\AppData\\Roaming\\npm\\codex.cmd', args: [], shell: true });
    expect(commandForCliPath('C:\\Tools\\codex.ps1', exists)?.command).toBe('powershell.exe');
    expect(commandForCliPath('C:\\missing\\codex.exe', () => false)).toBeNull();
  });

  it('assigns ring colors at every remaining-percent boundary', () => {
    expect(quotaRingLevel(null)).toBe('empty');
    expect(quotaRingLevel(0)).toBe('empty');
    expect(quotaRingLevel(1)).toBe('red');
    expect(quotaRingLevel(10)).toBe('red');
    expect(quotaRingLevel(11)).toBe('yellow');
    expect(quotaRingLevel(50)).toBe('yellow');
    expect(quotaRingLevel(51)).toBe('green');
    expect(quotaRingLevel(100)).toBe('green');
  });

  it('parses DeepSeek CNY balance fields', () => {
    const balance = parseDeepSeekBalance({
      is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: '12.50', granted_balance: '2', topped_up_balance: 10.5 }],
    });
    expect(balance.state).toBe('connected');
    expect(balance.currency).toBe('CNY');
    expect(balance.totalBalance).toBe(12.5);
    expect(balance.grantedBalance).toBe(2);
    expect(balance.toppedUpBalance).toBe(10.5);
  });

  it('parses Antigravity agy usage JSON for Gemini and third-party (Claude/GPT) pools plus AI credits', () => {
    const agy = parseAgyUsageResponse(JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          planName: 'Google AI Pro',
          aiCredits: { remaining: 320, total: 500 },
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.72, reset_time: '2026-12-31T00:00:00Z' },
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.43, reset_time: '2026-12-29T23:00:00Z' },
              ],
            },
            {
              displayName: 'Claude and GPT models',
              buckets: [
                { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.15, resetTime: '2026-12-31T00:00:00Z' },
                { bucketId: '3p-5h', window: '5h', remainingFraction: 0, resetTime: '2026-12-29T22:00:00Z' },
              ],
            },
          ],
        },
      },
    }), 'C:\\Users\\1\\AppData\\Local\\agy\\bin\\agy.exe');

    expect(agy.state).toBe('connected');
    expect(agy.planSummary).toBe('Google AI Pro');
    expect(agy.gemini.available).toBe(true);
    expect(agy.gemini.primary).toMatchObject({ label: '5小时', remainingPercent: 43, windowDurationMins: 300 });
    expect(agy.gemini.secondary).toMatchObject({ label: '1周', remainingPercent: 72, windowDurationMins: 10080 });
    expect(agy.thirdParty.available).toBe(true);
    expect(agy.thirdParty.primary).toMatchObject({ label: '5小时', remainingPercent: 0, windowDurationMins: 300 });
    expect(agy.thirdParty.secondary).toMatchObject({ label: '1周', remainingPercent: 15, windowDurationMins: 10080 });
    expect(agy.credits).toEqual({ label: 'AI Credits', remainingText: '剩余 320 / 500 点' });
  });

  it('handles Free-tier agy responses without third-party pools gracefully', () => {
    const agy = parseAgyUsageResponse({
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [{ bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.9 }],
        },
      ],
    });
    expect(agy.gemini.available).toBe(true);
    expect(agy.gemini.primary).toMatchObject({ label: '1周', remainingPercent: 90 });
    expect(agy.gemini.secondary).toBeNull();
    expect(agy.thirdParty.available).toBe(false);
    expect(agy.thirdParty.primary).toBeNull();
  });

  it('prioritizes 5-hour windows in floating views and picks the lowest 5-hour quota for the docked ball', () => {
    const fiveH = { label: '5小时', remainingPercent: 82, usedPercent: 18, windowDurationMins: 300, resetsAt: 2000 };
    const tightWeek = { label: '1周', remainingPercent: 14, usedPercent: 86, windowDurationMins: 10080, resetsAt: 9000 };

    // Even when weekly is lower, floating views prioritize 5-hour quota; fallback only when 5-hour is absent
    expect(pickPreferredCompactWindow(fiveH, tightWeek)).toEqual(fiveH);
    expect(pickPreferredCompactWindow(tightWeek, null)).toEqual(tightWeek);

    const base = mapRateLimitResponse({ account: { type: 'chatgpt', planType: 'plus' } }, {
      rateLimits: { primary: { usedPercent: 15, windowDurationMins: 300 }, secondary: { usedPercent: 95, windowDurationMins: 10080 } },
    });
    const agy = parseAgyUsageResponse({
      groups: [
        { name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.65 }, { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.90 }] },
        { name: 'Claude and GPT models', buckets: [{ id: '3p-5h', window: '5h', remaining_fraction: 0.42 }, { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.08 }] },
      ],
    });
    const full = { ...base, agy };
    const target = pickDockedTarget(full, { codex: true, gemini: true, geminiThirdParty: true, deepseek: true });
    expect(target).toMatchObject({
      kind: 'ring',
      provider: 'geminiThirdParty',
      providerShortLabel: 'Gemini的第三方',
      multiRingProviders: true,
      window: { label: '5小时', remainingPercent: 42 },
    });

    const dsOnly = pickDockedTarget(full, { codex: false, gemini: false, geminiThirdParty: false, deepseek: true });
    expect(dsOnly.kind).toBe('deepseek');
  });

  it('skips depleted 0% models in the docked ball, falls back to DeepSeek last, and shows soonest-resetting 0% when all are depleted', () => {
    const allEnabled = { codex: true, gemini: true, geminiThirdParty: true, deepseek: true };
    const dsPositive = parseDeepSeekBalance({
      is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: '3.85' }],
    });
    const dsZero = parseDeepSeekBalance({
      is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: '0' }],
    });

    // Case 1: Codex is 0%, Gemini is 76%, Third-Party is 45% -> skip 0% Codex, pick lowest positive (Third-Party 45%)
    const codexDepleted = {
      ...mapRateLimitResponse({}, { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 5000 } } }),
      agy: parseAgyUsageResponse({
        groups: [
          { name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.76, reset_time: 7000 }] },
          { name: 'Claude and GPT models', buckets: [{ id: '3p-5h', window: '5h', remaining_fraction: 0.45, reset_time: 6000 }] },
        ],
      }),
      deepseek: dsPositive,
    };
    expect(pickDockedTarget(codexDepleted, allEnabled)).toMatchObject({
      kind: 'ring',
      provider: 'geminiThirdParty',
      window: { remainingPercent: 45 },
    });

    // Case 2: All percentage models are 0% and DeepSeek has positive balance -> switch to DeepSeek
    const allRingsZero = {
      ...mapRateLimitResponse({}, { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 9000 } } }),
      agy: parseAgyUsageResponse({
        groups: [
          { name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0, reset_time: 4000 }] },
          { name: 'Claude and GPT models', buckets: [{ id: '3p-5h', window: '5h', remaining_fraction: 0, reset_time: 6000 }] },
        ],
      }),
      deepseek: dsPositive,
    };
    expect(pickDockedTarget(allRingsZero, allEnabled)).toMatchObject({
      kind: 'deepseek',
      balance: { totalBalance: 3.85 },
    });

    // Case 3: All percentage models are 0% and DeepSeek balance is 0 (or disabled) -> fall back to soonest-resetting 0% model (Gemini at 4000)
    expect(pickDockedTarget({ ...allRingsZero, deepseek: dsZero }, allEnabled)).toMatchObject({
      kind: 'ring',
      provider: 'gemini',
      window: { remainingPercent: 0, resetsAt: 4000 },
    });
    expect(pickDockedTarget(allRingsZero, { ...allEnabled, deepseek: false })).toMatchObject({
      kind: 'ring',
      provider: 'gemini',
      window: { remainingPercent: 0, resetsAt: 4000 },
    });
  });

  it('throttles automatic agy polling to 120s while allowing immediate forced manual refreshes', async () => {
    const runner = vi.fn().mockResolvedValue(JSON.stringify({
      groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.5 }] }],
    }));
    const cliFinder = () => ({ command: { command: 'C:\\agy\\agy.exe', args: [] }, resolvedPath: 'C:\\agy\\agy.exe' });
    const client = new AgyClient(null, { minAutoPollMs: 120_000, runner, cliFinder, enabled: true });

    const first = await client.refresh(false);
    expect(first.state).toBe('connected');
    expect(first.gemini.primary?.remainingPercent).toBe(50);
    expect(runner).toHaveBeenCalledTimes(1);

    await client.refresh(false);
    expect(runner).toHaveBeenCalledTimes(1);

    runner.mockResolvedValueOnce(JSON.stringify({
      groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.35 }] }],
    }));
    const forced = await client.refresh(true);
    expect(runner).toHaveBeenCalledTimes(2);
    expect(forced.gemini.primary?.remainingPercent).toBe(35);
    client.stop();
  });

  it('migrates legacy quotaSource, prevents disabling all 4 sources, and marks saved agy snapshots as cached', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'codex-quota-test-'));
    await writeFile(
      join(directory, 'state.json'),
      JSON.stringify({ settings: { pinMode: 'follow', compactScale: 2.5, quotaSource: 'both' } }),
      'utf8',
    );
    const state = new LocalState(directory);
    await state.load();
    expect(state.getSettings().pinMode).toBe('off');
    expect(state.getSettings().compactScale).toBe(1.75);
    expect(state.getSettings().compactWidthFactor).toBe(1);
    expect(state.getSettings().enabledSources).toEqual({
      codex: true,
      gemini: false,
      geminiThirdParty: false,
      deepseek: true,
    });

    const afterEmpty = await state.updateSettings({
      enabledSources: { codex: false, gemini: false, geminiThirdParty: false, deepseek: false },
    });
    expect(afterEmpty.enabledSources).toEqual({
      codex: true,
      gemini: false,
      geminiThirdParty: false,
      deepseek: true,
    });

    await state.updateSettings({
      compactScale: 0.8,
      compactWidthFactor: 0.78,
      enabledSources: { codex: true, gemini: true, geminiThirdParty: true, deepseek: true },
      agyCliPath: 'C:\\custom\\agy.exe',
    });
    const saved = JSON.parse(await readFile(join(directory, 'state.json'), 'utf8'));
    expect(saved.settings.compactScale).toBe(0.8);
    expect(saved.settings.agyCliPath).toBe('C:\\custom\\agy.exe');

    const restored = new LocalState(directory);
    await restored.load();
    expect(restored.getSettings().compactScale).toBe(0.8);
    expect(restored.getSettings().compactWidthFactor).toBe(0.78);
    expect(restored.getSettings().enabledSources).toEqual({
      codex: true,
      gemini: true,
      geminiThirdParty: true,
      deepseek: true,
    });
  });

  it('marks previously saved Codex, Agy, and DeepSeek readings as cached when the app starts', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'codex-quota-test-'));
    const saved = mapRateLimitResponse({}, { rateLimits: { primary: { usedPercent: 16, windowDurationMins: 300 } } });
    const agy = parseAgyUsageResponse({
      groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.64 }] }],
    });
    const deepseek = parseDeepSeekBalance({
      is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '3.85' }],
    });
    await new LocalState(directory).saveSnapshot({ ...saved, agy, deepseek });
    const restored = new LocalState(directory);
    await restored.load();
    expect(restored.getSnapshot()).toMatchObject({
      source: 'cache',
      state: 'stale',
      primary: { remainingPercent: 84 },
      agy: { source: 'cache', state: 'stale', gemini: { primary: { remainingPercent: 64 } } },
      deepseek: { state: 'error', totalBalance: 3.85 },
    });
  });
});
