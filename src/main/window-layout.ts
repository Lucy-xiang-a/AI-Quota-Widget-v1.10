import { clampScale, clampWidthFactor, toEnabledSources } from './settings';
import type { EnabledSources, QuotaSource, ViewMode } from '../shared/types';

type WindowSize = { width: number; height: number };
type Bounds = WindowSize & { x: number; y: number };
export type DockEdge = 'left' | 'right';
type DockDisplay = { id: number; workArea: Bounds };
export type DockPosition = { displayId: number; edge: DockEdge; offsetY: number };
export type SourceConfig = QuotaSource | EnabledSources;

const edgeThreshold = 16;
const compactInset = 24;
const dockedInset = 8;
const dockedSize = 76;

export function countRingProviders(enabled: EnabledSources): number {
  return Number(Boolean(enabled.codex)) + Number(Boolean(enabled.gemini)) + Number(Boolean(enabled.geminiThirdParty));
}

export function countTotalSources(enabled: EnabledSources): number {
  return countRingProviders(enabled) + Number(Boolean(enabled.deepseek));
}

export function compactBaseLayout(sourceInput: SourceConfig): WindowSize {
  const enabled = toEnabledSources(sourceInput);
  const ringCount = countRingProviders(enabled);
  const totalCount = countTotalSources(enabled);

  if (ringCount === 0) {
    return { width: 232, height: 114 };
  }
  if (totalCount <= 2) {
    return { width: 336, height: 136 };
  }
  return { width: 336, height: 224 };
}

export function compactSize(source: SourceConfig, scale = 1, widthFactor = 1) {
  const layout = compactBaseLayout(source);
  const nextScale = clampScale(scale);
  const nextWidthFactor = clampWidthFactor(widthFactor, source);
  return {
    width: Math.round(layout.width * nextScale * nextWidthFactor),
    height: Math.round(layout.height * nextScale),
    scale: nextScale,
    widthFactor: nextWidthFactor,
  };
}

export function compactSizeForWidth(source: SourceConfig, width: number, widthFactor = 1) {
  const baseWidth = compactBaseLayout(source).width * clampWidthFactor(widthFactor, source);
  return compactSize(source, Number.isFinite(width) && width > 0 ? Math.round(width) / baseWidth : 1, widthFactor);
}

export function compactSizeForHorizontalWidth(source: SourceConfig, width: number, scale = 1) {
  const baseWidth = compactBaseLayout(source).width * clampScale(scale);
  const widthFactor = Number.isFinite(width) ? width / baseWidth : 1;
  return compactSize(source, scale, widthFactor);
}

export function viewSize(view: ViewMode, source: SourceConfig, scale = 1, widthFactor = 1) {
  if (view === 'compact') return compactSize(source, scale, widthFactor);
  if (view === 'docked') return { width: dockedSize, height: dockedSize };
  if (view === 'settings') return { width: 360, height: 468 };

  const enabled = toEnabledSources(source);
  const ringCount = countRingProviders(enabled);
  if (ringCount === 0 && enabled.deepseek) {
    return { width: 360, height: 240 };
  }
  const hasAgy = Boolean(enabled.gemini || enabled.geminiThirdParty);
  const totalSections = ringCount + Number(Boolean(enabled.deepseek));
  const height = hasAgy && totalSections >= 2 ? 476 : 404;
  return { width: 360, height };
}

export function fitWindowBounds(bounds: Bounds, area: Bounds): Bounds {
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    width,
    height,
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
  };
}

export function anchoredWindowBounds(current: Bounds, size: WindowSize, area: Bounds): Bounds {
  const nearRight = current.x + current.width / 2 >= area.x + area.width / 2;
  const nearBottom = current.y + current.height / 2 >= area.y + area.height / 2;
  return fitWindowBounds({
    width: size.width,
    height: size.height,
    x: nearRight ? current.x + current.width - size.width : current.x,
    y: nearBottom ? current.y + current.height - size.height : current.y,
  }, area);
}

export function nearestDockEdge(bounds: Bounds, area: Bounds): DockEdge {
  const centerX = bounds.x + bounds.width / 2;
  const areaMidX = area.x + area.width / 2;
  return centerX <= areaMidX ? 'left' : 'right';
}

