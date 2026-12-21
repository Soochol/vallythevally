import { comfortableDockMinHeight, WINDOW_KINDS, type HomeSpot, type WindowId, type WindowRef } from "../kinds";
import type { DockFloat, DockNode, DockPlacement } from "../placement";
import { listGroups, newGroupId, pruneGroups, rewriteGroups, singleGroup, withoutTabFrom, type GroupNode } from "./tree";

export type WindowList = readonly [WindowRef, ...WindowRef[]];

export const WIDE_SHARE = 0.72;

const homeOf = (window: WindowRef): HomeSpot => WINDOW_KINDS[window.kind].home;
const windowsAt = (windows: readonly WindowRef[], home: HomeSpot): WindowRef[] => windows.filter((window) => homeOf(window) === home);

function stack(groups: readonly [GroupNode, ...GroupNode[]]): DockNode {
  const [head, ...rest] = groups;
  const [next, ...more] = rest;
  return next ? { kind: "split", dir: "column", ratio: 1 / groups.length, first: head, second: stack([next, ...more]) } : head;
}

export type StackRoom = { h: number; gap: number };

function wideColumn(wide: readonly WindowRef[], room: StackRoom | undefined): WindowId[][] {
  const each = wide.map((window) => [window.id]);
  if (!room || wide.length < 2) return each;
  const stacked = wide.reduce((total, window) => total + comfortableDockMinHeight(window.kind, window.ladderDensity), 0) + (wide.length - 1) * room.gap;
  if (stacked <= room.h) return each;
  const [head, ...rest] = wide.map((window) => window.id);
  return head ? [[head], rest] : [];
}

export function defaultDock(windows: WindowList, room?: StackRoom): DockPlacement {
  const wide = windowsAt(windows, "wide");
  const side = windowsAt(windows, "side").map((window) => window.id);
  const wideGroups = wideColumn(wide, room).map((tabs, index): GroupNode => ({ kind: "group", id: `g${index + 1}`, tabs, active: tabs[0]! }));
  const [firstSide] = side;
  const sideGroup: GroupNode | null = firstSide ? { kind: "group", id: `g${wideGroups.length + 1}`, tabs: side, active: firstSide } : null;
  const [firstWide, ...moreWide] = wideGroups;
  const left = firstWide ? stack([firstWide, ...moreWide]) : null;
  const root: DockNode | null =
    left && sideGroup ? { kind: "split", dir: "row", ratio: WIDE_SHARE, first: left, second: sideGroup } : (left ?? sideGroup);
  if (!root) throw new Error("창이 없는 목록으로 기본 배치를 만들 수 없습니다");
  return { root, floats: [] };
}

function insertMissing(root: DockNode, window: WindowRef, windows: readonly WindowRef[]): DockNode {
  const home = homeOf(window);
  const sameHome = (tab: WindowId) => windows.some((candidate) => candidate.id === tab && homeOf(candidate) === home);
  const target = listGroups(root).find((group) => group.tabs.some(sameHome));
  if (target) return rewriteGroups(root, (group) => (group === target ? { ...group, tabs: [...group.tabs, window.id] } : group));
  return {
    kind: "split",
    dir: "row",
    ratio: home === "wide" ? 1 - WIDE_SHARE : WIDE_SHARE,
    first: root,
    second: singleGroup(newGroupId(root), window.id),
  };
}

export function promoteFirstFloat(floats: readonly DockFloat[]): { promoted: WindowId; rest: DockFloat[] } | null {
  const [first, ...others] = floats;
  if (!first) return null;
  const leftover = withoutTabFrom(first, first.active);
  return { promoted: first.active, rest: leftover ? [leftover, ...others] : others };
}

export function fitDock(dock: DockPlacement | null, windows: WindowList): DockPlacement {
  if (!dock) return defaultDock(windows);
  const known = new Set(windows.map((window) => window.id));
  const placed = new Set<WindowId>();
  const claim = (window: WindowId): boolean => {
    if (!known.has(window) || placed.has(window)) return false;
    placed.add(window);
    return true;
  };
  const kept = pruneGroups(dock.root, (group) => {
    const tabs = group.tabs.filter(claim);
    const [firstTab] = tabs;
    if (!firstTab) return null;
    const active = tabs.includes(group.active) ? group.active : firstTab;
    return tabs.length === group.tabs.length && active === group.active ? group : { ...group, tabs, active };
  });
  let floatsChanged = false;
  const floats: DockFloat[] = [];
  for (const float of dock.floats) {
    const tabs = float.tabs.filter(claim);
    const [firstTab] = tabs;
    if (!firstTab) {
      floatsChanged = true;
      continue;
    }
    const active = tabs.includes(float.active) ? float.active : firstTab;
    if (tabs.length === float.tabs.length && active === float.active) {
      floats.push(float);
    } else {
      floatsChanged = true;
      floats.push({ ...float, tabs, active });
    }
  }
  const missing = windows.filter((window) => !placed.has(window.id));
  if (!kept) {
    const [first, ...more] = missing;
    if (first) return { root: defaultDock([first, ...more]).root, floats };
    const promotion = promoteFirstFloat(floats);
    const dockedRef = promotion && windows.find((window) => window.id === promotion.promoted);
    if (!promotion || !dockedRef) return defaultDock(windows);
    return { root: defaultDock([dockedRef]).root, floats: promotion.rest };
  }
  const root = missing.reduce((node, window) => insertMissing(node, window, windows), kept);
  return root === dock.root && !floatsChanged ? dock : { root, floats: floatsChanged ? floats : dock.floats };
}
