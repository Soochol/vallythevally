import { useEffect, useRef } from "react";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import {
  direction,
  formatChange,
  formatMillionWonCompact,
  formatPercent,
  formatPrice,
  formatSignedMillionWonCompact,
  formatVolume,
} from "../../lib/format";
import { shouldReplay } from "../../lib/motion";
import { isIndexCode } from "../../lib/symbol";
import { isMicroWatchColumn, type WatchColumn } from "../../lib/watchlist";
import { useWatchMicro, type WatchMicroEntry } from "../../stores/watchMicro";
import { DIRECTION_TEXT, RateBadge } from "../list/listRow";
import { useWatchRowLimit } from "../relay-limits/useWatchRowLimit";
import { useOpeningQuote } from "./useOpeningQuote";

export const quoteCellIds = (base: string, columns: readonly WatchColumn[]) => ({
  name: `${base}-name`,
  kvi: `${base}-kvi`,
  nvi: `${base}-nvi`,
  expected: `${base}-expected`,
  limited: `${base}-limited`,
  column: (column: WatchColumn) => `${base}-${column}`,
  labelledBy: [`${base}-name`, `${base}-kvi`, `${base}-nvi`, ...columns.map((c) => `${base}-${c}`), `${base}-expected`, `${base}-limited`].join(" "),
});

function cellText(column: WatchColumn, quote: Quote | undefined, micro: WatchMicroEntry, isIndex: boolean): string | null {
  switch (column) {
    case "price":
      return quote && Number.isFinite(quote.price) ? formatPrice(quote.price, isIndex) : null;
    case "change":
      return quote && Number.isFinite(quote.change) ? formatChange(quote.change, isIndex) : null;
    case "changeRate":
      return quote && Number.isFinite(quote.changeRate) ? formatPercent(quote.changeRate) : null;
    case "tradedValue":
      return quote?.tradedMillionWon !== undefined && Number.isFinite(quote.tradedMillionWon) ? formatMillionWonCompact(quote.tradedMillionWon) : null;
    case "volume":
      return quote && Number.isFinite(quote.volume) ? formatVolume(quote.volume) : null;
    case "program":
      return micro.programNetMillionWon !== undefined && Number.isFinite(micro.programNetMillionWon) ? formatSignedMillionWonCompact(micro.programNetMillionWon) : null;
    case "whale":
      return micro.whaleNetMillionWon !== undefined && Number.isFinite(micro.whaleNetMillionWon) ? formatSignedMillionWonCompact(micro.whaleNetMillionWon) : null;
  }
}

function useTickFlash(code: SymbolCode, price: number | undefined) {
  const element = useRef<HTMLSpanElement>(null);
  const previous = useRef<{ code: SymbolCode; price: number | undefined }>({ code, price });
  const lastFlashAt = useRef<number | null>(null);
  const turn = useRef(0);
  useEffect(() => {
    const before = previous.current;
    previous.current = { code, price };
    if (before.code !== code) {
      lastFlashAt.current = null;
      return;
    }
    if (before.price === undefined || price === undefined || !Number.isFinite(price) || !Number.isFinite(before.price) || price === before.price) return;
    const node = element.current;
    const now = performance.now();
    if (!node || !shouldReplay(lastFlashAt.current, now)) return;
    lastFlashAt.current = now;
    turn.current ^= 1;
    node.dataset.flash = price > before.price ? "up" : "down";
    node.dataset.flashTurn = String(turn.current);
  }, [code, price]);
  return element;
}

const PRICE_COLUMNS: ReadonlySet<WatchColumn> = new Set(["price", "change", "changeRate"]);

const MISSING = <span aria-hidden="true">—</span>;

interface QuoteCellsProps {
  code: SymbolCode;
  columns: readonly WatchColumn[];
  ids: ReturnType<typeof quoteCellIds>;
}

export function QuoteCells({ code, columns, ids }: QuoteCellsProps) {
  const { quote, limited, label: limitedLabel } = useWatchRowLimit(code);
  const priced = useOpeningQuote(code, quote);
  const needsMicro = columns.some(isMicroWatchColumn);
  const micro = useWatchMicro(code, needsMicro);
  const isIndex = isIndexCode(code);
  const isExpected = priced?.source === "expected";
  const rowDirection = priced ? direction(priced.change) : "flat";
  const directionOnPrice = !limited && !columns.includes("changeRate") && !columns.includes("change");
  const priceTick = useTickFlash(code, priced?.price);

  return (
    <>
      {columns.map((column) => {
        const value = cellText(column, PRICE_COLUMNS.has(column) ? priced : quote, micro, isIndex);
        if (column === "price")
          return (
            <span key={column} ref={priceTick} data-cell={column} className="tick-flash flex min-w-0 flex-col items-end justify-center text-row font-[500] leading-none">
              <span className={`whitespace-nowrap text-right ${directionOnPrice ? DIRECTION_TEXT[rowDirection] : limited ? "text-text-2" : "text-text-price"}`}>
                <span id={ids.column(column)}>{value ?? MISSING}</span>
                {isExpected && <span aria-hidden="true" title="예상체결가">*</span>}
              </span>
            </span>
          );
        if (column === "changeRate")
          return value === null ? (
            <span key={column} data-cell={column} className="text-right text-row-sub text-text-3"><span id={ids.column(column)}>{MISSING}</span></span>
          ) : (
            <RateBadge key={column} cell={column} id={ids.column(column)} direction={rowDirection}>{value}</RateBadge>
          );
        if (column === "change")
          return (
            <span key={column} data-cell={column} className={`whitespace-nowrap text-right text-row ${value === null ? "text-text-3" : `font-[500] ${DIRECTION_TEXT[rowDirection]}`}`}>
              <span id={ids.column(column)}>{value ?? MISSING}</span>
            </span>
          );
        if (column === "program" || column === "whale") {
          const raw = column === "program" ? micro.programNetMillionWon : micro.whaleNetMillionWon;
          const tone = raw === undefined ? "text-text-3" : `font-[500] ${DIRECTION_TEXT[direction(raw)]}`;
          return (
            <span key={column} data-cell={column} className={`whitespace-nowrap text-right text-row ${tone}`}>
              <span id={ids.column(column)}>{value ?? MISSING}</span>
            </span>
          );
        }
        return (
          <span key={column} data-cell={column} className={`whitespace-nowrap text-right text-row ${value === null ? "text-text-3" : "text-text-2"}`}>
            <span id={ids.column(column)}>{value ?? MISSING}</span>
          </span>
        );
      })}
      <span id={ids.expected} className="sr-only">{isExpected ? "예상체결" : ""}</span>
      <span id={ids.limited} className="sr-only">{limited ? limitedLabel : ""}</span>
      {limited && columns.length > 0 && <span aria-hidden="true" title={limitedLabel} className="absolute right-1 top-1/2 size-1.5 -translate-y-1/2 rounded-full bg-warning" />}
    </>
  );
}
