export type SheetWidthPreset = "narrow" | "half" | "wide";

export const SHEET_NARROW_WIDTH = 360;
export const SHEET_MIN_DRAG_WIDTH = 280;
export const SHEET_PUSH_MIN_VIEWPORT = 1280;
export const SHEET_PUSH_QUERY = `(width >= ${SHEET_PUSH_MIN_VIEWPORT}px)`;
export const RAIL_RESERVE_PX = 56;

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
