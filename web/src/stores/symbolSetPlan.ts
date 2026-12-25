import type { LinkColor } from "../api/generated/LinkColor";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { fitCanvas } from "../layout/canvas/arrange";
import { workArea, type Area } from "../layout/canvas/geometry";
import { closeDockWindow } from "../layout/dock/floats";
import { fitDock } from "../layout/dock/fit";
import type { Size } from "../layout/dock/geometry";
import type { WindowId, WindowKind } from "../layout/kinds";
import type { Placement } from "../layout/placement";
import { closeSetOnCanvas, copySetInDock, copySetOnCanvas, planSetCopy, symbolSetOf, type LinkedWindow, type SetCopies, type SetRefusal, type SetSide } from "../layout/symbolSet";
import { fitTucked, visibleWindows } from "../layout/tucked";
import { chartWindow, chartWindows, isChartWindow, isFollowsWindow, isPinnableWindow } from "./layoutLinks";
import { freeChartId, freeWindowId, withOptional, type EditableLayout, type SymbolTarget, type WindowState } from "./layoutModel";
import { windowRefs } from "./windowRefs";

export type SetSurface = { mode: "canvas" | "dock"; area: Area };
export type SymbolSetRequest = { side: SetSide; target: SymbolTarget; source: WindowId; activeCell: WindowId };
export type SymbolSetRefusal = SetRefusal | { kind: "too-deep" } | { kind: "nothing-shown" } | { kind: "symbol-not-saved"; windowKind: WindowKind };
export type SymbolSetPlan =
  | { kind: "planned"; windows: WindowState[]; placement: Placement; link: LinkColor; added: WindowId[] }
  | { kind: "refused"; reason: SymbolSetRefusal };
export type SetClosurePlan =
  | { kind: "planned"; windows: WindowState[]; placement: Placement; closed: ReadonlySet<WindowId> }
  | { kind: "last-chart" }
  | { kind: "not-a-set" };

export function setSurfaceOf(canvas: boolean, canvasArea: Area | null, workspaceArea: Size | null): SetSurface | null {
  if (canvas && canvasArea) return { mode: "canvas", area: canvasArea };
  const area = workspaceArea && workArea(workspaceArea.w, workspaceArea.h);
  return area ? { mode: "dock", area } : null;
}

const linkedRefs = (windows: readonly WindowState[]): LinkedWindow[] =>
  windowRefs(windows).map((ref, index) => ({ ...ref, link: windows[index]!.link }));

function viewedSet(layout: EditableLayout, lastUsedLink: LinkColor | null, { source, activeCell }: SymbolSetRequest): WindowId[] {
  const { windows, placement } = layout;
  const followers = visibleWindows(windows, placement).filter(isFollowsWindow);
  const sourceLink = windows.find((window) => window.id === source)?.link ?? null;
  const activeChart = chartWindow(layout, activeCell).id;
  const member = [sourceLink, lastUsedLink]
    .flatMap((link) => (link === null ? [] : followers.filter((window) => window.link === link)))
    .at(0)
    ?? followers.find((window) => window.id === activeChart)
    ?? followers[0];
  return member ? symbolSetOf(windows, member.id, placement.tucked) : [];
}

function copyWindow(source: WindowState, id: WindowId, link: LinkColor, code: SymbolCode, pin: SymbolCode | null): WindowState {
  if (isChartWindow(source)) return { ...source, id, link, symbol: code };
  const copy = { ...source, id, link };
  return isPinnableWindow(copy) ? withOptional(copy, "symbol", pin) : copy;
}

export function planSymbolSet(layout: EditableLayout, lastUsedLink: LinkColor | null, surface: SetSurface, request: SymbolSetRequest): SymbolSetPlan {
  const members = viewedSet(layout, lastUsedLink, request);
  if (members.length === 0) return { kind: "refused", reason: { kind: "nothing-shown" } };
  const planned = planSetCopy(layout.windows, members);
  if (planned.kind === "refused") return planned;
  const windows = [...layout.windows];
  const copies = new Map<WindowId, WindowId>();
  const sources = layout.windows.filter((window) => members.includes(window.id));
  const pin = sources.some(isChartWindow) ? null : request.target.code;
  const unsaved = pin === null ? undefined : sources.find((source) => !isPinnableWindow(source));
  if (unsaved) return { kind: "refused", reason: { kind: "symbol-not-saved", windowKind: unsaved.kind } };
  for (const source of sources) {
    const id = isChartWindow(source) ? freeChartId(windows) : freeWindowId(windows, source.kind);
    copies.set(source.id, id);
    windows.push(copyWindow(source, id, planned.link, request.target.code, pin));
  }
  const placement = copyPlacement(layout, surface, copies, request.side);
  return placement ? { kind: "planned", windows, placement, link: planned.link, added: [...copies.values()] } : { kind: "refused", reason: { kind: "too-deep" } };
}

function copyPlacement(layout: EditableLayout, surface: SetSurface, copies: SetCopies, side: SetSide): Placement | null {
  const { placement } = layout;
  const windows = linkedRefs(layout.windows);
  const input = { windows, tucked: placement.tucked, copies, side };
  if (surface.mode === "canvas") {
    const canvas = fitCanvas(placement.canvas, windows, surface.area);
    return { ...placement, canvas: copySetOnCanvas(canvas, { ...input, area: surface.area }) };
  }
  const copied = copySetInDock(fitDock(placement.dock, windowRefs(layout.windows)), { ...input, area: surface.area });
  return copied.kind === "copied" ? { ...placement, dock: copied.dock } : null;
}

export function planSetClosure(layout: EditableLayout, surface: SetSurface, member: WindowId): SetClosurePlan {
  const source = layout.windows.find((window) => window.id === member);
  if (!source || !isFollowsWindow(source) || source.link === null) return { kind: "not-a-set" };
  const closed = new Set(layout.windows.filter((window) => isFollowsWindow(window) && window.link === source.link).map(({ id }) => id));
  if (chartWindows(layout).every((chart) => closed.has(chart.id))) return { kind: "last-chart" };
  const windows = layout.windows.filter((window) => !closed.has(window.id));
  const placement = fitTucked(closePlacement(layout, surface, closed), windows, surface.mode);
  return { kind: "planned", windows, placement, closed };
}

function closePlacement(layout: EditableLayout, surface: SetSurface, closed: ReadonlySet<WindowId>): Placement {
  const { placement } = layout;
  if (surface.mode === "canvas") {
    const windows = linkedRefs(layout.windows);
    const canvas = fitCanvas(placement.canvas, windows, surface.area);
    return { ...placement, canvas: closeSetOnCanvas(canvas, { windows, tucked: placement.tucked, closed, area: surface.area }) };
  }
  let present = layout.windows;
  let dock = fitDock(placement.dock, windowRefs(present));
  for (const id of closed) {
    present = present.filter((window) => window.id !== id);
    dock = closeDockWindow(dock, id, windowRefs(present));
  }
  return { ...placement, dock };
}
