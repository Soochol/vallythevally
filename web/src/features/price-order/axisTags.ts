import type { OrderSide } from "../../api/generated/OrderSide";

export const AXIS_TAG_PX = 18;
const MOST_SPREAD = 6;

export interface AxisLine {
  readonly id: string;
  readonly side: OrderSide;
  readonly y: number;
}

export interface AxisObstacle {
  readonly y: number;
  readonly height: number;
}

export interface AxisTag {
  readonly side: OrderSide;
  readonly ids: readonly string[];
  readonly y: number;
}

export interface AxisSpace {
  readonly height: number;
  readonly last: AxisObstacle | null;
  readonly others: readonly AxisObstacle[];
}

interface Span {
  readonly top: number;
  readonly bottom: number;
}

const sideRank = (side: OrderSide): number => (side === "sell" ? 0 : 1);
const middle = ({ top, bottom }: Span): number => (top + bottom) / 2;

function blockedSpans({ height, last, others }: AxisSpace): Span[] {
  const spans: Span[] = [];
  const obstacles = [...(last === null ? [] : [last]), ...others].map(({ y, height: size }): Span => ({ top: y - size / 2, bottom: y + size / 2 }));
  for (const span of obstacles.sort((a, b) => a.top - b.top)) {
    const before = spans.at(-1);
    if (before !== undefined && span.top - before.bottom < AXIS_TAG_PX) spans[spans.length - 1] = { top: before.top, bottom: Math.max(before.bottom, span.bottom) };
    else spans.push(span);
  }
  return spans.filter((span) => span.bottom > 0 && span.top < height);
}

function freeSpans(blocked: readonly Span[], height: number): Span[] {
  const edges = [0, ...blocked.flatMap(({ top, bottom }) => [top, bottom]), height];
  return Array.from({ length: edges.length / 2 }, (_, i) => ({ top: edges[i * 2]!, bottom: edges[i * 2 + 1]! })).filter(({ top, bottom }) => bottom - top >= AXIS_TAG_PX);
}

function spanFor(line: AxisLine, free: readonly Span[], blocked: readonly Span[], last: AxisObstacle | null): Span | null {
  const over = blocked.find(({ top, bottom }) => line.y > top - AXIS_TAG_PX / 2 && line.y < bottom + AXIS_TAG_PX / 2);
  const pivot = over === undefined ? null : last !== null && last.y >= over.top && last.y <= over.bottom ? last.y : middle(over);
  const upward = pivot !== null && (line.y < pivot || (line.y === pivot && line.side === "sell"));
  const away = ({ top, bottom }: Span): number => Math.max(top - line.y, line.y - bottom, 0);
  const wrongWay = (span: Span): boolean => pivot !== null && middle(span) < pivot !== upward;
  return [...free].sort((a, b) => Number(wrongWay(a)) - Number(wrongWay(b)) || away(a) - away(b))[0] ?? null;
}

const joined = (tags: readonly AxisTag[]): AxisTag[] =>
  (["sell", "buy"] as const)
    .flatMap((side) => {
      const members = tags.filter((tag) => tag.side === side);
      return members.length === 0 ? [] : [{ side, ids: members.flatMap(({ ids }) => ids), y: members.reduce((sum, { y }) => sum + y, 0) / members.length }];
    })
    .sort((a, b) => a.y - b.y || sideRank(a.side) - sideRank(b.side));

function clusters(tags: readonly AxisTag[], { top, bottom }: Span): AxisTag[][] {
  const blocks: { offset: number; tags: AxisTag[] }[] = [];
  tags.forEach((tag, i) => {
    let block = { offset: tag.y - i * AXIS_TAG_PX, tags: [tag] };
    for (let before = blocks.at(-1); before !== undefined && before.offset >= block.offset; before = blocks.at(-1)) {
      blocks.pop();
      const count = before.tags.length + block.tags.length;
      block = { offset: (before.offset * before.tags.length + block.offset * block.tags.length) / count, tags: [...before.tags, ...block.tags] };
    }
    blocks.push(block);
  });
  const lowest = top + AXIS_TAG_PX / 2;
  const highest = Math.max(lowest, bottom - AXIS_TAG_PX / 2 - (tags.length - 1) * AXIS_TAG_PX);
  const placed = new Map<number, AxisTag[]>();
  let index = 0;
  for (const block of blocks) {
    const offset = Math.min(highest, Math.max(lowest, Math.round(block.offset)));
    const cluster = placed.get(offset) ?? [];
    for (const tag of block.tags) cluster.push({ ...tag, y: offset + index++ * AXIS_TAG_PX });
    placed.set(offset, cluster);
  }
  return [...placed.values()];
}

function placeIn(span: Span, tags: readonly AxisTag[]): AxisTag[] {
  const fitting = tags.length * AXIS_TAG_PX > span.bottom - span.top ? joined(tags) : tags;
  const spread = clusters(fitting, span);
  if (spread.every((cluster) => cluster.length <= MOST_SPREAD)) return spread.flat();
  const original = new Map(fitting.map((tag) => [tag.ids[0], tag]));
  const calmer = spread.flatMap((cluster) => {
    const tagsHere = cluster.map((tag) => original.get(tag.ids[0]) ?? tag);
    return cluster.length > MOST_SPREAD ? joined(tagsHere) : tagsHere;
  });
  return clusters(calmer, span).flat();
}

export function axisTags(lines: readonly AxisLine[], space: AxisSpace): AxisTag[] {
  const blocked = blockedSpans(space);
  const free = freeSpans(blocked, space.height);
  const bySpan = new Map<Span | null, AxisTag[]>();
  for (const line of [...lines].sort((a, b) => a.y - b.y || sideRank(a.side) - sideRank(b.side))) {
    const span = spanFor(line, free, blocked, space.last);
    bySpan.set(span, [...(bySpan.get(span) ?? []), { side: line.side, ids: [line.id], y: line.y }]);
  }
  for (const [span, tags] of [...bySpan]) {
    if (span === null || span.bottom - span.top >= AXIS_TAG_PX * 2 || tags.every(({ side }) => side === tags[0]!.side)) continue;
    const roomy = free.filter((other) => other.bottom - other.top >= AXIS_TAG_PX * 2).sort((a, b) => Math.abs(middle(a) - middle(span)) - Math.abs(middle(b) - middle(span)))[0];
    if (roomy === undefined) continue;
    const leaving = middle(roomy) > middle(span) ? tags.at(-1)!.side : tags[0]!.side;
    bySpan.set(span, tags.filter(({ side }) => side !== leaving));
    bySpan.set(roomy, [...(bySpan.get(roomy) ?? []), ...tags.filter(({ side }) => side === leaving)].sort((a, b) => a.y - b.y || sideRank(a.side) - sideRank(b.side)));
  }
  return [...bySpan].flatMap(([span, tags]) => (span === null ? tags : placeIn(span, tags))).sort((a, b) => a.y - b.y);
}
