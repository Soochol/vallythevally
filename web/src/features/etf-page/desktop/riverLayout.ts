import { type RiverBranch, type RiverColumn, type RiverLink, type RiverNode, type RiverSide, sum } from "./moneyRiver";

export interface PlacedNode extends RiverNode {
  readonly top: number;
  readonly height: number;
}

export interface PlacedLink extends RiverLink {
  readonly fromTop: number;
  readonly toTop: number;
  readonly height: number;
}

export interface ColumnEdges {
  readonly left: number;
  readonly right: number;
}

export type RiverColumns = readonly [ColumnEdges, ColumnEdges, ColumnEdges, ColumnEdges];

export interface RiverLayout {
  readonly width: number;
  readonly height: number;
  readonly columns: RiverColumns;
  readonly nodes: ReadonlyMap<string, PlacedNode>;
  readonly links: ReadonlyMap<string, PlacedLink>;
}

export interface RiverDrop {
  readonly side: RiverSide;
  readonly links: readonly [string, string, string];
  readonly heights: readonly [number, number, number, number];
  readonly speed: number;
  progress: number;
}

export const RIVER_HEIGHT = 720;
export const LABEL_ABOVE_BELOW = 19;
const BRANCH_GAP = 54;
const SMALLEST_SLOT = 25;
const NODE_GAP = 5;
const WIDEST_GAP = 26;
const SCALE_STEPS = 60;
const DROPS = 900;
const SLOWEST_DROP = 0.05;
const DROP_SPEED_RANGE = 0.03;
const LATER_COLUMNS = [1, 2, 3] as const;

const labelAbove = (column: RiverColumn, height: number): boolean => (column === 1 || column === 2) && height < LABEL_ABOVE_BELOW;

const slotOf = (column: RiverColumn, height: number): number => Math.max(SMALLEST_SLOT, labelAbove(column, height) ? height + LABEL_ABOVE_BELOW : height);

function columnsOf(width: number): RiverColumns {
  const start = Math.min(150, width * 0.1);
  const end = width - Math.min(260, width * 0.178);
  return [
    { left: start, right: start + 10 },
    { left: width * 0.235, right: width * 0.235 + Math.min(205, width * 0.128) },
    { left: width * 0.52, right: width * 0.52 + Math.min(230, width * 0.15) },
    { left: end - 10, right: end },
  ];
}

const branchHeight = (branch: RiverBranch, scale: number): number =>
  Math.max(...LATER_COLUMNS.map((column) => sum(branch.nodes.filter((node) => node.column === column).map((node) => slotOf(column, node.won * scale) + NODE_GAP))));

function scaleOf(branches: readonly RiverBranch[]): number {
  const room = RIVER_HEIGHT - BRANCH_GAP * (branches.length - 1);
  let low = 0;
  let high = RIVER_HEIGHT / Math.max(1, ...branches.map((branch) => branch.won));
  for (let step = 0; step < SCALE_STEPS; step += 1) {
    const middle = (low + high) / 2;
    if (sum(branches.map((branch) => branchHeight(branch, middle))) <= room) low = middle;
    else high = middle;
  }
  return low;
}

function placeNodes(branch: RiverBranch, scale: number, top: number, height: number): Map<string, PlacedNode> {
  const placed = new Map<string, PlacedNode>();
  const centers = new Map<string, number>();
  const pull = (node: RiverNode): number => {
    if (node.column === 1) return -node.won;
    const sources = branch.links.filter((link) => link.to === node.id);
    return sum(sources.map((link) => link.won * centers.get(link.from)!)) / sum(sources.map((link) => link.won));
  };
  for (const node of branch.nodes.filter(({ column }) => column === 0)) {
    placed.set(node.id, { ...node, top: top + (height - node.won * scale) / 2, height: node.won * scale });
  }
  for (const column of LATER_COLUMNS) {
    const ordered = branch.nodes.filter((node) => node.column === column).map((node) => ({ node, pull: pull(node) })).toSorted((a, b) => Number(a.node.rest) - Number(b.node.rest) || a.pull - b.pull);
    const used = sum(ordered.map(({ node }) => slotOf(column, node.won * scale)));
    const gap = ordered.length > 1 ? Math.min(WIDEST_GAP, (height - used) / (ordered.length - 1)) : 0;
    let slotTop = top + (height - used - gap * (ordered.length - 1)) / 2;
    for (const { node } of ordered) {
      const nodeHeight = node.won * scale;
      const slot = slotOf(column, nodeHeight);
      placed.set(node.id, { ...node, height: nodeHeight, top: labelAbove(column, nodeHeight) ? slotTop + slot - nodeHeight - 1 : slotTop + (slot - nodeHeight) / 2 });
      centers.set(node.id, slotTop + slot / 2);
      slotTop += slot + gap;
    }
  }
  return placed;
}

