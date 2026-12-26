import { fitCanvas, rectsForArea } from "../../layout/canvas/arrange";
import { type Area, clamp, workArea } from "../../layout/canvas/geometry";
import { fitDock } from "../../layout/dock/fit";
import { placementForUnplaced } from "../../layout/presets";
import { isTucked, visibleDock } from "../../layout/tucked";
import { layoutDock } from "../../layout/dock/geometry";
import { canvasFromDock, dockFromCanvas } from "../../layout/modes";
import { DOCK_GAP } from "../workspace/size";
import { isLadderKind, WINDOW_KINDS, type WindowIdentity, type WindowKind, type WindowRef } from "../../layout/kinds";
import type { Placement, Rect } from "../../layout/placement";
import { kstDay, KST_OFFSET_SECONDS } from "../../lib/kst";
import type { Density } from "../../persist/density";
import type { UiPrefs } from "../../persist/uiState";

export type LayoutMode = UiPrefs["placementMode"];

export interface PreviewBox {
  readonly id: string;
  readonly kind: WindowKind | null;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly wide: boolean;
  readonly label: string;
}

const DEFAULT_CANVAS_AREA = workArea(1280, 720)!;
const DOCK_VIRTUAL_AREA = { w: 1000, h: 600 };
const DOCK_VIRTUAL_GAP = 16;

function normalizeCanvasRect(rect: Rect, area: Area): { x: number; y: number; w: number; h: number } {
  const left = clamp(rect.x, 0, area.w);
  const top = clamp(rect.y, 0, area.h);
  const right = clamp(rect.x + rect.w, left, area.w);
  const bottom = clamp(rect.y + rect.h, top, area.h);
  return {
    x: (left / area.w) * 100,
    y: (top / area.h) * 100,
    w: Math.max(4, ((right - left) / area.w) * 100),
    h: Math.max(6, ((bottom - top) / area.h) * 100),
  };
}

export function previewBoxes(input: {
  windows: readonly WindowIdentity[];
  placement: Placement;
  mode: LayoutMode;
  canvasArea?: Area | null;
  density?: Density;
}): PreviewBox[] {
  const { windows, placement, mode, canvasArea, density = "normal" } = input;
  const refs: WindowRef[] = windows.map(({ id, kind }) => ({ id, kind, ladderDensity: isLadderKind(kind) ? density : undefined }));
  const [first, ...rest] = refs;
  if (!first) return [];
  const kindById = new Map(windows.map((window) => [window.id, window.kind]));
  if (mode === "canvas") {
    const area = canvasArea ?? DEFAULT_CANVAS_AREA;
    const canvas = placement.canvas === null && placement.dock !== null
      ? canvasFromDock(fitDock(placement.dock, [first, ...rest]), [first, ...rest], { dock: { area, gap: DOCK_GAP }, canvas: area }, placement.tucked)
      : fitCanvas(placement.canvas ?? (placement.dock === null ? placementForUnplaced(windows)?.canvas ?? null : null), refs, area, placement.tucked);
    const rects = rectsForArea(canvas, refs, area);
    const boxes: PreviewBox[] = [];
    for (const id of canvas.order) {
      if (isTucked(placement, id)) continue;
      const rect = rects[id];
      const kind = kindById.get(id);
      if (!rect || !kind) continue;
      boxes.push({
        id,
        kind,
        ...normalizeCanvasRect(rect, area),
        wide: WINDOW_KINDS[kind].home === "wide",
        label: WINDOW_KINDS[kind].name,
      });
    }
    return boxes;
  }
  const whole = placement.dock === null && placement.canvas !== null
    ? dockFromCanvas(placement.canvas, [first, ...rest], { h: DOCK_VIRTUAL_AREA.h, gap: DOCK_VIRTUAL_GAP })
    : fitDock(placement.dock, [first, ...rest]);
  const dock = visibleDock(whole, placement.tucked);
  const laid = layoutDock(dock.root, DOCK_VIRTUAL_AREA, DOCK_VIRTUAL_GAP);
  const boxes: PreviewBox[] = laid.groups.map(({ group, rect }) => {
    const activeKind = kindById.get(group.active) ?? kindById.get(group.tabs[0]!);
    const baseName = activeKind !== undefined ? WINDOW_KINDS[activeKind].name : "";
    const extraTabs = group.tabs.length - 1;
    const label = baseName && extraTabs > 0 ? `${baseName} +${extraTabs}` : baseName;
    return {
      id: group.id,
      kind: activeKind ?? null,
      x: (rect.x / DOCK_VIRTUAL_AREA.w) * 100,
      y: (rect.y / DOCK_VIRTUAL_AREA.h) * 100,
      w: (rect.w / DOCK_VIRTUAL_AREA.w) * 100,
      h: (rect.h / DOCK_VIRTUAL_AREA.h) * 100,
      wide: activeKind !== undefined && WINDOW_KINDS[activeKind].home === "wide",
      label,
    };
  });
  for (const float of dock.floats) {
    const activeKind = kindById.get(float.active) ?? kindById.get(float.tabs[0]!);
    const baseName = activeKind !== undefined ? WINDOW_KINDS[activeKind].name : "";
    const extraTabs = float.tabs.length - 1;
    const label = baseName && extraTabs > 0 ? `${baseName} +${extraTabs}` : baseName;
    boxes.push({
      id: float.id,
      kind: activeKind ?? null,
      x: clamp(float.rect.x, 0, 1) * 100,
      y: clamp(float.rect.y, 0, 1) * 100,
      w: clamp(float.rect.w, 0.04, 1) * 100,
      h: clamp(float.rect.h, 0.06, 1) * 100,
      wide: activeKind !== undefined && WINDOW_KINDS[activeKind].home === "wide",
      label,
    });
  }
  return boxes;
}

export function formatLayoutUpdatedAt(updatedAt: number, nowSec: number): string {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return "";
  const elapsed = nowSec - updatedAt;
  if (elapsed >= 0 && elapsed < 60) return "방금";
  const kst = new Date((updatedAt + KST_OFFSET_SECONDS) * 1000);
  const hh = String(kst.getUTCHours()).padStart(2, "0");
  const mm = String(kst.getUTCMinutes()).padStart(2, "0");
  const dayDiff = kstDay(nowSec) - kstDay(updatedAt);
  if (dayDiff === 0) return `오늘 ${hh}:${mm}`;
  if (dayDiff === 1) return `어제 ${hh}:${mm}`;
  const month = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const day = String(kst.getUTCDate()).padStart(2, "0");
  return `${month}-${day}`;
}
