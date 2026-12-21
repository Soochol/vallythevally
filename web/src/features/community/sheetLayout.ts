export type SideSheetTab = "symbol" | "news" | "board";
export type SheetWidthPreset = "narrow" | "half" | "wide";
export type SheetDisplayMode = "push" | "overlay";
export type SheetPaneLayout = "single" | "split";

export const SHEET_NARROW_WIDTH = 360;
export const SHEET_MIN_DRAG_WIDTH = 280;
export const SHEET_PUSH_MIN_VIEWPORT = 1280;
export const SHEET_PUSH_QUERY = `(width >= ${SHEET_PUSH_MIN_VIEWPORT}px)`;
export const SHEET_PRESETS = ["narrow", "half", "wide"] as const satisfies readonly SheetWidthPreset[];
export const RAIL_RESERVE_PX = 70;

export const DEFAULT_SHEET_WIDTHS: Readonly<Record<SideSheetTab, SheetWidthPreset>> = {
  symbol: "half",
  news: "narrow",
  board: "half",
};

export function isSideSheetTab(value: unknown): value is SideSheetTab {
  return value === "symbol" || value === "news" || value === "board";
}

export function isSheetWidthPreset(value: unknown): value is SheetWidthPreset {
  return value === "narrow" || value === "half" || value === "wide";
}

function sanitizeAvailableWidth(availableWidth: number): number {
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) return SHEET_PUSH_MIN_VIEWPORT - RAIL_RESERVE_PX;
  return availableWidth;
}

export function resolveSheetWidthPx(preset: SheetWidthPreset, availableWidth: number): number {
  const usable = sanitizeAvailableWidth(availableWidth);
  const narrowPx = Math.min(SHEET_NARROW_WIDTH, Math.max(SHEET_MIN_DRAG_WIDTH, Math.round(usable - 16)));
  if (preset === "narrow") return narrowPx;
  const halfPx = Math.max(narrowPx, Math.round(usable * 0.5));
  if (preset === "half") return halfPx;
  return Math.max(halfPx, Math.round((usable * 2) / 3));
}

export function clampSheetDragWidth(widthPx: number, availableWidth: number): number {
  const usable = sanitizeAvailableWidth(availableWidth);
  const narrowPx = resolveSheetWidthPx("narrow", usable);
  const widePx = resolveSheetWidthPx("wide", usable);
  const minPx = Math.min(SHEET_MIN_DRAG_WIDTH, narrowPx);
  const maxPx = Math.max(widePx, Math.round(usable * 0.78));
  if (!Number.isFinite(widthPx)) return narrowPx;
  return Math.min(maxPx, Math.max(minPx, Math.round(widthPx)));
}

export function nearestSheetPreset(widthPx: number, availableWidth: number): SheetWidthPreset {
  const usable = sanitizeAvailableWidth(availableWidth);
  if (!Number.isFinite(widthPx)) return "narrow";
  let best: SheetWidthPreset = "narrow";
  let bestDist = Number.POSITIVE_INFINITY;
  for (const preset of SHEET_PRESETS) {
    const dist = Math.abs(resolveSheetWidthPx(preset, usable) - widthPx);
    if (dist < bestDist) {
      bestDist = dist;
      best = preset;
    }
  }
  return best;
}

export function stepSheetPreset(preset: SheetWidthPreset, direction: "wider" | "narrower"): SheetWidthPreset {
  const index = SHEET_PRESETS.indexOf(preset);
  if (direction === "wider") {
    return SHEET_PRESETS[Math.min(SHEET_PRESETS.length - 1, index + 1)]!;
  }
  return SHEET_PRESETS[Math.max(0, index - 1)]!;
}

export function sheetPaneLayoutFor(preset: SheetWidthPreset): SheetPaneLayout {
  return preset === "narrow" ? "single" : "split";
}