function placeLinks(branch: RiverBranch, scale: number, nodes: ReadonlyMap<string, PlacedNode>): PlacedLink[] {
  const topOf = (id: string) => nodes.get(id)!.top;
  const stack = (end: "from" | "to", other: "from" | "to") => {
    const filled = new Map<string, number>();
    return new Map(branch.links.toSorted((a, b) => topOf(a[end]) - topOf(b[end]) || topOf(a[other]) - topOf(b[other])).map((link) => {
      const offset = filled.get(link[end]) ?? 0;
      filled.set(link[end], offset + link.won * scale);
      return [link.id, topOf(link[end]) + offset];
    }));
  };
  const leaving = stack("from", "to");
  const arriving = stack("to", "from");
  return branch.links.map((link) => ({ ...link, fromTop: leaving.get(link.id)!, toTop: arriving.get(link.id)!, height: link.won * scale }));
}

export function layoutMoneyRiver(branches: readonly RiverBranch[], width: number): RiverLayout {
  const scale = scaleOf(branches);
  const nodes = new Map<string, PlacedNode>();
  const links = new Map<string, PlacedLink>();
  let top = 0;
  for (const branch of branches) {
    const height = branchHeight(branch, scale);
    const placed = placeNodes(branch, scale, top, height);
    for (const [id, node] of placed) nodes.set(id, node);
    for (const link of placeLinks(branch, scale, placed)) links.set(link.id, link);
    top += height + BRANCH_GAP;
  }
  return { width, height: RIVER_HEIGHT, columns: columnsOf(width), nodes, links };
}

export function linksThrough(layout: RiverLayout, nodeId: string): Set<string> {
  const links = [...layout.links.values()];
  const reach = (start: string, near: "from" | "to", far: "from" | "to"): string[] => links.filter((link) => link[near] === start).flatMap((link) => [link.id, ...reach(link[far], near, far)]);
  return new Set([...reach(nodeId, "to", "from"), ...reach(nodeId, "from", "to")]);
}

export function seedRiverDrops(layout: RiverLayout, random: () => number): RiverDrop[] {
  const links = [...layout.links.values()];
  const nodes = [...layout.nodes.values()];
  const total = sum(nodes.filter((node) => node.column === 0).map((node) => node.won));
  const linkAt = (candidates: readonly PlacedLink[], edge: "fromTop" | "toTop", y: number) => candidates.find((link) => y >= link[edge] && y <= link[edge] + link.height);
  return nodes.filter((node) => node.column === 2).flatMap((node) => {
    const arriving = links.filter((link) => link.to === node.id);
    const leaving = links.filter((link) => link.from === node.id);
    const count = Math.max(1, Math.round((node.won / total) * DROPS));
    return Array.from({ length: count }, (_, index) => node.top + ((index + random()) / count) * node.height).flatMap((atFund): RiverDrop[] => {
      const second = linkAt(arriving, "toTop", atFund);
      const third = linkAt(leaving, "fromTop", atFund);
      if (second === undefined || third === undefined) return [];
      const atTheme = second.fromTop + atFund - second.toTop;
      const first = linkAt(links.filter((link) => link.to === second.from), "toTop", atTheme);
      if (first === undefined) return [];
      return [{
        side: node.side,
        links: [first.id, second.id, third.id],
        heights: [first.fromTop + atTheme - first.toTop, atTheme, atFund, third.toTop + atFund - third.fromTop],
        speed: SLOWEST_DROP + random() * DROP_SPEED_RANGE,
        progress: random(),
      }];
    });
  });
}

const between = (from: number, to: number, share: number): number => from + (to - from) * share;

export const eased = (share: number): number => share * share * (3 - 2 * share);

export function mixLayouts(before: RiverLayout, after: RiverLayout, share: number): RiverLayout {
  const nodes = [...after.nodes.values()].map((node): PlacedNode => {
    const was = before.nodes.get(node.id) ?? { top: node.top + node.height / 2, height: 0 };
    return { ...node, top: between(was.top, node.top, share), height: between(was.height, node.height, share) };
  });
  const links = [...after.links.values()].map((link): PlacedLink => {
    const was = before.links.get(link.id) ?? { fromTop: link.fromTop + link.height / 2, toTop: link.toTop + link.height / 2, height: 0 };
    return { ...link, fromTop: between(was.fromTop, link.fromTop, share), toTop: between(was.toTop, link.toTop, share), height: between(was.height, link.height, share) };
  });
  return { ...after, nodes: new Map(nodes.map((node) => [node.id, node])), links: new Map(links.map((link) => [link.id, link])) };
}
