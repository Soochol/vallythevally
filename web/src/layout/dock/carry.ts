import type { WindowId } from "../kinds";
import type { DockFloat, DockNode, DockPlacement } from "../placement";
import { isFloating, newFloatId } from "./floats";
import { findGroup, groupOfWindow, listGroups, newGroupId, nodeAt, putTab, replaceAt, updateSplit, withoutWindow, type Branch, type SplitNode, type SplitPath } from "./tree";

const groupIds = (node: DockNode): Set<string> => new Set(listGroups(node).map((group) => group.id));
const tabsOf = (node: DockNode): WindowId[] => listGroups(node).flatMap((group) => group.tabs);
const BRANCHES: readonly Branch[] = ["first", "second"];

function commonPath(root: DockNode, ids: ReadonlySet<string>): SplitPath {
  const path: Branch[] = [];
  let node = root;
  while (node.kind === "split" && ids.size > 0) {
    const split: SplitNode = node;
    const branch = BRANCHES.find((side) => {
      const inside = groupIds(split[side]);
      return [...ids].every((id) => inside.has(id));
    });
    if (!branch) break;
    path.push(branch);
    node = split[branch];
  }
  return path;
}

function groupsForTabs(root: DockNode, node: DockNode): Set<string> {
  const tabs = new Set(tabsOf(node));
  return new Set(listGroups(root).filter((group) => group.tabs.some((tab) => tabs.has(tab))).map((group) => group.id));
}

function savedPathOf(saved: DockNode, drawn: DockNode): SplitPath {
  const kept = [...groupIds(drawn)].filter((id) => findGroup(saved, id));
  return commonPath(saved, kept.length > 0 ? new Set(kept) : groupsForTabs(saved, drawn));
}

function pathOfWindow(node: DockNode, window: WindowId): SplitPath | null {
  if (node.kind === "group") return node.tabs.includes(window) ? [] : null;
  for (const branch of BRANCHES) {
    const found = pathOfWindow(node[branch], window);
    if (found) return [branch, ...found];
  }
  return null;
}

export function carryRatios(saved: DockPlacement, drawn: DockPlacement, next: DockPlacement): DockPlacement {
  let root = saved.root;
  const visit = (before: DockNode, after: DockNode) => {
    if (before.kind !== "split" || after.kind !== "split") return;
    if (after.ratio !== before.ratio) root = updateSplit(root, commonPath(saved.root, groupsForTabs(saved.root, before)), (split) => ({ ...split, ratio: after.ratio }));
    visit(before.first, after.first);
    visit(before.second, after.second);
  };
  visit(drawn.root, next.root);
  return root === saved.root ? saved : { ...saved, root };
}

function stayedInGroup(drawn: DockPlacement, next: DockPlacement, window: WindowId): WindowId[] | null {
  const source = groupOfWindow(drawn.root, window);
  const target = groupOfWindow(next.root, window);
  if (!source || !target || source.id !== target.id || source.tabs.length < 2 || target.tabs.length !== source.tabs.length) return null;
  return source.tabs.every((tab) => target.tabs.includes(tab)) ? target.tabs : null;
}

function reorderHome(saved: DockPlacement, order: readonly WindowId[], window: WindowId): DockPlacement {
  const home = groupOfWindow(saved.root, window);
  if (!home) return saved;
  const tabs = order.filter((tab) => home.tabs.includes(tab));
  const current = home.tabs.filter((tab) => tabs.includes(tab));
  if (tabs.every((tab, index) => tab === current[index])) return saved;
  const others = home.tabs.filter((tab) => tab !== window);
  const previous = tabs[tabs.indexOf(window) - 1];
  return putTab(saved, window, home.id, previous ? others.indexOf(previous) + 1 : others.indexOf(tabs[1]!));
}

function woven(tabs: readonly WindowId[], original: readonly WindowId[], unseen: readonly WindowId[]): WindowId[] {
  const result = [...tabs];
  for (const tab of unseen) {
    const previous = original.slice(0, original.indexOf(tab)).findLast((candidate) => result.includes(candidate));
    result.splice(previous ? result.indexOf(previous) + 1 : 0, 0, tab);
  }
  return result;
}

function withUnseenTabs(saved: readonly DockFloat[], drawn: DockPlacement, next: DockFloat[]): DockFloat[] {
  const seen = new Set([...tabsOf(drawn.root), ...drawn.floats.flatMap((float) => float.tabs)]);
  const drawnIds = new Set(drawn.floats.map((float) => float.id));
  let floats = next;
  const apart: DockFloat[] = [];
  for (const float of saved) {
    const unseen = float.tabs.filter((tab) => !seen.has(tab));
    const [first] = unseen;
    if (!first) continue;
    if (drawnIds.has(float.id) && floats.some((candidate) => candidate.id === float.id)) {
      floats = floats.map((candidate) => (candidate.id === float.id ? { ...candidate, tabs: woven(candidate.tabs, float.tabs, unseen) } : candidate));
    } else {
      const id = [...floats, ...apart].some((candidate) => candidate.id === float.id) ? newFloatId([...floats, ...apart, ...saved]) : float.id;
      apart.push({ ...float, id, tabs: unseen, active: unseen.includes(float.active) ? float.active : first });
    }
  }
  return apart.length > 0 ? [...apart, ...floats] : floats;
}

export function carryMove(saved: DockPlacement, drawn: DockPlacement, next: DockPlacement, window: WindowId): DockPlacement {
  const order = stayedInGroup(drawn, next, window);
  if (order) return reorderHome(saved, order, window);
  const rest = withoutWindow(saved, window);
  if (!rest) return saved;
  if (isFloating(next, window)) return { root: rest.root, floats: withUnseenTabs(saved.floats, drawn, next.floats) };
  const path = pathOfWindow(next.root, window);
  const target = groupOfWindow(next.root, window);
  if (!path || !target) return saved;
  const branch = path.at(-1);
  const parent = nodeAt(next.root, path.slice(0, -1));
  if (target.tabs.length === 1 && branch && parent?.kind === "split") {
    const besidePath = savedPathOf(rest.root, parent[branch === "first" ? "second" : "first"]);
    const beside = nodeAt(rest.root, besidePath);
    if (!beside) return saved;
    const group = { ...target, id: newGroupId(rest.root) };
    const split: SplitNode = { ...parent, first: branch === "first" ? group : beside, second: branch === "first" ? beside : group };
    const inserted: DockPlacement = { ...rest, root: replaceAt(rest.root, besidePath, split) };
    const drawnRest = withoutWindow(drawn, window);
    const nextRest = withoutWindow(next, window);
    return drawnRest && nextRest ? carryRatios(inserted, drawnRest, nextRest) : inserted;
  }
  const index = target.tabs.indexOf(window);
  const before = target.tabs[index - 1];
  const neighbour = before ?? target.tabs[index + 1];
  const host = neighbour && groupOfWindow(rest.root, neighbour);
  if (!neighbour || !host) return saved;
  return putTab(rest, window, host.id, host.tabs.indexOf(neighbour) + (before ? 1 : 0));
}
