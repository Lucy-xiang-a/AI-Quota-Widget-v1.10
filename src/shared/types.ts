export type ConnectionState = 'connected' | 'refreshing' | 'stale' | 'unauthenticated' | 'cli_missing' | 'error';
export type AgyConnectionState = 'connected' | 'refreshing' | 'stale' | 'unauthenticated' | 'cli_missing' | 'unavailable' | 'error';
export type ViewMode = 'compact' | 'expanded' | 'settings' | 'docked';
export type ThemeMode = 'light' | 'dark' | 'system';
export type PinMode = 'off' | 'always';
export type QuotaSource = 'codex' | 'deepseek' | 'both';
export type DeepSeekState = 'connected' | 'missing_key' | 'unavailable' | 'error';
export type RingProviderKey = 'codex' | 'gemini' | 'geminiThirdParty';

export interface EnabledSources {
  codex: boolean;
  gemini: boolean;
  geminiThirdParty: boolean;
  deepseek: boolean;
}

export interface QuotaWindow {
  label: string;
  remainingPercent: number | null;
  usedPercent: number | null;
  windowDurationMins: number | null;
  resetsAt: number | null;
}

export interface AgyPoolQuota {
  primary: QuotaWindow | null;
  secondary: QuotaWindow | null;
  available: boolean;
}

export interface AgyCreditsSummary {
  label: string;
  remainingText: string;
}

export interface AgyQuotaSnapshot {
  gemini: AgyPoolQuota;
  thirdParty: AgyPoolQuota;
  credits: AgyCreditsSummary | null;
  planSummary: string | null;
  updatedAt: number | null;
  source: 'agy-cli' | 'cache' | 'none';
  state: AgyConnectionState;
  cliResolvedPath: string | null;
  error?: string;
}

export interface DeepSeekBalance {
  isAvailable: boolean | null;
  currency: string;
  totalBalance: number | null;
  grantedBalance: number | null;
  toppedUpBalance: number | null;
  updatedAt: number | null;
  state: DeepSeekState;
  error?: string;
}

export interface QuotaSnapshot {
  accountEmail: string | null;
  planType: string | null;
  primary: QuotaWindow | null;
  secondary: QuotaWindow | null;
  availableResets: number | null;
  updatedAt: number | null;
  source: 'app-server' | 'cache' | 'none';
  state: ConnectionState;
  agy: AgyQuotaSnapshot | null;
  deepseek: DeepSeekBalance | null;
  error?: string;
}

export interface WidgetSettings {
  launchAtStartup: boolean;
  compact: boolean;
  refreshIntervalSec: number;
  theme: ThemeMode;
  pinMode: PinMode;
  compactScale: number;
  compactWidthFactor: number;
  quotaSource: QuotaSource;
  enabledSources: EnabledSources;
  agyCliPath: string;
  deepseekApiKeySet: boolean;
}

export interface AgyCliStatus {
  found: boolean;
  resolvedPath: string | null;
  configuredPath: string;
  installCommand: string;
}

export type DockEdgeSide = 'left' | 'right';
export type DockedMovePayload = number | { x?: number; y?: number; phase?: 'start' | 'move' | 'end'; animate?: boolean };
export type ViewRequestPayload = ViewMode | { view: ViewMode; animate?: boolean; edge?: DockEdgeSide };

export interface WidgetApi {
  getSnapshot(): Promise<QuotaSnapshot>;
  refresh(): Promise<QuotaSnapshot>;
  getSettings(): Promise<WidgetSettings>;
  updateSettings(patch: Partial<WidgetSettings>): Promise<WidgetSettings>;
  setView(mode: Exclude<ViewMode, 'docked'>): Promise<{ edge?: DockEdgeSide } | void>;
  minimize(): Promise<void>;
  hide(): Promise<void>;
  quit(): Promise<void>;
  dock(): Promise<{ edge?: DockEdgeSide } | void>;
  moveDocked(payload: DockedMovePayload): void;
  showContextMenu(view?: ViewMode): Promise<void>;
  resizeCompact(width: number, persist?: boolean, mode?: 'scale' | 'horizontal'): Promise<{ width: number; height: number; scale: number; widthFactor: number }>;
  getDeepSeekKeyStatus(): Promise<boolean>;
  setDeepSeekApiKey(key: string): Promise<boolean>;
  clearDeepSeekApiKey(): Promise<void>;
  getAgyCliStatus(): Promise<AgyCliStatus>;
  setAgyCliPath(cliPath: string): Promise<AgyCliStatus>;
  onSnapshot(callback: (snapshot: QuotaSnapshot) => void): () => void;
  onSettings(callback: (settings: WidgetSettings) => void): () => void;
  onViewRequest(callback: (payload: ViewRequestPayload) => void): () => void;
}
