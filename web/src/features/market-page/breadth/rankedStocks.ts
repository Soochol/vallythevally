import type { HeatmapBoardTheme } from "../../../api/generated/HeatmapBoardTheme";
import type { MarketFeaturedStock } from "../../../api/generated/MarketFeaturedStock";
import type { MarketIndexMover } from "../../../api/generated/MarketIndexMover";
import type { MarketLargeStock } from "../../../api/generated/MarketLargeStock";
import type { MoveReasonListEntry } from "../../../api/generated/MoveReasonListEntry";
import type { RankingRow } from "../../../api/generated/RankingRow";
import type { SymbolCode } from "../../../api/generated/SymbolCode";
import { formatEokScale } from "../../../lib/format";
import { estimatedAmountWon, formatAmountWon, type HomeStock } from "../../home/homeStocks";
import { newsReasonText } from "../../home/reasonText";
import { formatCount, readableThemeName, signedRate, toneOf } from "../marketFormat";
import { noteText, signedPointsPct } from "./breadthStories";

const WON_PER_MILLION = 1_000_000;
const UNKNOWN = "—";
const UNSORTED_THEMES: ReadonlySet<string> = new Set(["신규상장", "기타"]);

export const LISTED_LIMIT = 50;

export interface Figure {
  readonly text: string;
  readonly tone?: "up" | "down" | "flat";
}

export interface RankedStock {
  readonly code: SymbolCode;
  readonly name: string;
  readonly listed: boolean;
  readonly rate: number | null;
  readonly amountWon: number;
  readonly lead: Figure;
  readonly rest: readonly [Figure, Figure];
  readonly words: string;
  readonly explained: boolean;
}

export interface StockFacts {
  readonly stocks: ReadonlyMap<SymbolCode, HomeStock>;
  readonly largest: ReadonlyMap<SymbolCode, MarketLargeStock>;
  readonly reasons: ReadonlyMap<string, string>;
  readonly themes: ReadonlyMap<SymbolCode, string>;
}

const reasonKey = (code: SymbolCode, rising: boolean): string => `${rising ? "up" : "down"}:${code}`;

export function reasonsByStock(entries: readonly MoveReasonListEntry[]): ReadonlyMap<string, string> {
  return new Map(
    entries.flatMap((entry) => {
      const text = newsReasonText(entry);
      return text === null ? [] : [[reasonKey(entry.symbol, entry.direction === "up"), text] as const];
    }),
  );
}

export function themesByStock(themes: readonly HeatmapBoardTheme[]): ReadonlyMap<SymbolCode, string> {
  const names = new Map<SymbolCode, string>();
  for (const theme of themes) {
    if (UNSORTED_THEMES.has(theme.name)) continue;
    for (const { symbol } of theme.members) if (!names.has(symbol)) names.set(symbol, readableThemeName(theme.name));
  }
  return names;
}

const rateFigure = (rate: number | null): Figure => (rate === null ? { text: UNKNOWN } : { text: signedRate(rate), tone: toneOf(rate) });
const priceFigure = (price: number | null | undefined): Figure => ({ text: price === null || price === undefined ? UNKNOWN : formatCount(price) });

function amountOf(code: SymbolCode, { stocks, largest }: StockFacts): { readonly won: number; readonly approximate: boolean } {
  const large = largest.get(code);
  const stock = stocks.get(code);
  if (stock !== undefined && !stock.approximate) return { won: stock.amountWon, approximate: false };
  if (large !== undefined) return { won: large.tradedMillionWon * WON_PER_MILLION, approximate: false };
  return { won: stock?.amountWon ?? 0, approximate: true };
}

function amountFigure(code: SymbolCode, facts: StockFacts): Figure {
  const { won, approximate } = amountOf(code, facts);
  return { text: won > 0 ? `${approximate ? "약 " : ""}${formatAmountWon(won)}` : UNKNOWN };
}

function wordsOf(code: SymbolCode, rate: number | null, { reasons, themes }: StockFacts, note?: string): Pick<RankedStock, "words" | "explained"> {
  const reason = rate === null || rate === 0 ? undefined : reasons.get(reasonKey(code, rate > 0));
  const told = [note, reason].filter((text) => text !== undefined).join(" · ");
  return told === "" ? { words: themes.get(code) ?? "", explained: false } : { words: told, explained: true };
}

export function rankedByAmount(rows: readonly RankingRow[], facts: StockFacts): readonly RankedStock[] {
  return rows.slice(0, LISTED_LIMIT).map((row) => {
    const amountWon = estimatedAmountWon(row);
    return {
      code: row.code,
      name: row.name,
      listed: row.listed,
      rate: row.changeRate,
      amountWon,
      lead: { text: formatAmountWon(amountWon) },
      rest: [rateFigure(row.changeRate), priceFigure(row.price)],
      ...wordsOf(row.code, row.changeRate, facts),
    };
  });
}

export function rankedByRate(rows: readonly RankingRow[], facts: StockFacts): readonly RankedStock[] {
  return rows.slice(0, LISTED_LIMIT).map((row) => ({
    code: row.code,
    name: row.name,
    listed: row.listed,
    rate: row.changeRate,
    amountWon: amountOf(row.code, facts).won,
    lead: rateFigure(row.changeRate),
    rest: [priceFigure(row.price), amountFigure(row.code, facts)],
    ...wordsOf(row.code, row.changeRate, facts),
  }));
}

export function rankedBySize(largest: readonly MarketLargeStock[], facts: StockFacts): readonly RankedStock[] {
  return largest.slice(0, LISTED_LIMIT).map((stock) => ({
    code: stock.code,
    name: stock.name,
    listed: true,
    rate: stock.changeRate,
    amountWon: stock.tradedMillionWon * WON_PER_MILLION,
    lead: { text: formatEokScale(stock.marketCapWon) },
    rest: [rateFigure(stock.changeRate), priceFigure(stock.price)],
    ...wordsOf(stock.code, stock.changeRate, facts),
  }));
}

export function rankedMovers(movers: readonly MarketIndexMover[], facts: StockFacts): readonly RankedStock[] {
  return movers.map((mover) => ({
    code: mover.code,
    name: mover.name,
    listed: true,
    rate: mover.changeRate,
    amountWon: amountOf(mover.code, facts).won,
    lead: { text: signedPointsPct(mover.indexPointsPct) },
    rest: [rateFigure(mover.changeRate), priceFigure(facts.largest.get(mover.code)?.price ?? facts.stocks.get(mover.code)?.price)],
    ...wordsOf(mover.code, mover.changeRate, facts),
  }));
}

export function rankedFeatured(featured: readonly MarketFeaturedStock[], facts: StockFacts): readonly RankedStock[] {
  return featured.map((stock) => ({
    code: stock.code,
    name: stock.name,
    listed: true,
    rate: stock.changeRate,
    amountWon: amountOf(stock.code, facts).won,
    lead: rateFigure(stock.changeRate),
    rest: [priceFigure(stock.price), amountFigure(stock.code, facts)],
    ...wordsOf(stock.code, stock.changeRate, facts, noteText(stock.note)),
  }));
}
