import { workArea } from "../../layout/canvas/geometry";
import { carryMove } from "../../layout/dock/carry";
import { canDetach, findFloat, floatRects, isFloating, LAST_DOCKED_NOTICE, putTabInFloat } from "../../layout/dock/floats";
import { dropTarget, EDGE_ZONE_SHARE, layoutDock, wholePixels, type DockSpace, type Edge, type GroupBox, type Size } from "../../layout/dock/geometry";
import { dockLevels, groupBounds, levelAtDistance, type DockLevel, type DockLevelKind } from "../../layout/dock/levels";
import { splitAtPath } from "../../layout/dock/split";
import { groupOfWindow, nodeAt, putTab, withoutWindow, type SplitPath } from "../../layout/dock/tree";
import type { WindowId } from "../../layout/kinds";
import type { DockPlacement, Rect } from "../../layout/placement";

export type DockCommand =
  | { kind: "tab"; window: WindowId; group: string; at?: number }
  | { kind: "float-tab"; window: WindowId; floatId: string; at?: number }
  | { kind: "group-edge"; window: WindowId; group: string; edge: Edge; level?: number }
  | { kind: "area-edge"; window: WindowId; edge: Edge; group?: string };

export type DockLevelStep = { kind: DockLevelKind; groupCount: number };
export type DockLevelView = { rect: Rect; steps: DockLevelStep[]; current: number };

export type DockBlockedHint = {
  readonly shortage: Size;
  readonly openEdges: readonly Edge[];
  readonly sub: string;
  readonly scope: DockLevelKind;
};

export type DockPlan =
  | { kind: "unchanged" }
  | { kind: "blocked"; rect: Rect; label: string; levels?: DockLevelView; hint?: DockBlockedHint }
  | { kind: "change"; dock: DockPlacement; rect: Rect; label: string; levels?: DockLevelView };

const EDGE_ORDER: readonly Edge[] = ["left", "right", "top", "bottom"];
const EDGE_NAME: Record<Edge, string> = { left: "왼쪽", right: "오른쪽", top: "위", bottom: "아래" };
const EDGE_LABEL: Record<Edge, string> = { left: "왼쪽에 나눠 놓기", right: "오른쪽에 나눠 놓기", top: "위에 나눠 놓기", bottom: "아래에 나눠 놓기" };

const isUnchangedDock = (before: DockPlacement, after: DockPlacement): boolean =>
  after === before || JSON.stringify(after) === JSON.stringify(before);

function shortageLabel(shortage: Size): string {
  if (shortage.w > 0 && shortage.h > 0) return `폭 ${shortage.w}px·높이 ${shortage.h}px 부족`;
  if (shortage.w > 0) return `폭 ${shortage.w}px 부족`;
  return `높이 ${shortage.h}px 부족`;
}

function blockedSubLabel(openEdges: readonly Edge[], allowCenterTab: boolean): string {
  const open = openEdges.length > 0 ? `${openEdges.map((edge) => EDGE_NAME[edge]).join("·")} 가능` : "나눌 자리 없음";
  return allowCenterTab ? `${open} · 가운데는 탭` : open;
}

export function blockedMessage(plan: Extract<DockPlan, { kind: "blocked" }>): string {
  return plan.hint?.sub ? `${plan.label} · ${plan.hint.sub}` : plan.label;
}

function blockedRect(
  dock: DockPlacement,
  withoutSource: DockPlacement,
  command: Exclude<DockCommand, { kind: "tab" | "float-tab" }>,
  chosen: DockLevel | undefined,
  scope: DockLevelKind,
  space: DockSpace,
): Rect {
  const areaRect: Rect = { x: 0, y: 0, ...space.area };
  if (scope === "area") return areaRect;
  const boxes = layoutDock(dock.root, space.area, space.gap).groups;
  if (scope === "group" && command.kind === "group-edge") {
    return boxes.find(({ group }) => group.id === command.group)?.rect ?? chosen?.rect ?? areaRect;
  }
  if (scope === "split" && chosen) {
    return groupBounds(boxes, nodeAt(withoutSource.root, chosen.path)) ?? chosen.rect;
  }
  return chosen?.rect ?? areaRect;
}

