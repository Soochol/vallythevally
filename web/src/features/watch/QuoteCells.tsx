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
} from "../../lib/format";
import { shouldReplay } from "../../lib/motion";
import { isIndexCode } from "../../lib/symbol";
import { WATCH_COLUMNS, type WatchColumn, type WatchExtraColumn } from "../../lib/watchlist";
import { useWatchMicro, type WatchMicroEntry } from "../../stores/watchMicro";
import { DIRECTION_TEXT, PairCell, SignedText } from "../list/listRow";
import { useWatchRowLimit } from "../relay-limits/useWatchRowLimit";
import { useOpeningQuote } from "./useOpeningQuote";

export const quoteCellIds = (base: string) => ({
  name: `${base}-name`,
  kvi: `${base}-kvi`,
  nvi: `${base}-nvi`,
  expected: `${base}-expected`,
  limited: `${base}-limited`,
  column: (column: WatchColumn) => `${base}-${column}`,
  labelledBy: [`${base}-name`, `${base}-kvi`, `${base}-nvi`, ...WATCH_COLUMNS.map((c) => `${base}-${c}`), `${base}-expected`, `${base}-limited`].join(" "),
});

const tradedValueText = (quote: Quote | undefined): string | null =>
  quote?.tradedMillionWon !== undefined && Number.isFinite(quote.tradedMillionWon) ? formatMillionWonCompact(quote.tradedMillionWon) : null;

type ShownCell = Exclude<WatchColumn, "volume" | "tradedValue">;

function cellText(column: ShownCell, quote: Quote | undefined, micro: WatchMicroEntry, isIndex: boolean): string | null {
  switch (column) {
    case "price":
      return quote && Number.isFinite(quote.price) ? formatPrice(quote.price, isIndex) : null;
    case "change":
      return quote && Number.isFinite(quote.change) ? formatChange(quote.change, isIndex) : null;
    case "changeRate":
      return quote && Number.isFinite(quote.changeRate) ? formatPercent(quote.changeRate) : null;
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

const MISSING = <span aria-hidden="true">—</span>;

type QuoteCellIds = ReturnType<typeof quoteCellIds>;

export function TradedValueText({ code, ids }: { code: SymbolCode; ids: QuoteCellIds }) {
  const { quote } = useWatchRowLimit(code);
  const value = tradedValueText(quote);
  return <span id={ids.column("tradedValue")} data-cell="tradedValue">{value ?? MISSING}</span>;
}

interface QuoteCellsProps {
  code: SymbolCode;
  columns: readonly WatchExtraColumn[];
  withChange: boolean;
  ids: QuoteCellIds;
}

export function QuoteCells({ code, columns, withChange, ids }: QuoteCellsProps) {
  const { quote, limited, label: limitedLabel } = useWatchRowLimit(code);
  const priced = useOpeningQuote(code, quote);
  const micro = useWatchMicro(code, columns.length > 0);
  const isIndex = isIndexCode(code);
  const isExpected = priced?.source === "expected";
  const rowDirection = priced ? direction(priced.change) : "flat";
  const priceTick = useTickFlash(code, priced?.price);
  const change = cellText("change", priced, micro, isIndex);
  const changeRate = cellText("changeRate", priced, micro, isIndex);

  return (
    <>
      {columns.map((column) => {
        const raw = column === "program" ? micro.programNetMillionWon : micro.whaleNetMillionWon;
        const tone = raw === undefined ? "text-text-3" : `font-[500] ${DIRECTION_TEXT[direction(raw)]}`;
        return (
          <span key={column} data-cell={column} className={`whitespace-nowrap text-right text-row ${tone}`}>
            <span id={ids.column(column)}>{cellText(column, quote, micro, isIndex) ?? MISSING}</span>
          </span>
        );
      })}
      <PairCell
        align="end"
        top={(
          <span ref={priceTick} data-cell="price" className="tick-flash whitespace-nowrap text-row font-[500]">
            <span className={limited ? "text-text-2" : "text-text"}>
              <span id={ids.column("price")}>{cellText("price", priced, micro, isIndex) ?? MISSING}</span>
              {isExpected && <span aria-hidden="true" title="예상체결가">*</span>}
            </span>
          </span>
        )}
        bottom={changeRate === null ? (
          <span data-cell="changeRate"><span id={ids.column("changeRate")}>{MISSING}</span></span>
        ) : (
          <>
            {withChange && change !== null && <SignedText id={ids.column("change")} cell="change" direction={rowDirection}>{change}</SignedText>}
            <SignedText id={ids.column("changeRate")} cell="changeRate" direction={rowDirection}>{changeRate}</SignedText>
          </>
        )}
      />
      <span id={ids.expected} className="sr-only">{isExpected ? "예상체결" : ""}</span>
      <span id={ids.limited} className="sr-only">{limited ? limitedLabel : ""}</span>
      {limited && <span aria-hidden="true" title={limitedLabel} className="absolute right-1 top-1/2 size-1.5 -translate-y-1/2 rounded-full bg-warning" />}
    </>
  );
}
