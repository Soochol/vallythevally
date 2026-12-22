import { arrange, tileWeights, type Arrangement, type SnapshotRow } from "./arrange";
import type { SizeMode, SortMode } from "./settings";
import type { TileRect } from "./treemap";
import { layoutWaterline, type RateBand, type ZeroLine } from "./waterline";

export const ATLAS_TILE_CAP = 600;
export const ATLAS_HEAD_HEIGHT = 20;

const ATLAS_HEAD_MIN_W = 90;
const ATLAS_HEAD_MIN_H = 56;
const ATLAS_COLLAPSE_MIN_W = 56;
const ATLAS_COLLAPSE_MIN_H = 40;

export interface AtlasThemeInput {
  id: string;
  rate: number | null;
  rows: readonly SnapshotRow[];
}

export interface ExpandedAtlasCell {
  kind: "expanded";
  themeId: string;
  rect: TileRect;
  hasHead: boolean;
  headHeight: number;
  bodyWidth: number;
  bodyHeight: number;
  arrangement: Arrangement;
}

export interface CollapsedAtlasCell {
  kind: "collapsed";
  themeId: string;
  rect: TileRect;
}

export type AtlasCell = ExpandedAtlasCell | CollapsedAtlasCell;

export interface AtlasLayout {
  cells: AtlasCell[];
  bands: RateBand[];
  zeroLine: ZeroLine | null;
  emptyThemeIds: string[];
  tileCount: number;
}

function themeWeight(rows: readonly SnapshotRow[], size: SizeMode): number {
  if (size === "equal") return rows.length;
  return tileWeights(rows, size).reduce((sum, weight) => sum + weight, 0);
}

export function arrangeAtlas(
  themes: readonly AtlasThemeInput[],
  size: SizeMode,
  sort: SortMode,
  width: number,
  height: number,
  cap = ATLAS_TILE_CAP,
): AtlasLayout {
  const emptyThemeIds: string[] = [];
  const populated: { theme: AtlasThemeInput; weight: number }[] = [];

  for (const theme of themes) {
    if (theme.rows.length === 0) {
      emptyThemeIds.push(theme.id);
      continue;
    }
    populated.push({ theme, weight: themeWeight(theme.rows, size) });
  }

  if (populated.length === 0 || width <= 0 || height <= 0) {
    return { cells: [], bands: [], zeroLine: null, emptyThemeIds, tileCount: 0 };
  }

  const byId = new Map(populated.map((entry) => [entry.theme.id, entry.theme]));
  const { rects: outerRects, bands, zeroLine } = layoutWaterline(
    populated.map(({ theme, weight }) => ({ key: theme.id, weight, rate: theme.rate ?? 0 })),
    width,
    height,
  );

  const collapsedIds = new Set<string>();
  const expandable: { themeId: string; area: number; count: number; order: number }[] = [];
  let tileCount = 0;

  for (let order = 0; order < outerRects.length; order += 1) {
    const rect = outerRects[order]!;
    const theme = byId.get(rect.key)!;
    if (rect.w < ATLAS_COLLAPSE_MIN_W || rect.h < ATLAS_COLLAPSE_MIN_H) {
      collapsedIds.add(rect.key);
    } else {
      expandable.push({ themeId: rect.key, area: rect.w * rect.h, count: theme.rows.length, order });
      tileCount += theme.rows.length;
    }
  }

  if (tileCount > cap) {
    const smallestFirst = [...expandable].sort((a, b) => a.area - b.area || b.order - a.order);
    for (const candidate of smallestFirst) {
      if (tileCount <= cap) break;
      collapsedIds.add(candidate.themeId);
      tileCount -= candidate.count;
    }
  }

  const cells: AtlasCell[] = outerRects.map((rect) => {
    const theme = byId.get(rect.key)!;
    if (collapsedIds.has(rect.key)) {
      return { kind: "collapsed", themeId: rect.key, rect };
    }
    const hasHead = rect.w >= ATLAS_HEAD_MIN_W && rect.h >= ATLAS_HEAD_MIN_H;
    const headHeight = hasHead ? ATLAS_HEAD_HEIGHT : 0;
    const bodyWidth = rect.w;
    const bodyHeight = Math.max(0, rect.h - headHeight);
    return {
      kind: "expanded",
      themeId: rect.key,
      rect,
      hasHead,
      headHeight,
      bodyWidth,
      bodyHeight,
      arrangement: arrange(theme.rows, size, sort, bodyWidth, bodyHeight),
    };
  });

  return { cells, bands, zeroLine, emptyThemeIds, tileCount };
}