function blockedPlan(
  dock: DockPlacement,
  withoutSource: DockPlacement,
  sourceGroupId: string,
  command: Exclude<DockCommand, { kind: "tab" | "float-tab" }>,
  chosen: DockLevel | undefined,
  levels: DockLevelView | undefined,
  targetPath: SplitPath,
  targetRect: Rect,
  shortage: Size,
  px: DockSpace,
): Extract<DockPlan, { kind: "blocked" }> {
  const scope: DockLevelKind = command.kind === "area-edge" ? "area" : chosen?.kind ?? "group";
  const openEdges = scope === "split"
    ? []
    : EDGE_ORDER.filter((side) => {
        if (side === command.edge) return false;
        const trial = splitAtPath(withoutSource, targetPath, targetRect, command.window, side, px);
        return trial.ok && !isUnchangedDock(dock, trial.dock);
      });
  const allowCenterTab = !(command.group === sourceGroupId || (command.kind === "area-edge" && dock.root.kind === "group"));
  const rect = blockedRect(dock, withoutSource, command, chosen, scope, px);
  return {
    kind: "blocked",
    rect,
    label: shortageLabel(shortage),
    levels: levels ? { ...levels, rect } : undefined,
    hint: { shortage, openEdges, sub: blockedSubLabel(openEdges, allowCenterTab), scope },
  };
}

export function levelStepName(step: DockLevelStep): string {
  return step.kind === "group" ? "묶음" : step.kind === "split" ? `묶음 ${step.groupCount}개` : "화면 전체";
}

function edgeLabel(edge: Edge, step: DockLevelStep | undefined): string {
  if (!step || step.kind === "group") return EDGE_LABEL[edge];
  return `${step.kind === "split" ? `묶음 ${step.groupCount}개 전체` : "화면 전체"} ${EDGE_LABEL[edge]}`;
}

export function evaluateDock(dock: DockPlacement, command: DockCommand, space: DockSpace): DockPlan {
  const source = groupOfWindow(dock.root, command.window);
  const floating = isFloating(dock, command.window);
  if (command.kind === "float-tab") {
    if (!source && !floating) return { kind: "unchanged" };
    const target = findFloat(dock, command.floatId);
    if (!target) return { kind: "unchanged" };
    const area = workArea(space.area.w, space.area.h);
    const targetRect = area ? floatRects(dock, space.windows, area)[target.id] : undefined;
    if (!targetRect) return { kind: "unchanged" };
    if (source && !canDetach(dock, command.window)) {
      return { kind: "blocked", rect: targetRect, label: LAST_DOCKED_NOTICE };
    }
    const own = target.tabs.includes(command.window);
    if (own) {
      const rest = target.tabs.filter((id) => id !== command.window);
      const at = Math.max(0, Math.min(command.at ?? rest.length, rest.length));
      const tabs = [...rest.slice(0, at), command.window, ...rest.slice(at)];
      if (tabs.every((id, index) => id === target.tabs[index])) return { kind: "unchanged" };
    }
    const next = putTabInFloat(dock, command.window, command.floatId, command.at);
    if (isUnchangedDock(dock, next)) return { kind: "unchanged" };
    return { kind: "change", dock: next, rect: targetRect, label: own ? "탭 순서 바꾸기" : "이 창에 탭으로 넣기" };
  }
  if (command.kind === "tab") {
    if (!source && !floating) return { kind: "unchanged" };
    if (source && source.id === command.group) {
      const rest = source.tabs.filter((id) => id !== command.window);
      const at = Math.max(0, Math.min(command.at ?? rest.length, rest.length));
      const tabs = [...rest.slice(0, at), command.window, ...rest.slice(at)];
      if (tabs.every((id, index) => id === source.tabs[index])) return { kind: "unchanged" };
    }
    const next = putTab(dock, command.window, command.group, command.at);
    if (isUnchangedDock(dock, next)) return { kind: "unchanged" };
    const box = layoutDock(next.root, space.area, space.gap).groups.find(({ group }) => group.tabs.includes(command.window));
    return box ? { kind: "change", dock: next, rect: box.rect, label: "이 묶음에 탭으로 넣기" } : { kind: "unchanged" };
  }
  if (!source) return { kind: "unchanged" };
  const px = wholePixels(space);
  const withoutSource = withoutWindow(dock, command.window);
  if (!withoutSource) return { kind: "unchanged" };
  const steps = command.group ? dockLevels(withoutSource.root, command.group, command.edge, px) : [];
  const areaStep = command.kind === "area-edge" && steps[steps.length - 1]?.kind === "area";
  const index = command.kind === "group-edge" ? Math.max(0, Math.min(command.level ?? 0, steps.length - 1)) : steps.length - 1;
  const chosen = command.kind === "group-edge" || areaStep ? steps[index] : undefined;
  if (command.kind === "group-edge" && !chosen) return { kind: "unchanged" };
  const levels: DockLevelView | undefined = chosen && { rect: chosen.rect, steps: steps.map(({ kind, groupCount }) => ({ kind, groupCount })), current: index };
  const targetPath: SplitPath = command.kind === "group-edge" && chosen ? chosen.path : [];
  const targetRect: Rect = command.kind === "group-edge" && chosen ? chosen.rect : { x: 0, y: 0, ...px.area };
  const result = splitAtPath(withoutSource, targetPath, targetRect, command.window, command.edge, px);
  if (!result.ok) {
    return blockedPlan(dock, withoutSource, source.id, command, chosen, levels, targetPath, targetRect, result.shortage, px);
  }
  if (isUnchangedDock(dock, result.dock)) return { kind: "unchanged" };
  const box = layoutDock(result.dock.root, space.area, space.gap).groups.find(({ group }) => group.tabs.includes(command.window));
  if (!box) return { kind: "unchanged" };
  const label = edgeLabel(command.edge, command.kind === "area-edge" ? { kind: "area", groupCount: 0 } : chosen);
  return { kind: "change", dock: result.dock, rect: box.rect, label, levels };
}

