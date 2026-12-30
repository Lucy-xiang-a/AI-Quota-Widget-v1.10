import { describe, expect, it } from 'vitest';
import {
  anchoredWindowBounds, compactDockEdge, compactSize, compactSizeForWidth, compactSizeForHorizontalWidth,
  dockPositionFromBounds, dragDockedBounds, edgeWindowBounds, nearestDockEdge, restoreDockPosition,
  snapDockedPosition, startupBounds, viewSize,
} from '../src/main/window-layout';
import type { EnabledSources, QuotaSource } from '../src/shared/types';

describe('provider-specific window sizes', () => {
  it('gives the 2x2 mini block breathing room and expands into 2 rows for 3 to 4 providers', () => {
    const dsOnly: EnabledSources = { codex: false, gemini: false, geminiThirdParty: false, deepseek: true };
    const oneRing: EnabledSources = { codex: true, gemini: false, geminiThirdParty: false, deepseek: false };
    const twoRings: EnabledSources = { codex: true, gemini: true, geminiThirdParty: false, deepseek: false };
    const threeRings: EnabledSources = { codex: true, gemini: true, geminiThirdParty: true, deepseek: false };
    const allFour: EnabledSources = { codex: true, gemini: true, geminiThirdParty: true, deepseek: true };

    expect(compactSize(dsOnly).width).toBeLessThan(compactSize(oneRing).width);
    expect(compactSize(twoRings).width).toBe(compactSize(oneRing).width);
    expect(compactSize(allFour).width).toBe(compactSize(twoRings).width);
    expect(compactSize(allFour)).toMatchObject({ width: 336, height: 224 });
    expect(compactSize(threeRings).height).toBeGreaterThan(compactSize(twoRings).height);
    expect(compactSize(allFour).height).toBe(compactSize(threeRings).height);

    expect(viewSize('expanded', dsOnly).height).toBe(240);
    expect(viewSize('expanded', oneRing).height).toBe(404);
    expect(viewSize('expanded', allFour).height).toBe(476);
  });

  it.each<QuotaSource>(['codex', 'deepseek', 'both'])('keeps %s proportions and scale limits when dragged', (source) => {
    const base = compactSize(source);
    for (const width of [1, base.width * 0.9, base.width, base.width * 1.5, 10_000]) {
      const size = compactSizeForWidth(source, width);
      expect(size.scale).toBeGreaterThanOrEqual(0.75);
      expect(size.scale).toBeLessThanOrEqual(1.75);
      expect(Math.abs(size.width / base.width - size.height / base.height)).toBeLessThan(0.01);
      expect(compactSizeForWidth(source, size.width)).toEqual(size);
    }
    expect(compactSizeForWidth(source, NaN)).toEqual(base);
  });

  it('keeps the saved scale when switching providers and fixes panel sizes independently', () => {
    for (const source of ['codex', 'deepseek', 'both'] as const) {
      expect(compactSize(source, 0.85).scale).toBe(0.85);
      expect(viewSize('expanded', source, 0.75)).toEqual(viewSize('expanded', source, 1.75));
      expect(viewSize('settings', source, 0.75)).toEqual({ width: 360, height: 468 });
    }
  });

  it.each<QuotaSource>(['codex', 'deepseek', 'both'])('resizes %s horizontally without changing height or overall scale', (source) => {
    for (const scale of [0.75, 1, 1.75]) {
      const base = compactSize(source, scale);
      const narrow = compactSizeForHorizontalWidth(source, base.width * 0.85, scale);
      expect(narrow.width).toBeLessThan(base.width);
      expect(narrow.height).toBe(base.height);
      expect(narrow.scale).toBe(scale);
      expect(compactSize(source, scale, narrow.widthFactor)).toEqual(narrow);
      expect(compactSizeForHorizontalWidth(source, -100, scale).widthFactor).toBe(source === 'deepseek' ? 0.85 : 0.72);
      expect(compactSizeForHorizontalWidth(source, 10_000, scale).widthFactor).toBe(1.5);
      const enlarged = compactSizeForWidth(source, narrow.width * 1.2, narrow.widthFactor);
      expect(enlarged.widthFactor).toBe(narrow.widthFactor);
      if (scale < 1.75) expect(enlarged.height).toBeGreaterThan(narrow.height);
      else expect(enlarged.height).toBe(narrow.height);
      expect(viewSize('settings', source, scale, narrow.widthFactor)).toEqual({ width: 360, height: 468 });
      expect(viewSize('expanded', source, scale, narrow.widthFactor)).toEqual(viewSize('expanded', source));
    }
  });
});

describe('anchored view resizing and nearest-edge docking', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 };

  it('keeps the bottom edge anchored when expanding and collapsing in the lower half of the screen', () => {
    const compactAtBottomRight = { x: 1560, y: 792, width: 336, height: 224 };
    const expanded = anchoredWindowBounds(compactAtBottomRight, { width: 360, height: 476 }, area);
    expect(expanded.y + expanded.height).toBe(compactAtBottomRight.y + compactAtBottomRight.height);
    expect(expanded.x + expanded.width).toBe(compactAtBottomRight.x + compactAtBottomRight.width);

    const collapsed = anchoredWindowBounds(expanded, { width: 336, height: 224 }, area);
    expect(collapsed).toEqual(compactAtBottomRight);
  });

  it('picks the nearest horizontal screen edge for first-time docking', () => {
    expect(nearestDockEdge({ x: 120, y: 400, width: 336, height: 224 }, area)).toBe('left');
    expect(nearestDockEdge({ x: 1400, y: 400, width: 336, height: 224 }, area)).toBe('right');
  });
});