export function startupBounds(size: WindowSize, area: Bounds): Bounds {
  return fitWindowBounds({
    width: size.width,
    height: size.height,
    x: area.x + compactInset,
    y: area.y + area.height - size.height - compactInset,
  }, area);
}

export function compactDockEdge(bounds: Bounds, area: Bounds): DockEdge | null {
  const left = bounds.x - area.x;
  const right = area.x + area.width - bounds.x - bounds.width;
  if (Math.min(left, right) > edgeThreshold) return null;
  return left <= right ? 'left' : 'right';
}

export function edgeWindowBounds(current: Bounds, size: WindowSize, area: Bounds, edge: DockEdge, docked: boolean): Bounds {
  const inset = docked ? dockedInset : compactInset;
  return fitWindowBounds({
    width: size.width,
    height: size.height,
    x: edge === 'left' ? area.x + inset : area.x + area.width - size.width - inset,
    y: current.y + current.height - size.height,
  }, area);
}

export function dockPositionFromBounds(current: Bounds, size: WindowSize, display: DockDisplay, edge: DockEdge): DockPosition {
  return { displayId: display.id, edge, offsetY: current.y + current.height - size.height - display.workArea.y };
}

export function restoreDockPosition(position: DockPosition, size: WindowSize, displays: DockDisplay[], fallback: DockDisplay) {
  const display = displays.find(({ id }) => id === position.displayId) ?? fallback;
  const area = display.workArea;
  const bounds = edgeWindowBounds({ ...size, x: area.x, y: area.y + position.offsetY }, size, area, position.edge, true);
  return { bounds, position: { ...position, displayId: display.id, offsetY: bounds.y - area.y } };
}

function findDisplayForPoint(point: { x: number; y: number }, displays: DockDisplay[], fallback: DockDisplay): DockDisplay {
  if (displays.length === 0) return fallback;
  const containing = displays.find(({ workArea }) => (
    point.x >= workArea.x && point.x < workArea.x + workArea.width
    && point.y >= workArea.y && point.y < workArea.y + workArea.height
  ));
  if (containing) return containing;
  let best = fallback;
  let bestDist = Infinity;
  for (const display of displays) {
    const a = display.workArea;
    const cx = Math.max(a.x, Math.min(point.x, a.x + a.width));
    const cy = Math.max(a.y, Math.min(point.y, a.y + a.height));
    const dist = Math.hypot(point.x - cx, point.y - cy);
    if (dist < bestDist) {
      bestDist = dist;
      best = display;
    }
  }
  return best;
}

export function dragDockedBounds(
  point: { x?: number; y: number },
  current: Bounds,
  size: WindowSize,
  displays: DockDisplay[],
  fallback: DockDisplay,
): Bounds {
  const rawX = typeof point.x === 'number' && Number.isFinite(point.x) ? Math.round(point.x) : current.x;
  const rawY = Number.isFinite(point.y) ? Math.round(point.y) : current.y;
  const target = findDisplayForPoint({ x: rawX + size.width / 2, y: rawY + size.height / 2 }, displays, fallback);
  const area = target.workArea;
  const all = displays.length > 0 ? displays : [target];
  const minX = Math.min(...all.map((d) => d.workArea.x));
  const maxRight = Math.max(...all.map((d) => d.workArea.x + d.workArea.width));
  return {
    width: size.width,
    height: size.height,
    x: Math.max(minX, Math.min(rawX, maxRight - size.width)),
    y: Math.max(area.y, Math.min(rawY, area.y + area.height - size.height)),
  };
}

export function snapDockedPosition(
  point: { x: number; y: number },
  size: WindowSize,
  displays: DockDisplay[],
  fallback: DockDisplay,
): { bounds: Bounds; position: DockPosition } {
  const target = findDisplayForPoint({ x: point.x + size.width / 2, y: point.y + size.height / 2 }, displays, fallback);
  const area = target.workArea;
  const edge = nearestDockEdge({ x: point.x, y: point.y, width: size.width, height: size.height }, area);
  const bounds = edgeWindowBounds({ x: point.x, y: point.y, width: size.width, height: size.height }, size, area, edge, true);
  return {
    bounds,
    position: { displayId: target.id, edge, offsetY: bounds.y - area.y },
  };
}
