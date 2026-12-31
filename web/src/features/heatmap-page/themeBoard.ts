import { fitTileText, type TextWidth } from "../../lib/heat/tileFit";
import type { SnapshotRow } from "./arrange";
import type { SizeMode } from "./settings";
import type { TileRect } from "./treemap";

export const BOARD_GAP = 6;
export const BLOOM_HEAD_HEIGHT = 38;
export const BLOOM_PAD = 5;
const MOVER_LINE_HEIGHT = 20;

const DIVIDER_HEIGHT = 34;
const USUAL_CELL_WIDTH = 138;
const USUAL_CELL_HEIGHT = 104;
const NARROWEST_USUAL_WIDTH = 112;
const LOWEST_ROW_HEIGHT = 72;
const EMPTIER_ROW_GROWTH = 0.5;
const LOWER_ROW_SHRINK = 0.32;
const SIDE_HEIGHT_BONUS = 0.04;
const MIN_SIDE_SHARE = 0.2;
const BLOOM_MIN = { w: 320, h: 216 };
const BLOOM_AREA_PER_STOCK = 5_000;
const BLOOM_RATIO = 1.45;
const BLOOM_MAX_SHARE = 0.6;
const MAX_MOVERS = 4;
const MOVER_FONT_SIZE = 13;
const MOVER_MAX_WIDTH = 230;
const MOVER_GAP = 6;
const STRIP_ROOM = 34;
const STRIP_LEAST_ROOM = 6;
const RATE_LINE_HEIGHT = 1.3;
const HEAVY_TEXT_SLACK = 1.05;
const TILE_TEXT_INSET = 7;

const WIDTH_RULE: Record<SizeMode, { readonly power: number; readonly least: number; readonly most: number }> = {
  even: { power: 0.35, least: 0.72, most: 1.6 },
  traded: { power: 0.6, least: 0.6, most: 2.4 },
  equal: { power: 0, least: 1, most: 1 },
};

const TIERS = [
  { above: 150, name: 22, rate: 32 },
  { above: 112, name: 18, rate: 23 },
  { above: 0, name: 15, rate: 17 },
] as const;

export interface BoardTheme {
  readonly id: string;
  readonly rate: number | null;
  readonly tradedMillionWon: number;
}

export interface BoardDivider {
  readonly y: number;
  readonly h: number;
}

export interface ThemeBoardLayout {
  readonly cells: readonly TileRect[];
  readonly divider: BoardDivider | null;
}

