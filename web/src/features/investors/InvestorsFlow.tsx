import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { InvestorView } from "../../api/generated/InvestorView";
import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatPercent, formatUnsignedPercent } from "../../lib/format";
import { formatHistoryStart } from "../../lib/historyEdge";
import { densitySpec, tapeRowHeightPx } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { useLayerEscape } from "../../ui/Popover";
import { useWindowedRows } from "../market-window/useWindowedRows";
import { Figure, TextButton, WindowSummary } from "../ui/WindowRows";
import { formatCloseWon, formatDayLong, valueTone } from "./columns";
import { averageWon, type DaySpan, daysInARow, type FlowRange, foreignWeightWithin, linesOf, periodCovered, periodRowCount, priceChangePct, rangeAt, rangeWithin, type SidesByDay, singlePartyOf, type SingleParty, spanBetween, tradedWithin } from "./flow";
import { FlowGraph } from "./FlowGraph";
import { FlowTable } from "./FlowTable";
import { tableColumnsFor } from "./tableColumns";
import type { UseInvestorDaysResult } from "./useInvestorDays";
import { useInvestorSides } from "./useInvestorSides";

const SCROLL_LOAD_THRESHOLD_PX = 24;
const WEIGHT_MIN_WIDTH = 450;
const PRICE_BESIDE_AVERAGES_MIN_WIDTH = 500;

const toneOf = (value: number): "up" | "down" | undefined => {
  const tone = valueTone(value);
  return tone === "flat" ? undefined : tone;
};

function PartyFigures({ range, sides, party, dayBefore, showWeight }: {
  readonly range: FlowRange;
  readonly sides: SidesByDay;
  readonly party: SingleParty;
  readonly dayBefore: KstDate | null;
  readonly showWeight: boolean;
}) {
  const traded = tradedWithin(range.rows, sides, party);
  const bought = traded && averageWon(traded.boughtWon, traded.boughtShares);
  const sold = traded && averageWon(traded.soldWon, traded.soldShares);
  const weight = party === "foreign" && showWeight ? foreignWeightWithin(range.rows, sides, dayBefore) : null;
  return (
    <>
      <Figure label="산 평균" data-figure="bought-average">{bought === null ? "—" : formatCloseWon(bought)}</Figure>
      <Figure label="판 평균" data-figure="sold-average">{sold === null ? "—" : formatCloseWon(sold)}</Figure>
      {weight !== null && (
        <Figure label="보유율" data-figure="foreign-weight">
          {formatUnsignedPercent(weight.pct)} <span className="inv-weight-change" data-tone={valueTone(weight.changePct)}>{formatPercent(weight.changePct)}p</span>
        </Figure>
      )}
    </>
  );
}

const spanText = (span: DaySpan): string => (span.from === span.to ? formatDayLong(span.from) : `${formatDayLong(span.from)}–${formatDayLong(span.to)}`);

