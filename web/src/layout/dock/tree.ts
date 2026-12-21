import type { WindowId } from "../kinds";
import type { DockFloat, DockNode, DockPlacement } from "../placement";

export type GroupNode = Extract<DockNode, { kind: "group" }>;
export type SplitNode = Extract<DockNode, { kind: "split" }>;
export type Branch = "first" | "second";
export type SplitPath = readonly Branch[];

export function listGroups(node: DockNode): GroupNode[] {
  return node.kind === "group" ? [node] : [...listGroups(node.first), ...listGroups(node.second)];
}

export const findGroup = (root: DockNode, id: string): GroupNode | null => listGroups(root).find((group) => group.id === id) ?? null;

export const groupOfWindow = (root: DockNode, window: WindowId): GroupNode | null =>
  listGroups(root).find((group) => group.tabs.includes(window)) ?? null;

export function rewriteGroups(node: DockNode, change: (group: GroupNode) => DockNode): DockNode {
  if (node.kind === "group") return change(node);
  const first = rewriteGroups(node.first, change);
  const second = rewriteGroups(node.second, change);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

export function pruneGroups(node: DockNode, change: (group: GroupNode) => GroupNode | null): DockNode | null {
  if (node.kind === "group") return change(node);
  const first = pruneGroups(node.first, change);
  const second = pruneGroups(node.second, change);
  if (!first) return second;
  if (!second) return first;
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

export function updateSplit(node: DockNode, path: SplitPath, change: (split: SplitNode) => SplitNode): DockNode {
  if (node.kind !== "split") return node;
  const [branch, ...rest] = path;
  if (!branch) return change(node);
  const child = updateSplit(node[branch], rest, change);
  if (child === node[branch]) return node;
  return branch === "first" ? { ...node, first: child } : { ...node, second: child };
}

export function nodeAt(root: DockNode, path: SplitPath): DockNode | null {
  let node: DockNode = root;
  for (const branch of path) {
    if (node.kind !== "split") return null;
    node = node[branch];
  }
  return node;
}

export function replaceAt(node: DockNode, path: SplitPath, replacement: DockNode): DockNode {
  const [branch, ...rest] = path;
  if (!branch || node.kind !== "split") return replacement;
  const child = replaceAt(node[branch], rest, replacement);
  return branch === "first" ? { ...node, first: child } : { ...node, second: child };
}

export function pathOfGroup(node: DockNode, groupId: string): SplitPath | null {
  if (node.kind === "group") return node.id === groupId ? [] : null;
  for (const branch of ["first", "second"] as const) {
    const found = pathOfGroup(node[branch], groupId);
    if (found) return [branch, ...found];
  }
  return null;
}

export function newGroupId(root: DockNode): string {
  const used = new Set(listGroups(root).map((group) => group.id));
  let n = 1;
  while (used.has(`g${n}`)) n += 1;
  return `g${n}`;
}

export const singleGroup = (id: string, window: WindowId): GroupNode => ({ kind: "group", id, tabs: [window], active: window });

export function withoutTabFrom<T extends { tabs: WindowId[]; active: WindowId }>(holder: T, window: WindowId): T | null {
  const index = holder.tabs.indexOf(window);
  if (index < 0) return holder;
  const tabs = holder.tabs.filter((tab) => tab !== window);
  const neighbour = tabs[index] ?? tabs[index - 1];
  if (!neighbour) return null;
  return { ...holder, tabs, active: holder.active === window ? neighbour : holder.active };
}

export function withoutWindow(dock: DockPlacement, window: WindowId): DockPlacement | null {
  const root = pruneGroups(dock.root, (group) => withoutTabFrom(group, window));
  if (!root) return null;
  let floatsChanged = false;
  const floats: DockFloat[] = [];
  for (const float of dock.floats) {
    const next = withoutTabFrom(float, window);
    if (next !== float) floatsChanged = true;
    if (next) floats.push(next);
  }
  return root === dock.root && !floatsChanged ? dock : { root, floats: floatsChanged ? floats : dock.floats };
}

export type RemoveResult = { ok: true; dock: DockPlacement } | { ok: false; reason: "last-tab" };

export function removeWindow(dock: DockPlacement, window: WindowId): RemoveResult {
  const next = withoutWindow(dock, window);
  return next ? { ok: true, dock: next } : { ok: false, reason: "last-tab" };
}

export function selectTab(dock: DockPlacement, window: WindowId): DockPlacement {
  const root = rewriteGroups(dock.root, (group) => (group.tabs.includes(window) && group.active !== window ? { ...group, active: window } : group));
  let floatsChanged = false;
  const floats = dock.floats.map((float) => {
    if (!float.tabs.includes(window) || float.active === window) return float;
    floatsChanged = true;
    return { ...float, active: window };
  });
  return root === dock.root && !floatsChanged ? dock : { root, floats: floatsChanged ? floats : dock.floats };
}

function reorderedTabs(tabs: readonly WindowId[], window: WindowId, at: number | undefined): WindowId[] {
  const rest = tabs.filter((tab) => tab !== window);
  const index = Math.max(0, Math.min(at ?? rest.length, rest.length));
  return [...rest.slice(0, index), window, ...rest.slice(index)];
}

export function sameTabOrder(tabs: readonly WindowId[], window: WindowId, at: number | undefined): boolean {
  const next = reorderedTabs(tabs, window, at);
  return next.length === tabs.length && next.every((tab, index) => tab === tabs[index]);
}

export function reorderTabIn<T extends { tabs: WindowId[]; active: WindowId }>(holder: T, window: WindowId, at: number | undefined): T {
  const tabs = reorderedTabs(holder.tabs, window, at);
  const sameOrder = tabs.length === holder.tabs.length && tabs.every((tab, index) => tab === holder.tabs[index]);
  return sameOrder && holder.active === window ? holder : { ...holder, tabs, active: window };
}

export function withTabIn<T extends { tabs: WindowId[]; active: WindowId }>(holder: T, window: WindowId, at: number | undefined): T {
  const index = Math.max(0, Math.min(at ?? holder.tabs.length, holder.tabs.length));
  return { ...holder, tabs: [...holder.tabs.slice(0, index), window, ...holder.tabs.slice(index)], active: window };
}

export function putTab(dock: DockPlacement, window: WindowId, groupId: string, at?: number): DockPlacement {
  const rest = withoutWindow(dock, window);
  if (!rest || !findGroup(rest.root, groupId)) return dock;
  return { ...rest, root: rewriteGroups(rest.root, (group) => (group.id === groupId ? withTabIn(group, window, at) : group)) };
}
