import type { RiverSide } from "./moneyRiver";
import { eased, type PlacedLink, type RiverDrop, type RiverLayout } from "./riverLayout";

export interface MoneyInks {
  readonly side: Readonly<Record<RiverSide, string>>;
  readonly page: string;
  readonly drop: string;
}

const THINNEST_LINK = 0.7;
const THIN_LINK_ALPHA = 0.45;
const DIMMED_LINK = 0.18;
const DIMMED_NODE = 0.25;
const DIMMED_DROP = 0.06;
const LIT_DROP = 0.5;
const LINK_STRENGTH = 90;
const LINK_FADE = 17;
const USUAL_STRENGTH = 0.5;
const NODE_STRENGTH = [100, 76, 60, 100] as const;
const THINNEST_NODE = 1.5;
const NODE_RADIUS = 4;
const DROP_TAIL = 0.007;
const DROP_WIDTH = 1.5;
const DROP_MARGIN = 4;
const CURVE_STEPS = 200;

const CURVE: readonly (readonly [x: number, y: number])[] = Array.from({ length: CURVE_STEPS + 1 }, (_, step) => {
  const share = step / CURVE_STEPS;
  return [1.5 * share * (1 - share) + share ** 3, eased(share)];
});

function curveAt(x: number): number {
  let low = 0;
  let high = CURVE_STEPS;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (CURVE[middle]![0] < x) low = middle;
    else high = middle;
  }
  const [fromX, fromY] = CURVE[low]!;
  const [toX, toY] = CURVE[high]!;
  return fromY + ((toY - fromY) * (x - fromX)) / (toX - fromX);
}

export function readMoneyInks(element: Element): MoneyInks {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return { side: { in: token("--tile-up"), out: token("--tile-down") }, page: token("--page-bg"), drop: token("--river-drop") };
}

const inkOf = (inks: MoneyInks, side: RiverSide, strength: number): string => `color-mix(in srgb, ${inks.side[side]} ${strength}%, ${inks.page})`;

function traceLink(context: CanvasRenderingContext2D, link: PlacedLink, from: number, to: number): void {
  const middle = (from + to) / 2;
  const height = Math.max(THINNEST_LINK, link.height);
  context.beginPath();
  context.moveTo(from, link.fromTop);
  context.bezierCurveTo(middle, link.fromTop, middle, link.toTop, to, link.toTop);
  context.lineTo(to, link.toTop + height);
  context.bezierCurveTo(middle, link.toTop + height, middle, link.fromTop + height, from, link.fromTop + height);
  context.closePath();
}

export function paintStreams(context: CanvasRenderingContext2D, layout: RiverLayout, busy: ReadonlySet<string> | null, lit: ReadonlySet<string> | null, litNodes: ReadonlySet<string> | null, inks: MoneyInks): void {
  context.clearRect(0, 0, layout.width, layout.height);
  const boldness = (id: string) => (busy === null || busy.has(id) ? 1 : USUAL_STRENGTH);
  for (const link of layout.links.values()) {
    const from = layout.columns[link.column].right;
    const to = layout.columns[link.column + 1]!.left;
    const strength = (LINK_STRENGTH - LINK_FADE * link.column) * boldness(link.column === 2 ? link.from : link.to);
    const gradient = context.createLinearGradient(from, 0, to, 0);
    gradient.addColorStop(0, inkOf(inks, link.side, strength));
    gradient.addColorStop(1, inkOf(inks, link.side, strength - LINK_FADE));
    context.globalAlpha = (lit === null || lit.has(link.id) ? 1 : DIMMED_LINK) * (link.height < THINNEST_LINK ? THIN_LINK_ALPHA : 1);
    context.fillStyle = gradient;
    traceLink(context, link, from, to);
    context.fill();
  }
  for (const node of layout.nodes.values()) {
    const { left, right } = layout.columns[node.column];
    context.globalAlpha = litNodes === null || litNodes.has(node.id) ? 1 : DIMMED_NODE;
    context.fillStyle = inkOf(inks, node.side, NODE_STRENGTH[node.column] * (node.column === 1 || node.column === 2 ? boldness(node.id) : 1));
    context.beginPath();
    context.roundRect(left, node.top, right - left, Math.max(THINNEST_NODE, node.height), Math.min(NODE_RADIUS, node.height / 2));
    context.fill();
  }
  context.globalAlpha = 1;
}

function dropAt({ columns }: RiverLayout, drop: RiverDrop, progress: number): { x: number; y: number; onLink: boolean } {
  const start = columns[0].right;
  const x = start + (columns[3].left - start) * (drop.side === "in" ? progress : 1 - progress);
  const section = x < columns[1].left ? 0 : x < columns[2].left ? 1 : 2;
  const from = columns[section].right;
  const to = columns[section + 1]!.left;
  const share = Math.max(0, Math.min(1, (x - from) / (to - from)));
  const fromY = drop.heights[section];
  return { x, y: fromY + (drop.heights[section + 1]! - fromY) * curveAt(share), onLink: x > from + DROP_MARGIN && x < to - DROP_MARGIN };
}

export function paintDrops(context: CanvasRenderingContext2D, layout: RiverLayout, drops: readonly RiverDrop[], lit: ReadonlySet<string> | null, inks: MoneyInks): void {
  context.clearRect(0, 0, layout.width, layout.height);
  const bright = new Path2D();
  const dimmed = new Path2D();
  for (const drop of drops) {
    const head = dropAt(layout, drop, drop.progress);
    if (!head.onLink) continue;
    const tail = dropAt(layout, drop, Math.max(0, drop.progress - DROP_TAIL));
    const path = lit === null || drop.links.every((id) => lit.has(id)) ? bright : dimmed;
    path.moveTo(tail.x, tail.y);
    path.lineTo(head.x, head.y);
  }
  context.lineCap = "round";
  context.lineWidth = DROP_WIDTH;
  context.strokeStyle = inks.drop;
  context.globalAlpha = DIMMED_DROP;
  context.stroke(dimmed);
  context.globalAlpha = LIT_DROP;
  context.stroke(bright);
  context.globalAlpha = 1;
}

export function flowDrops(drops: readonly RiverDrop[], seconds: number): void {
  for (const drop of drops) drop.progress = (drop.progress + drop.speed * seconds) % 1;
}
