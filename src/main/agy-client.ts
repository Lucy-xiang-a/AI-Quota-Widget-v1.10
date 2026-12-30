import { execFile, execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { commandForCliPath, type CodexCommand } from './codex-client';
import { parseAgyUsageResponse, staleAgySnapshot } from './data';
import type { AgyCliStatus, AgyQuotaSnapshot } from '../shared/types';

export const AGY_INSTALL_COMMAND = 'irm https://antigravity.google/cli/install.ps1 | iex';
export const AGY_MIN_AUTO_POLL_MS = 120_000;

export type ResolvedAgyCli = {
  command: CodexCommand;
  resolvedPath: string;
};

export type AgyRunner = (cli: ResolvedAgyCli) => Promise<string>;

function isAgyAuthFailure(error: unknown): 'api_key_mode' | 'unauthenticated' | null {
  const message = error instanceof Error ? error.message : String(error);
  if (/api[-_ ]?key.*(?:not available|not supported|cannot)|signed in with a gemini api key/i.test(message)) {
    return 'api_key_mode';
  }
  if (/\b401\b|not logged in|please (?:log|sign) in|unauthenticated|unauthorized|login required|authentication required|token_expired|session.*expired/i.test(message)) {
    return 'unauthenticated';
  }
  return null;
}

function resolveCandidateFile(candidate: string): ResolvedAgyCli | null {
  const trimmed = candidate.trim().replace(/^["']+|["']+$/g, '');
  if (!trimmed) return null;
  if (existsSync(trimmed)) {
    try {
      if (statSync(trimmed).isDirectory()) {
        for (const name of ['agy.exe', 'agy.cmd', 'agy.ps1']) {
          const full = join(trimmed, name);
          const cmd = commandForCliPath(full);
          if (cmd) return { command: cmd, resolvedPath: full };
        }
        return null;
      }
    } catch {
      return null;
    }
    const cmd = commandForCliPath(trimmed);
    return cmd ? { command: cmd, resolvedPath: trimmed } : null;
  }
  return null;
}

export function findAgyCli(customPath = '', allowWhereLookup = true): ResolvedAgyCli | null {
  if (customPath.trim()) {
    const customResolved = resolveCandidateFile(customPath);
    if (customResolved) return customResolved;
  }

  if (process.env.AGY_CLI_PATH) {
    const envResolved = resolveCandidateFile(process.env.AGY_CLI_PATH);
    if (envResolved) return envResolved;
  }

  const home = homedir();
  const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const shimNames = ['agy.exe', 'agy.cmd', 'agy.ps1'];
  const staticRoots = [
    join(localAppData, 'agy', 'bin'),
    join(localAppData, 'Programs', 'agy', 'bin'),
    join(localAppData, 'Programs', 'antigravity', 'bin'),
    join(localAppData, 'Programs', 'Antigravity', 'bin'),
    join(localAppData, 'Programs', 'Google', 'Antigravity', 'bin'),
    join(appData, 'npm'),
    join(localAppData, 'npm'),
    join(home, '.npm-global', 'bin'),
    join(home, '.local', 'bin'),
    join(home, 'scoop', 'shims'),
    join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Google', 'Antigravity', 'bin'),
    join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Antigravity', 'bin'),
  ];

  for (const root of staticRoots) {
    for (const name of shimNames) {
      const candidate = join(root, name);
      const command = commandForCliPath(candidate);
      if (command) return { command, resolvedPath: candidate };
    }
  }

  if (allowWhereLookup) {
    for (const name of ['agy.exe', 'agy.cmd', 'agy.ps1', 'agy']) {
      try {
        const output = execFileSync('where.exe', [name], { encoding: 'utf8', windowsHide: true, timeout: 3_000 });
        for (const line of output.split(/\r?\n/)) {
          const item = line.trim();
          if (!item) continue;
          const command = commandForCliPath(item);
          if (command) return { command, resolvedPath: item };
        }
      } catch {
        /* where.exe exits non-zero when binary is absent */
      }
    }
  }

  return null;
}

function runCliOnce(cli: ResolvedAgyCli, subArgs: string[], timeoutMs = 45_000): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      cli.command.command,
      [...cli.command.args, ...subArgs],
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        shell: Boolean(cli.command.shell),
      },
      (error, stdout, stderr) => {
        const out = String(stdout ?? '').trim();
        const err = String(stderr ?? '').trim();
        if (error) {
          if (out.startsWith('{') && out.endsWith('}')) {
            resolve(out);
            return;
          }
          const combined = [err, out, error.message].filter(Boolean).join(' · ');
          reject(new Error(combined || 'agy usage 执行失败'));
          return;
        }
        resolve(out || err);
      },
    );
    child.stdin?.end();
  });
}

