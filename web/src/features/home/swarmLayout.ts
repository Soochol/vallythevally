import { MINUS } from "../../lib/format";
import type { HomeStock } from "./homeStocks";

const LIMIT_RATE = 30;
const LIMIT_SLACK_RATE = 0.5;
const AXIS_POWER = 0.6;
const SIDE_ROOM_PX = 62;
const NARROW_SIDE_ROOM_PX = 26;
const BEYOND_ROOM_PX = 130;
const NARROW_BEYOND_ROOM_PX = 62;
export const NARROW_WIDTH_PX = 700;
const CELL_PX = 24;
const DOT_GAP_PX = 1.2;
const MIN_RADIUS_PX = 1.5;
const MIN_RADIUS_SHARE = 1 / 40;
const SHRINK = 0.93;
const MAX_SHRINKS = 26;
const MAX_RADIUS_WIDTH_SHARE = 0.075;
const MAX_RADIUS_ROOM_SHARE = 0.62;
const OVERLAP_SLACK_PX = 0.01;

export function rateOffset(rate: number): number {
  const share = Math.min(Math.abs(rate), LIMIT_RATE) / LIMIT_RATE;
  return Math.sign(rate) * share ** AXIS_POWER;
}

export const isBeyondLimit = (rate: number): boolean => Math.abs(rate) > LIMIT_RATE + LIMIT_SLACK_RATE;

export interface SwarmAxis {
  readonly centerX: number;
  readonly halfWidth: number;
  readonly beyondUpX: number | null;
  readonly beyondDownX: number | null;
}

export function swarmAxis(rates: readonly number[], width: number): SwarmAxis {
  const narrow = width < NARROW_WIDTH_PX;
  const side = narrow ? NARROW_SIDE_ROOM_PX : SIDE_ROOM_PX;
  const beyondRoom = narrow ? NARROW_BEYOND_ROOM_PX : BEYOND_ROOM_PX;
  const up = rates.some((rate) => rate > 0 && isBeyondLimit(rate));
  const down = rates.some((rate) => rate < 0 && isBeyondLimit(rate));
  const left = side + (down ? beyondRoom : 0);
  const right = width - side - (up ? beyondRoom : 0);
  return {
    centerX: (left + right) / 2,
    halfWidth: (right - left) / 2,
    beyondUpX: up ? width - side : null,
    beyondDownX: down ? side : null,
  };
}

export function rateX(axis: SwarmAxis, rate: number): number {
  const beyondX = rate > 0 ? axis.beyondUpX : axis.beyondDownX;
  return isBeyondLimit(rate) && beyondX !== null ? beyondX : axis.centerX + rateOffset(rate) * axis.halfWidth;
}

export function rateTickLabel(rate: number): string {
  if (rate <= -LIMIT_RATE) return "하한가";
  if (rate >= LIMIT_RATE) return "상한가";
  if (rate === 0) return "0%";
  return `${rate > 0 ? "+" : MINUS}${Math.abs(rate)}%`;
}

export const WIDE_TICKS: readonly number[] = [-30, -20, -10, -5, -3, -1, 0, 1, 3, 5, 10, 20, 30];
export const NARROW_TICKS: readonly number[] = [-30, -5, 0, 5, 30];

export interface SwarmNode {
  readonly stock: HomeStock;
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

export interface SwarmFrame {
  readonly axis: SwarmAxis;
  readonly width: number;
  readonly room: number;
}

interface PackedSwarm {
  readonly nodes: readonly SwarmNode[];
  readonly extent: number;
}

interface Neighbor {
  readonly y: number;
  readonly clearance: number;
}

function nearestFreeY(neighbors: readonly Neighbor[]): number {
  const candidates = [0, ...neighbors.flatMap((near) => [near.y + near.clearance, near.y - near.clearance])].sort(
    (a, b) => Math.abs(a) - Math.abs(b),
  );
  const isFree = (y: number) => neighbors.every((near) => Math.abs(near.y - y) >= near.clearance - OVERLAP_SLACK_PX);
  return candidates.find(isFree) ?? candidates[candidates.length - 1]!;
}

function packSwarm(stocks: readonly HomeStock[], frame: SwarmFrame, largestRadius: number): PackedSwarm {
  const largestAmount = stocks[0]?.amountWon ?? 1;
  const cells = new Map<number, SwarmNode[]>();
  const nodes: SwarmNode[] = [];
  let extent = 0;
  let widest = 0;
  for (const stock of stocks) {
    const r = Math.max(largestRadius * MIN_RADIUS_SHARE, MIN_RADIUS_PX, largestRadius * Math.sqrt(stock.amountWon / largestAmount));
    const x = rateX(frame.axis, stock.rate);
    const reach = r + widest + DOT_GAP_PX;
    const neighbors: Neighbor[] = [];
    for (let cell = Math.floor((x - reach) / CELL_PX); cell <= Math.floor((x + reach) / CELL_PX); cell += 1) {
      for (const node of cells.get(cell) ?? []) {
        const distance = node.r + r + DOT_GAP_PX;
        const dx = node.x - x;
        if (Math.abs(dx) < distance) neighbors.push({ y: node.y, clearance: Math.sqrt(distance * distance - dx * dx) });
      }
    }
    const node: SwarmNode = { stock, x, y: nearestFreeY(neighbors), r };
    nodes.push(node);
    widest = Math.max(widest, r);
    extent = Math.max(extent, Math.abs(node.y) + r);
    const home = Math.floor(x / CELL_PX);
    const bucket = cells.get(home);
    if (bucket === undefined) cells.set(home, [node]);
    else bucket.push(node);
  }
  return { nodes, extent };
}

export function layoutSwarm(stocks: readonly HomeStock[], frame: SwarmFrame): readonly SwarmNode[] {
  if (stocks.length === 0 || frame.room <= 0 || frame.axis.halfWidth <= 0) return [];
  let largestRadius = Math.min(frame.width * MAX_RADIUS_WIDTH_SHARE, frame.room * MAX_RADIUS_ROOM_SHARE);
  let packed = packSwarm(stocks, frame, largestRadius);
  for (let shrink = 0; shrink < MAX_SHRINKS && packed.extent > frame.room; shrink += 1) {
    largestRadius *= SHRINK;
    packed = packSwarm(stocks, frame, largestRadius);
  }
  return packed.nodes;
}

export function nearestNode<Node extends SwarmNode>(nodes: readonly Node[], x: number, y: number, slack: number): Node | null {
  let best: Node | null = null;
  let bestDistance = slack;
  for (const node of nodes) {
    const distance = Math.hypot(node.x - x, node.y - y) - node.r;
    if (distance < bestDistance) {
      best = node;
      bestDistance = distance;
    }
  }
  return best;
}