export function InvestorsFlow({ code, data, view, windowVisible, onGraph }: {
  readonly code: SymbolCode;
  readonly data: UseInvestorDaysResult;
  readonly view: InvestorView;
  readonly windowVisible: boolean;
  readonly onGraph: (graph: boolean) => void;
}) {
  const { rows, today, hasNextPage, isFetchingNextPage, olderPaused, endReason, fetchNextPage } = data;
  const { party, period, graph } = view;
  const unit = data.effectiveViewUnit;
  const single = singlePartyOf(party);
  const sides = useInvestorSides(code, today, windowVisible && single !== null);
  const windowed = useWindowedRows(rows.length, (density) => tapeRowHeightPx(density) + 3);
  const { scroller, onScroll: measureRows, width } = windowed;
  const [aimed, setAimed] = useState<KstDate | null>(null);
  const [selected, setSelected] = useState<DaySpan | null>(null);

  const covered = periodCovered(rows, period, today);
  const askedAtRows = useRef(-1);
  useEffect(() => {
    if (!windowVisible || covered || !hasNextPage || isFetchingNextPage || olderPaused || askedAtRows.current === rows.length) return;
    askedAtRows.current = rows.length;
    fetchNextPage();
  });
  useEffect(() => setSelected(null), [period]);
  const clear = useCallback(() => setSelected(null), []);
  useLayerEscape(selected !== null, clear);
  const pick = useCallback((span: { readonly anchor: KstDate; readonly day: KstDate } | null) => setSelected(span === null ? null : spanBetween(span.anchor, span.day)), []);

  const periodCount = periodRowCount(rows, period, today);
  const periodRange = useMemo(() => rangeAt(rows, 0, periodCount), [rows, periodCount]);
  const selectedRange = useMemo(() => (selected === null ? null : rangeWithin(rows, selected)), [rows, selected]);
  const aimedAt = graph && selected === null && aimed !== null ? rows.findIndex((row) => row.day === aimed) : -1;
  const aimedRange = useMemo(() => (aimedAt >= 0 && aimedAt < periodCount ? rangeAt(rows, aimedAt, periodCount) : null), [rows, aimedAt, periodCount]);
  const lines = linesOf(party);
  const fontPx = densitySpec(useDensity()).rowFontPx;
  const columns = useMemo(() => tableColumnsFor(party, width, fontPx), [party, width, fontPx]);
  const columnLines = useMemo(() => lines.slice(0, columns.lineCount), [lines, columns.lineCount]);
  const streaks = useMemo(() => new Map(lines.map((line) => [line.key as string, daysInARow(rows, line)])), [rows, lines]);

  const onScroll = useCallback(() => {
    measureRows();
    const element = scroller.current;
    if (!element || !hasNextPage || isFetchingNextPage || olderPaused) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight <= SCROLL_LOAD_THRESHOLD_PX) fetchNextPage();
  }, [measureRows, scroller, hasNextPage, isFetchingNextPage, olderPaused, fetchNextPage]);

  if (periodRange === null) return null;
  const range = selectedRange ?? aimedRange ?? periodRange;
  const change = priceChangePct(range);
  const showPrice = (graph || !columns.rate) && (single === null || width >= PRICE_BESIDE_AVERAGES_MIN_WIDTH);
  const first = range.rows[0]!.day;
  const last = range.rows[range.rows.length - 1]!.day;
  const footerText = isFetchingNextPage
    ? "이전 기간 불러오는 중..."
    : endReason.kind === "kiwoom_starts_later"
      ? formatHistoryStart(endReason.firstDay, today)
      : endReason.kind === "public_limit"
        ? "공용 모드는 최근 1년까지"
        : null;

  return (
    <>
      <WindowSummary className="inv-info" data-testid="investors-info">
        {single !== null ? (
          <PartyFigures range={range} sides={sides} party={single} dayBefore={rows.find((row) => row.day < first)?.day ?? null} showWeight={width >= WEIGHT_MIN_WIDTH} />
        ) : (
          <span className="inv-when">{selectedRange !== null ? spanText({ from: first, to: last }) : aimedRange !== null ? `${formatDayLong(last)}까지` : `${formatDayLong(first)}부터`}{graph && ` ${range.rows.length}일`}</span>
        )}
        {showPrice && <Figure label={graph ? <><i className="inv-price-key" />주가</> : "주가"} tone={toneOf(change ?? 0)} data-figure="price">{change === null ? "—" : formatPercent(change)}</Figure>}
        <span className="inv-info-end">
          {selected !== null && <TextButton data-testid="investors-clear" onClick={clear}>풀기</TextButton>}
          <TextButton data-testid="investors-graph-toggle" pressed={graph} onClick={() => onGraph(!graph)}>그래프</TextButton>
        </span>
      </WindowSummary>
      {graph && (
        <FlowGraph key={`${party}:${period}`} range={periodRange} lines={lines} unit={unit} width={width} streaks={streaks} aimed={aimed} selected={selected} onAim={setAimed} onPick={pick} />
      )}
      <FlowTable
        rows={rows}
        periodRows={periodRange.rows}
        estimatedDays={data.estimatedDays}
        lines={columnLines}
        single={single}
        sides={sides}
        unit={unit}
        columns={columns}
        summary={graph ? null : range}
        streaks={selected === null ? streaks : NO_STREAKS}
        windowed={windowed}
        aimed={graph ? aimed : null}
        selected={selected}
        onScroll={onScroll}
        onAim={graph ? setAimed : null}
        onPick={pick}
        footer={olderPaused && !isFetchingNextPage ? (
          <div className="inv-footer" data-testid="investors-older-paused">
            <span>여기까지 불러왔습니다</span>
            <TextButton onClick={fetchNextPage}>이어서 보기</TextButton>
          </div>
        ) : footerText !== null && <div className="inv-footer" data-testid="investors-footer">{footerText}</div>}
      />
    </>
  );
}

const NO_STREAKS: ReadonlyMap<string, number> = new Map();
