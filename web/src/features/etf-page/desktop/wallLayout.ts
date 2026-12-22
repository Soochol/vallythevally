import { type MoveSide, netFunds, type StockMoves } from "./stockMoves";

const COLUMN_PITCH = 44;
const MIN_COLUMNS = 8;
const MAX_COLUMNS = 36;
const COLUMNS_WITH_MIXED_GROUP = 14;
const MIXED_SHARE = 0.17;
const MIN_MIXED_COLUMNS = 4;
const MIN_FUNDS_ON_BOTH_SIDES = 2;
const MAX_MIXED_NET = 2;
const MAX_COLUMN_WIDTH = 120;
const MAX_BLOCK_WIDTH = 42;
const MAX_BLOCK_HEIGHT = 23;
const MIN_BLOCK_HEIGHT = 4;
const STACK_ROOM = 430;
const NAME_ROOM = 66;
const GROUP_GAP = 28;
const LOGO_BAND = 36;
const LOGO_GAP = 6;
const NOTES_GAP = 26;

export interface WallGroups {
  readonly bought: readonly StockMoves[];
  readonly mixed: readonly StockMoves[];
  readonly sold: readonly StockMoves[];
}

export function wallGroups(stocks: readonly StockMoves[], count: number): WallGroups {
  const used = new Set<string>();
  const take = (candidates: readonly StockMoves[], limit: number): StockMoves[] => {
    const taken = candidates.filter((stock) => !used.has(stock.code)).slice(0, limit);
    for (const stock of taken) used.add(stock.code);
    return taken;
  };
  const bothSides = (stock: StockMoves) => Math.min(stock.bought.length, stock.sold.length);
  const mixedCount = count < COLUMNS_WITH_MIXED_GROUP ? 0 : Math.max(MIN_MIXED_COLUMNS, Math.round(count * MIXED_SHARE));
  const sideCount = (count - mixedCount) / 2;
  const contested = take(
    stocks
      .filter((stock) => bothSides(stock) >= MIN_FUNDS_ON_BOTH_SIDES && Math.abs(netFunds(stock)) <= MAX_MIXED_NET)
      .toSorted((a, b) => bothSides(b) - bothSides(a) || b.bought.length + b.sold.length - a.bought.length - a.sold.length),
    mixedCount,
  );
  const bought = take(
    stocks.filter((stock) => netFunds(stock) > 0).toSorted((a, b) => b.bought.length - a.bought.length || netFunds(b) - netFunds(a)),
    Math.ceil(sideCount),
  ).toSorted((a, b) => netFunds(b) - netFunds(a) || b.bought.length - a.bought.length);
  const sold = take(
    stocks.filter((stock) => netFunds(stock) < 0).toSorted((a, b) => b.sold.length - a.sold.length || netFunds(a) - netFunds(b)),
    Math.floor(sideCount),
  ).toSorted((a, b) => netFunds(b) - netFunds(a) || a.sold.length - b.sold.length);
  const evenlySplit = take(stocks.filter((stock) => netFunds(stock) === 0), count - used.size);
  const mixed = [...contested, ...evenlySplit].toSorted((a, b) => netFunds(b) - netFunds(a));
  return { bought, mixed, sold };
}

export interface WallColumn {
  readonly stock: StockMoves;
  readonly left: number;
  readonly nameSide: MoveSide;
  readonly boughtTop: number;
  readonly soldBottom: number;
}

export interface WallLayout {
  readonly columns: readonly WallColumn[];
  readonly columnWidth: number;
  readonly blockWidth: number;
  readonly blockHeight: number;
  readonly logoTop: number;
  readonly soldTop: number;
  readonly height: number;
  readonly emptyBelow: { readonly top: number; readonly width: number; readonly height: number };
  readonly emptyAbove: { readonly height: number };
}

export function wallColumnCount(width: number): number {
  const fitting = Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, Math.floor((width - GROUP_GAP * 2) / COLUMN_PITCH)));
  return fitting - (fitting % 2);
}

const deepest = (stocks: readonly StockMoves[], side: MoveSide): number => Math.max(0, ...stocks.map((stock) => stock[side].length));

export function layoutWall(stocks: readonly StockMoves[], width: number): WallLayout | null {
  if (width <= 0) return null;
  const groups = wallGroups(stocks, wallColumnCount(width));
  const shown = [groups.bought, groups.mixed, groups.sold].filter((group) => group.length > 0);
  const all = shown.flat();
  if (all.length === 0) return null;
  const columnWidth = Math.min(MAX_COLUMN_WIDTH, (width - GROUP_GAP * (shown.length - 1)) / all.length);
  const tallest = deepest(all, "bought");
  const lowest = deepest(all, "sold");
  const blockHeight = Math.max(MIN_BLOCK_HEIGHT, Math.min(MAX_BLOCK_HEIGHT, Math.floor(STACK_ROOM / Math.max(1, tallest + lowest))));
  const logoTop = NAME_ROOM + tallest * blockHeight + LOGO_GAP;
  const soldTop = logoTop + LOGO_BAND;
  const height = soldTop + lowest * blockHeight + NAME_ROOM;
  const columns: WallColumn[] = [];
  let left = 0;
  for (const group of shown) {
    for (const stock of group) {
      const net = netFunds(stock);
      columns.push({
        stock,
        left,
        nameSide: net > 0 || (net === 0 && group !== groups.sold) ? "bought" : "sold",
        boughtTop: logoTop - LOGO_GAP - stock.bought.length * blockHeight,
        soldBottom: soldTop + stock.sold.length * blockHeight,
      });
      left += columnWidth;
    }
    left += GROUP_GAP;
  }
  const notesTop = soldTop + deepest(groups.bought, "sold") * blockHeight + NOTES_GAP;
  return {
    columns,
    columnWidth,
    blockWidth: Math.min(MAX_BLOCK_WIDTH, columnWidth - LOGO_GAP),
    blockHeight,
    logoTop,
    soldTop,
    height,
    emptyBelow: { top: notesTop, width: groups.bought.length * columnWidth, height: height - notesTop },
    emptyAbove: { height: logoTop - LOGO_GAP - deepest(groups.sold, "bought") * blockHeight - NAME_ROOM },
  };
}