export interface CellText {
  readonly pad: number;
  readonly nameLines: readonly string[];
  readonly nameSize: number;
  readonly rateSize: number;
  readonly moverRoom: number;
  readonly moverWidth: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const heldRate = (theme: BoardTheme) => theme.rate ?? 0;

function fewestRows(themeCount: number, width: number): number {
  return Math.ceil(themeCount / Math.max(1, Math.floor(width / NARROWEST_USUAL_WIDTH)));
}

export function boardMinHeight(rates: readonly (number | null)[], width: number): number {
  if (width <= 0) return 0;
  const below = rates.filter((rate) => (rate ?? 0) < 0).length;
  const above = rates.length - below;
  return (fewestRows(above, width) + fewestRows(below, width)) * LOWEST_ROW_HEIGHT + (above > 0 && below > 0 ? DIVIDER_HEIGHT : 0) - BOARD_GAP;
}

function rowHeights(count: number, height: number): number[] {
  const shares = Array.from({ length: count }, (_, index) => 1 / (1 + LOWER_ROW_SHRINK * index));
  const total = sum(shares);
  const spare = height - count * LOWEST_ROW_HEIGHT;
  const tight = spare >= 0 && (height * shares.at(-1)!) / total < LOWEST_ROW_HEIGHT;
  return shares.map((share) => (tight ? LOWEST_ROW_HEIGHT + (spare * share) / total : (height * share) / total));
}

function cellWidths(themes: readonly BoardTheme[], size: SizeMode, width: number): number[] {
  const rule = WIDTH_RULE[size];
  const weights = themes.map((theme) => Math.max(theme.tradedMillionWon, 1) ** rule.power);
  const mean = sum(weights) / weights.length;
  const held = weights.map((weight) => clamp(weight, mean * rule.least, mean * rule.most));
  const total = sum(held);
  return held.map((weight) => (weight / total) * width);
}

function placeSide(farthestFirst: readonly BoardTheme[], size: SizeMode, width: number, top: number, height: number): { themes: BoardTheme[]; y: number; h: number; widths: number[] }[] {
  const wanted = Math.ceil(farthestFirst.length / (width / USUAL_CELL_WIDTH));
  const least = fewestRows(farthestFirst.length, width);
  const count = clamp(wanted, least, Math.max(least, Math.floor(height / USUAL_CELL_HEIGHT)));
  const shares = Array.from({ length: count }, (_, index) => 1 + EMPTIER_ROW_GROWTH * index);
  const heights = rowHeights(count, height);
  const shareTotal = sum(shares);
  const rows = [];
  let taken = 0;
  let reached = 0;
  let y = top;
  for (let index = 0; index < count; index += 1) {
    reached += shares[index]!;
    const left = count - index - 1;
    const end = clamp(Math.round((farthestFirst.length * reached) / shareTotal), taken + 1, farthestFirst.length - left);
    const themes = farthestFirst.slice(taken, end);
    const h = heights[index]!;
    rows.push({ themes, y, h, widths: cellWidths(themes, size, width) });
    taken = end;
    y += h;
  }
  return rows;
}

export function layoutThemeBoard(themes: readonly BoardTheme[], size: SizeMode, width: number, height: number): ThemeBoardLayout {
  if (themes.length === 0 || width <= 0 || height <= 0) return { cells: [], divider: null };
  const byRate = [...themes].sort((a, b) => heldRate(b) - heldRate(a) || Number(a.rate === null) - Number(b.rate === null));
  const above = byRate.filter((theme) => heldRate(theme) >= 0);
  const below = byRate.filter((theme) => heldRate(theme) < 0);
  const divided = above.length > 0 && below.length > 0;
  const free = height + BOARD_GAP - (divided ? DIVIDER_HEIGHT : 0);
  const leastHeight = (side: readonly BoardTheme[]) => fewestRows(side.length, width + BOARD_GAP) * LOWEST_ROW_HEIGHT;
  const sharedHeight = free * clamp(above.length / themes.length + SIDE_HEIGHT_BONUS, MIN_SIDE_SHARE, 1 - MIN_SIDE_SHARE);
  const aboveHeight = divided ? Math.max(leastHeight(above), Math.min(sharedHeight, free - leastHeight(below))) : above.length > 0 ? free : 0;
  const cells: TileRect[] = [];
  const put = (row: { themes: BoardTheme[]; h: number; widths: number[] }, y: number, reversed: boolean) => {
    const order = row.themes.map((theme, index) => ({ theme, w: row.widths[index]! }));
    if (reversed) order.reverse();
    let x = 0;
    for (const { theme, w } of order) {
      cells.push({ key: theme.id, x, y, w: w - BOARD_GAP, h: row.h - BOARD_GAP });
      x += w;
    }
  };
  if (above.length > 0) for (const row of placeSide(above, size, width + BOARD_GAP, 0, aboveHeight)) put(row, row.y, false);
  if (below.length > 0) {
    const bottom = free + (divided ? DIVIDER_HEIGHT : 0);
    const rows = placeSide([...below].reverse(), size, width + BOARD_GAP, 0, free - aboveHeight);
    for (const row of [...rows].reverse()) put(row, bottom - row.y - row.h, true);
  }
  return { cells, divider: divided ? { y: aboveHeight - BOARD_GAP, h: DIVIDER_HEIGHT + BOARD_GAP } : null };
}

export function bloomRect(home: TileRect, stockCount: number, width: number, height: number): TileRect {
  const wide = Math.sqrt(stockCount * BLOOM_AREA_PER_STOCK * BLOOM_RATIO);
  const w = Math.min(width, Math.max(home.w, BLOOM_MIN.w, Math.min(wide, width * BLOOM_MAX_SHARE)));
  const h = Math.min(height, Math.max(home.h, BLOOM_MIN.h, Math.min(wide / BLOOM_RATIO + BLOOM_HEAD_HEIGHT, height * BLOOM_MAX_SHARE)));
  return {
    key: home.key,
    w,
    h,
    x: clamp(home.x + home.w / 2 - w / 2, 0, width - w),
    y: clamp(home.y + home.h / 2 - h / 2, 0, height - h),
  };
}

export function fitCellText(name: string, rateSlot: string, width: number, height: number, widthOf: TextWidth): CellText {
  const pad = width < 96 || height < 84 ? 8 : 12;
  const room = width - pad * 2;
  const tier = TIERS.find(({ above }) => height > above) ?? TIERS[2];
  const rateSize = Math.floor(Math.min(tier.rate, room / (widthOf(rateSlot) * HEAVY_TEXT_SLACK)));
  const nameRoom = height - pad * 2 - rateSize * RATE_LINE_HEIGHT - STRIP_LEAST_ROOM;
  const fitted = fitTileText(name, "", room / HEAVY_TEXT_SLACK + TILE_TEXT_INSET, nameRoom, { name: tier.name, rate: 0 }, widthOf);
  const nameLines = fitted?.lines ?? [name];
  const nameSize = fitted?.nameSize ?? 10;
  const used = pad + nameLines.length * nameSize * 1.2 + rateSize * RATE_LINE_HEIGHT;
  return {
    pad,
    nameLines,
    nameSize,
    rateSize,
    moverRoom: clamp(Math.floor((height - used - STRIP_ROOM) / MOVER_LINE_HEIGHT), 0, MAX_MOVERS),
    moverWidth: Math.min(room, MOVER_MAX_WIDTH),
  };
}

export function moversOf(rows: readonly SnapshotRow[], themeRate: number | null): SnapshotRow[] {
  const sign = (themeRate ?? 0) < 0 ? -1 : 1;
  return rows
    .filter((row) => (row.changeRate ?? 0) * sign > 0)
    .sort((a, b) => (b.changeRate! - a.changeRate!) * sign)
    .slice(0, MAX_MOVERS);
}

export function fittingMovers(movers: readonly SnapshotRow[], text: CellText, rateSlot: string, widthOf: TextWidth): SnapshotRow[] {
  const nameRoom = text.moverWidth - widthOf(rateSlot) * MOVER_FONT_SIZE - MOVER_GAP;
  const shown = movers.slice(0, text.moverRoom);
  const tooLong = shown.findIndex((row) => widthOf(row.name) * MOVER_FONT_SIZE > nameRoom);
  return tooLong === -1 ? shown : shown.slice(0, tooLong);
}

export interface StripPiece {
  readonly code: string;
  readonly rate: number;
  readonly share: number;
}

export function stripOf(rows: readonly SnapshotRow[]): StripPiece[] {
  const rated = rows.filter((row) => row.changeRate !== null).sort((a, b) => b.changeRate! - a.changeRate!);
  const weights = rated.map((row) => Math.sqrt(Math.max(row.tradedMillionWon ?? 0, 1)));
  const total = sum(weights);
  return rated.map((row, index) => ({ code: row.code, rate: row.changeRate!, share: weights[index]! / total }));
}