export async function defaultAgyRunner(cli: ResolvedAgyCli): Promise<string> {
  try {
    return await runCliOnce(cli, ['usage', '--json']);
  } catch (firstError) {
    const msg = firstError instanceof Error ? firstError.message : String(firstError);
    if (/unknown option|unexpected argument|invalid option|unrecognized|--json/i.test(msg)) {
      return runCliOnce(cli, ['usage', '--output-format', 'json']);
    }
    throw firstError;
  }
}

export interface AgyClientOptions {
  intervalMs?: number;
  customCliPath?: string;
  enabled?: boolean;
  minAutoPollMs?: number;
  runner?: AgyRunner;
  cliFinder?: (customPath: string, allowWhereLookup: boolean) => ResolvedAgyCli | null;
}

export class AgyClient extends EventEmitter {
  private snapshot: AgyQuotaSnapshot;
  private intervalMs: number;
  private readonly minAutoPollMs: number;
  private customCliPath: string;
  private enabled: boolean;
  private pollTimer: NodeJS.Timeout | null = null;
  private refreshing: Promise<AgyQuotaSnapshot> | null = null;
  private stopped = false;
  private lastAutoAttemptAt = 0;
  private lastWhereLookupAt = 0;
  private cachedCli: ResolvedAgyCli | null = null;
  private readonly runner: AgyRunner;
  private readonly cliFinder: (customPath: string, allowWhereLookup: boolean) => ResolvedAgyCli | null;

  constructor(initialSnapshot: AgyQuotaSnapshot | null, options: AgyClientOptions = {}) {
    super();
    this.minAutoPollMs = options.minAutoPollMs ?? AGY_MIN_AUTO_POLL_MS;
    this.intervalMs = Math.max(this.minAutoPollMs, options.intervalMs ?? 60_000);
    this.customCliPath = options.customCliPath?.trim() ?? '';
    this.enabled = options.enabled ?? true;
    this.runner = options.runner ?? defaultAgyRunner;
    this.cliFinder = options.cliFinder ?? findAgyCli;
    this.snapshot = initialSnapshot ?? staleAgySnapshot(null, 'cli_missing', '等待检测 Antigravity CLI (agy)');
  }

  getSnapshot(): AgyQuotaSnapshot {
    return structuredClone(this.snapshot);
  }

  getCliStatus(forceWhereLookup = true): AgyCliStatus {
    const resolved = this.resolveCli(forceWhereLookup);
    return {
      found: Boolean(resolved),
      resolvedPath: resolved?.resolvedPath ?? null,
      configuredPath: this.customCliPath,
      installCommand: AGY_INSTALL_COMMAND,
    };
  }

  setCustomCliPath(cliPath: string): void {
    const next = cliPath.trim();
    if (next === this.customCliPath) return;
    this.customCliPath = next;
    this.cachedCli = null;
    this.lastWhereLookupAt = 0;
  }

  setIntervalMs(intervalMs: number): void {
    this.intervalMs = Math.max(this.minAutoPollMs, intervalMs);
    this.restartTimer();
  }

