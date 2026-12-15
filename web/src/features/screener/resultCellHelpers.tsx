import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { WatchQuote } from "../../stores/quoteBook";
import { direction, formatMillionWonCompact, formatPercent, formatPrice, formatSignedMillionWonCompact, MINUS } from "../../lib/format";
import { matchedDateText, type ScreenerExtraColumn } from "../../lib/screener";
import { ClockIcon } from "../../ui/icons";
import { PriceText, RateBadge, SymbolName } from "../list/listRow";
import { NotRealtimeBadge } from "../relay-limits/NotRealtimeBadge";

export interface ColumnMaxes {
  readonly traded: number;
  readonly program: number;
  readonly whale: number;
}

export function computeColumnMaxes(rows: readonly ScreenerRow[]): ColumnMaxes {
  let traded = 0;
  let program = 0;
  let whale = 0;
  for (const row of rows) {
    if (row.tradedMillionWon !== undefined && row.tradedMillionWon > traded) traded = row.tradedMillionWon;
    if (row.programNetMillionWon !== undefined && Math.abs(row.programNetMillionWon) > program) program = Math.abs(row.programNetMillionWon);
    if (row.whaleNetMillionWon !== undefined && Math.abs(row.whaleNetMillionWon) > whale) whale = Math.abs(row.whaleNetMillionWon);
  }
  return { traded, program, whale };
}

export function formatSignedMillion(value: number): string {
  const prefix = value > 0 ? "+" : value < 0 ? MINUS : "";
  return `${prefix}${Math.abs(value).toLocaleString("ko-KR")}백만`;
}

export function amountTone(value: number): string {
  const dir = direction(value);
  return dir === "up" ? "text-up" : dir === "down" ? "text-down" : "text-text-2";
}

export function barFillClass(kind: "accent" | "signed", value: number): string {
  if (kind === "accent") return "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]";
  const dir = direction(value);
  if (dir === "up") return "bg-[color-mix(in_srgb,var(--up)_16%,transparent)]";
  if (dir === "down") return "bg-[color-mix(in_srgb,var(--down)_16%,transparent)]";
  return "";
}

export function barWidthPct(value: number, maxAbs: number): number {
  if (maxAbs <= 0) return 0;
  return Math.max(4, Math.min(100, Math.round((Math.abs(value) / maxAbs) * 100)));
}

export function withLiveScreenerQuote(
  row: ScreenerRow,
  watchQuote: WatchQuote,
  collectionCompletedAt: number | undefined,
): ScreenerRow {
  const { quote, stale } = watchQuote;
  if (quote === undefined) return row;
  const isLiveSource = quote.source === "realtime" || quote.source === "expected";
  const accepted = collectionCompletedAt !== undefined
    ? isLiveSource
      ? !stale && quote.t >= collectionCompletedAt
      : quote.t > collectionCompletedAt
    : !stale && isLiveSource;
  if (!accepted) return row;
  return {
    ...row,
    close: quote.price,
    changeRate: quote.changeRate,
    tradedMillionWon: quote.tradedMillionWon ?? row.tradedMillionWon,
  };
}

export function renderNameContent(row: ScreenerRow, showNewBadge: boolean) {
  return (
    <span className="flex min-w-0 items-center gap-1">
      <SymbolName name={row.name} code={row.symbol} />
      {showNewBadge && <span data-new-badge className="scr-new-badge">신규</span>}
      <NotRealtimeBadge code={row.symbol} />
    </span>
  );
}

export function renderPriceContent(row: ScreenerRow, asOf: ScreenerResult["asOf"]) {
  return (
    <PriceText>
      <span
        className="inline-flex flex-row-reverse items-center gap-0.5"
        title={`최신 일봉 ${row.latestBarDate}${row.provisional ? " · 당일 요약 잠정" : ""}`}
      >
        {formatPrice(row.close, false)}
        {row.provisional && <span aria-label="잠정" className="text-warning">*</span>}
        {row.latestBarDate !== asOf && <span role="img" aria-label={`최신 일봉 ${row.latestBarDate.slice(5)}`} className="mr-0.5 inline-flex text-text-3"><ClockIcon /></span>}
      </span>
    </PriceText>
  );
}

export function renderRateContent(row: ScreenerRow) {
  return row.changeRate === null ? (
    <span className="block text-right text-row-sub text-text-3">—</span>
  ) : (
    <RateBadge direction={direction(row.changeRate)}>{formatPercent(row.changeRate)}</RateBadge>
  );
}

export function renderExtraContent(
  col: ScreenerExtraColumn,
  row: ScreenerRow,
  screen: Screen,
  asOf: ScreenerResult["asOf"],
  showBars: boolean,
  maxes: ColumnMaxes,
  withTitle = false,
) {
  if (col === "tradedMillionWon") {
    const val = row.tradedMillionWon;
    if (val === undefined) return <span className="text-text-3">—</span>;
    return (
      <span className="relative inline-flex h-[var(--row-ctl-h)] w-full items-center justify-end overflow-hidden rounded-s px-1">
        {showBars && maxes.traded > 0 && (
          <span aria-hidden="true" className={`pointer-events-none absolute inset-y-0 right-0 rounded-s ${barFillClass("accent", val)}`} style={{ width: `${barWidthPct(val, maxes.traded)}%` }} />
        )}
        <span className="relative text-text-2">{formatMillionWonCompact(val)}</span>
      </span>
    );
  }
  if (col === "programNetMillionWon") {
    const val = row.programNetMillionWon;
    if (val === undefined) return <span className="text-text-3">—</span>;
    return (
      <span title={withTitle ? formatSignedMillion(val) : undefined} className="relative inline-flex h-[var(--row-ctl-h)] w-full items-center justify-end overflow-hidden rounded-s px-1">
        {showBars && maxes.program > 0 && val !== 0 && (
          <span aria-hidden="true" className={`pointer-events-none absolute inset-y-0 right-0 rounded-s ${barFillClass("signed", val)}`} style={{ width: `${barWidthPct(val, maxes.program)}%` }} />
        )}
        <span className={`relative font-[500] ${amountTone(val)}`}>{formatSignedMillionWonCompact(val)}</span>
      </span>
    );
  }
  if (col === "whaleNetMillionWon") {
    const val = row.whaleNetMillionWon;
    if (val === undefined) return <span className="text-text-3">—</span>;
    return (
      <span title={withTitle ? formatSignedMillion(val) : undefined} className="relative inline-flex h-[var(--row-ctl-h)] w-full items-center justify-end overflow-hidden rounded-s px-1">
        {showBars && maxes.whale > 0 && val !== 0 && (
          <span aria-hidden="true" className={`pointer-events-none absolute inset-y-0 right-0 rounded-s ${barFillClass("signed", val)}`} style={{ width: `${barWidthPct(val, maxes.whale)}%` }} />
        )}
        <span className={`relative font-[500] ${amountTone(val)}`}>{formatSignedMillionWonCompact(val)}</span>
      </span>
    );
  }
  if (col === "viCount") {
    return row.viCount === undefined ? <span className="text-text-3">—</span> : <span className="text-text-2">{`${row.viCount.toLocaleString("ko-KR")}회`}</span>;
  }
  const matched = matchedDateText(screen, row.matchedDate, asOf, row.matchedAt);
  return (
    <span title={withTitle ? matched.text : undefined} className={matched.current ? "font-[500] text-accent" : "text-text-3"}>
      {matched.text}
    </span>
  );
}