describe('screen edge docking', () => {
  const area = { x: -1280, y: 40, width: 1280, height: 940 };
  const compact = viewSize('compact', 'both', 1.25, 0.8);
  const docked = viewSize('docked', 'both');

  it('opens at the lower left of the work area with the saved size', () => {
    expect(startupBounds(compact, area)).toEqual({ x: -1256, y: 786, width: 336, height: 170 });
    expect(compactDockEdge(startupBounds(compact, area), area)).toBeNull();
  });

  it('detects either side at 16 DIP and ignores the top and bottom', () => {
    const bounds = { x: -1000, y: area.y, width: compact.width, height: compact.height };
    expect(compactDockEdge(bounds, area)).toBeNull();
    expect(compactDockEdge({ ...bounds, y: area.y + area.height - bounds.height }, area)).toBeNull();
    expect(compactDockEdge({ ...bounds, x: -1264 }, area)).toBe('left');
    expect(compactDockEdge({ ...bounds, x: -1263 }, area)).toBeNull();
    expect(compactDockEdge({ ...bounds, x: -352 }, area)).toBe('right');
    expect(compactDockEdge({ ...bounds, x: -353 }, area)).toBeNull();
  });

  it('keeps the bottom anchor and restores the saved dimensions toward the screen interior', () => {
    const dropped = { x: -345, y: 780, width: compact.width, height: compact.height };
    const ball = edgeWindowBounds(dropped, docked, area, 'right', true);
    expect(ball).toEqual({ x: -84, y: 874, width: 76, height: 76 });

    const restored = edgeWindowBounds(ball, compact, area, 'right', false);
    expect(restored).toEqual({ ...dropped, x: -360 });
    expect(compactDockEdge(restored, area)).toBeNull();

    const nearTop = { ...ball, x: area.x + 8, y: area.y };
    expect(edgeWindowBounds(nearTop, compact, area, 'left', false)).toEqual({
      x: -1256, y: area.y, width: 336, height: 170,
    });
  });

  it('uses the current display and compact bottom edge when docking for the first time', () => {
    const display = { id: 2, workArea: area };
    const dock = dockPositionFromBounds(startupBounds(compact, area), docked, display, 'left');
    const restored = restoreDockPosition(dock, docked, [display], display);
    expect(restored.bounds).toEqual({ x: -1272, y: 880, width: 76, height: 76 });
  });

  it('returns to the remembered display and height, and clamps on the same side if it is removed', () => {
    const secondary = { id: 2, workArea: area };
    const primary = { id: 1, workArea: { x: 0, y: 0, width: 1000, height: 720 } };
    const dock = { displayId: 2, edge: 'right' as const, offsetY: 820 };
    const recalled = restoreDockPosition(dock, docked, [primary, secondary], primary);
    expect(recalled.bounds).toEqual({ x: -84, y: 860, width: 76, height: 76 });
    const unplugged = restoreDockPosition(dock, docked, [primary], primary);
    expect(unplugged.bounds).toEqual({ x: 916, y: 644, width: 76, height: 76 });
    expect(unplugged.position).toEqual({ displayId: 1, edge: 'right', offsetY: 644 });
  });

  it('allows dragging the docked ball across screen midline and snapping to the opposite edge or secondary display', () => {
    const primary = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
    const rightDisplay = { id: 2, workArea: { x: 1920, y: 0, width: 1440, height: 900 } };
    const current = { x: 8, y: 400, width: 76, height: 76 };

    const midDrag = dragDockedBounds({ x: 1200, y: 360 }, current, docked, [primary, rightDisplay], primary);
    expect(midDrag).toEqual({ x: 1200, y: 360, width: 76, height: 76 });

    const snappedRight = snapDockedPosition({ x: 1200, y: 360 }, docked, [primary, rightDisplay], primary);
    expect(snappedRight.position).toEqual({ displayId: 1, edge: 'right', offsetY: 360 });
    expect(snappedRight.bounds).toEqual({ x: 1836, y: 360, width: 76, height: 76 });

    const snappedSecondLeft = snapDockedPosition({ x: 2100, y: 200 }, docked, [primary, rightDisplay], primary);
    expect(snappedSecondLeft.position).toEqual({ displayId: 2, edge: 'left', offsetY: 200 });
    expect(snappedSecondLeft.bounds).toEqual({ x: 1928, y: 200, width: 76, height: 76 });

    const snappedSecondRight = snapDockedPosition({ x: 3100, y: 980 }, docked, [primary, rightDisplay], primary);
    expect(snappedSecondRight.position).toEqual({ displayId: 2, edge: 'right', offsetY: 824 });
    expect(snappedSecondRight.bounds).toEqual({ x: 3276, y: 824, width: 76, height: 76 });
  });
});