  setEnabled(enabled: boolean): void {
    const wasEnabled = this.enabled;
    this.enabled = enabled;
    this.restartTimer();
    if (!wasEnabled && enabled && !this.stopped) {
      const staleEnough = !this.snapshot.updatedAt || Date.now() - this.lastAutoAttemptAt >= this.minAutoPollMs;
      if (staleEnough) void this.refresh(false);
    }
  }

  async start(): Promise<AgyQuotaSnapshot> {
    this.stopped = false;
    this.restartTimer();
    if (!this.enabled) return this.getSnapshot();
    return this.refresh(false);
  }

  stop(): void {
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  refresh(force = false): Promise<AgyQuotaSnapshot> {
    if (this.stopped) return Promise.resolve(this.getSnapshot());
    if (!this.enabled && !force) return Promise.resolve(this.getSnapshot());
    if (!force && this.lastAutoAttemptAt > 0 && Date.now() - this.lastAutoAttemptAt < this.minAutoPollMs) {
      return Promise.resolve(this.getSnapshot());
    }
    if (!force) this.lastAutoAttemptAt = Date.now();
    else this.lastAutoAttemptAt = Date.now();
    return this.refreshing ??= this.readSnapshot(force).finally(() => {
      this.refreshing = null;
    });
  }

  private restartTimer(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (!this.stopped && this.enabled) {
      this.pollTimer = setInterval(() => void this.refresh(false), this.intervalMs);
    }
  }

  private resolveCli(forceWhereLookup: boolean): ResolvedAgyCli | null {
    if (this.cachedCli && existsSync(this.cachedCli.resolvedPath) && !this.customCliPath) {
      return this.cachedCli;
    }
    const now = Date.now();
    const allowWhere = forceWhereLookup || now - this.lastWhereLookupAt >= 60_000;
    if (allowWhere) this.lastWhereLookupAt = now;
    const found = this.cliFinder(this.customCliPath, allowWhere);
    this.cachedCli = found;
    return found;
  }

  private async readSnapshot(forceWhereLookup: boolean): Promise<AgyQuotaSnapshot> {
    const cli = this.resolveCli(forceWhereLookup);
    if (!cli) {
      const hint = this.customCliPath
        ? '自定义路径未找到 agy CLI，请在偏好设置检查路径或安装 CLI'
        : '未检测到 agy CLI，可在偏好设置复制官方安装命令或指定路径';
      const next = staleAgySnapshot(this.snapshot, 'cli_missing', hint, null);
      this.setSnapshot(next);
      return next;
    }

    this.setSnapshot({ ...this.snapshot, state: 'refreshing', cliResolvedPath: cli.resolvedPath, error: undefined });
    try {
      const rawOutput = await this.runner(cli);
      const next = parseAgyUsageResponse(rawOutput, cli.resolvedPath);
      this.setSnapshot(next);
      return next;
    } catch (error) {
      const authKind = isAgyAuthFailure(error);
      if (authKind === 'api_key_mode') {
        const next = staleAgySnapshot(
          this.snapshot,
          'unauthenticated',
          'agy 当前处于 API Key 模式，请改用 Google 账号登录以读取额度',
          cli.resolvedPath,
        );
        this.setSnapshot(next);
        return next;
      }
      if (authKind === 'unauthenticated') {
        const next = staleAgySnapshot(
          this.snapshot,
          'unauthenticated',
          'Antigravity 未登录或已过期，请在终端运行 agy 完成登录',
          cli.resolvedPath,
        );
        this.setSnapshot(next);
        return next;
      }
      const message = error instanceof Error ? error.message : '读取 Antigravity 额度失败';
      const next = staleAgySnapshot(
        this.snapshot,
        this.snapshot.updatedAt ? 'stale' : 'error',
        message,
        cli.resolvedPath,
      );
      this.setSnapshot(next);
      return next;
    }
  }

  private setSnapshot(snapshot: AgyQuotaSnapshot): void {
    this.snapshot = snapshot;
    this.emit('snapshot', this.getSnapshot());
  }
}