export type DockView = { saved: DockPlacement; drawn: DockPlacement };
export type ViewPlan = { plan: DockPlan; next: DockPlacement };

export function evaluateView(view: DockView, command: DockCommand, space: DockSpace): ViewPlan {
  const plan = evaluateDock(view.drawn, command, space);
  if (plan.kind !== "change") return { plan, next: view.saved };
  const next = carryMove(view.saved, view.drawn, plan.dock, command.window);
  return JSON.stringify(next) === JSON.stringify(view.saved) ? { plan: { kind: "unchanged" }, next: view.saved } : { plan, next };
}

export function commandAt(root: HTMLElement, dock: DockPlacement, window: WindowId, point: { x: number; y: number }, space: DockSpace): DockCommand | null {
  const bounds = root.getBoundingClientRect();
  const local = { x: point.x - bounds.left, y: point.y - bounds.top };
  if (local.x < 0 || local.y < 0 || local.x >= space.area.w || local.y >= space.area.h) return null;
  const boxes = layoutDock(dock.root, space.area, space.gap).groups;
  const box = groupNear(boxes, local);
  const edges: [Edge, number][] = [["left", local.x], ["right", space.area.w - local.x], ["top", local.y], ["bottom", space.area.h - local.y]];
  const [edge, distance] = edges.reduce((near, next) => next[1] < near[1] ? next : near);
  if (distance < 24) return { kind: "area-edge", window, edge, group: box?.group.id };
  if (!box) return null;
  const levelCount = (side: Edge) => Math.max(1, levelCountOf(dock, window, box.group.id, side, space));
  if (!containsPoint(box.rect, local)) {
    const side = overshootEdge(box.rect, local);
    return { kind: "group-edge", window, group: box.group.id, edge: side, level: levelCount(side) - 1 };
  }
  const body = bodyRect(root, box);
  const { zone } = dropTarget(body, local);
  if (zone === "center") return groupOfWindow(dock.root, window)?.id === box.group.id ? null : { kind: "tab", window, group: box.group.id };
  const horizontal = zone === "left" || zone === "right";
  const distanceFromLine = { left: local.x - body.x, right: body.x + body.w - local.x, top: local.y - body.y, bottom: body.y + body.h - local.y }[zone];
  const bandDepth = EDGE_ZONE_SHARE * (horizontal ? body.w : body.h);
  return { kind: "group-edge", window, group: box.group.id, edge: zone, level: levelAtDistance(distanceFromLine, bandDepth, levelCount(zone)) };
}

function bodyRect(root: HTMLElement, box: GroupBox): Rect {
  const strip = root.querySelector<HTMLElement>(`[data-dock-group="${box.group.id}"] > .dock-tabs`)?.offsetHeight ?? 0;
  return { ...box.rect, y: box.rect.y + strip, h: box.rect.h - strip };
}

const containsPoint = (rect: Rect, point: { x: number; y: number }) => point.x >= rect.x && point.x < rect.x + rect.w && point.y >= rect.y && point.y < rect.y + rect.h;

function groupNear(boxes: readonly GroupBox[], point: { x: number; y: number }): GroupBox | undefined {
  const gap = (box: GroupBox) => Math.hypot(Math.max(box.rect.x - point.x, 0, point.x - (box.rect.x + box.rect.w)), Math.max(box.rect.y - point.y, 0, point.y - (box.rect.y + box.rect.h)));
  return boxes.reduce<GroupBox | undefined>((near, next) => (!near || gap(next) < gap(near) ? next : near), undefined);
}

function overshootEdge(rect: Rect, point: { x: number; y: number }): Edge {
  const overshoot: [Edge, number][] = [["left", rect.x - point.x], ["right", point.x - (rect.x + rect.w)], ["top", rect.y - point.y], ["bottom", point.y - (rect.y + rect.h)]];
  return overshoot.reduce((far, next) => (next[1] > far[1] ? next : far))[0];
}

function levelCountOf(dock: DockPlacement, window: WindowId, group: string, edge: Edge, space: DockSpace): number {
  const rest = withoutWindow(dock, window);
  return rest ? dockLevels(rest.root, group, edge, wholePixels(space)).length : 0;
}
