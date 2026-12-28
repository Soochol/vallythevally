export type TextWidth = (text: string) => number;

export interface TileText {
  readonly lines: readonly string[];
  readonly nameSize: number;
  readonly rateSize: number | null;
}

interface SplitName {
  readonly lines: readonly string[];
  readonly width: number;
}

export interface TileTextSizes {
  readonly name: number;
  readonly rate: number;
}

const MIN_NAME_SIZE = 9;
const MIN_NAME_SIZE_WITH_RATE = 10;
const MAX_LINES = 3;
const LINE_HEIGHT = 1.15;
const INSET_X = 7;
const INSET_Y = 3;
const TABULAR_DIGIT_SLACK = 1.04;
const USUAL_RATE = "+00.00%";
const SHORT_NAME_CHARS = 3;
const RATE_SCORE = 2;
const UNBROKEN = /[A-Za-z0-9&.-]/;

export function tileTextSizes(widthPx: number, heightPx: number): TileTextSizes {
  if (widthPx >= 200 && heightPx >= 110) return { name: 20, rate: 17 };
  if (widthPx >= 120 && heightPx >= 70) return { name: 17, rate: 15 };
  if (widthPx >= 84 && heightPx >= 60) return { name: 14, rate: 13 };
  return { name: 13, rate: 12 };
}

export function rateSlotOf(rateText: string): string {
  return rateText.length > USUAL_RATE.length ? rateText.replace(/\d/g, "0") : USUAL_RATE;
}

function breakPoints(name: string): number[] {
  const points: number[] = [];
  for (let i = 1; i < name.length; i += 1) {
    if (!(UNBROKEN.test(name[i - 1]!) && UNBROKEN.test(name[i]!))) points.push(i);
  }
  return points;
}

function narrowestSplit(name: string, count: number, widthOf: TextWidth): SplitName | null {
  if (count === 1) return { lines: [name], width: widthOf(name) };
  let best: SplitName | null = null;
  for (const point of breakPoints(name)) {
    const head = name.slice(0, point).trim();
    const rest = name.slice(point).trim();
    if (!head || !rest) continue;
    const tail = narrowestSplit(rest, count - 1, widthOf);
    if (tail === null) continue;
    const width = Math.max(widthOf(head), tail.width);
    if (best === null || width < best.width) best = { lines: [head, ...tail.lines], width };
  }
  return best;
}

const splitsByMeasure = new WeakMap<TextWidth, Map<string, readonly SplitName[]>>();

function splitsOf(name: string, widthOf: TextWidth): readonly SplitName[] {
  const known = splitsByMeasure.get(widthOf) ?? new Map<string, readonly SplitName[]>();
  splitsByMeasure.set(widthOf, known);
  const found = known.get(name);
  if (found) return found;
  const splits: SplitName[] = [];
  for (let count = 1; count <= MAX_LINES; count += 1) {
    const split = narrowestSplit(name, count, widthOf);
    if (split) splits.push(split);
  }
  known.set(name, splits);
  return splits;
}

export function fitTileText(name: string, rateSlot: string, widthPx: number, heightPx: number, sizes: TileTextSizes, widthOf: TextWidth): TileText | null {
  const roomW = widthPx - INSET_X;
  const roomH = heightPx - INSET_Y;
  if (roomW <= 0 || roomH < MIN_NAME_SIZE * LINE_HEIGHT) return null;
  const splits = splitsOf(name, widthOf);
  const rateWidth = widthOf(rateSlot) * TABULAR_DIGIT_SLACK;
  const linePenalty = name.length <= SHORT_NAME_CHARS ? 3 : 1.5;
  let best: TileText | null = null;
  let bestScore = -Infinity;
  for (let nameSize = sizes.name; nameSize >= MIN_NAME_SIZE; nameSize -= 1) {
    for (const split of splits) {
      const nameHeight = split.lines.length * nameSize * LINE_HEIGHT;
      if (split.width * nameSize > roomW || nameHeight > roomH) continue;
      const rateSize = Math.min(sizes.rate, nameSize);
      const showsRate = nameSize >= MIN_NAME_SIZE_WITH_RATE && rateWidth * rateSize <= roomW && nameHeight + rateSize * LINE_HEIGHT <= roomH;
      const score = nameSize - linePenalty * (split.lines.length - 1) + (showsRate ? RATE_SCORE : 0);
      if (score <= bestScore) continue;
      bestScore = score;
      best = { lines: split.lines, nameSize, rateSize: showsRate ? rateSize : null };
    }
  }
  return best;
}
