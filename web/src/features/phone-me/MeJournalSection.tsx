import { type CSSProperties, Fragment, useEffect, useMemo, useState } from "react";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import { useOrdersStatus } from "../../api/system";
import { useEntryContexts, useTradingExecutionHistory } from "../../api/trading";
import { usePublicMode } from "../../public-mode/serverMode";
import { ChevronLeftIcon, ChevronRightIcon } from "../icons";
import {
  buildRoundTrips,
  computeHistoryQueryRange,
  dayShortLabel,
  formatCompactWon,
  formatHoldDuration,
  formatMinutes,
  formatPct,
  isPeriodAtToday,
  stepPeriodAnchor,
  todayKstIso,
  tradeRetPct,
} from "../journal-page/journalEngine";
import { combineDayExecutionsWithForensics, normalizeDayString } from "../journal-page/journalNotes";
import { buildPatternReadings, patternIndexOf } from "../journal-page/journalPatternModel";
import type { JournalPeriod, JournalTrade } from "../journal-page/journalTypes";
import { useOrderAccount } from "../order/useOrderAccount";
import { EmptyState, ErrorState, MatrixCell, MatrixGrid, matrixTintPercent, Skeleton } from "../phone-ui";
import {
  buildMeJournalSummaryView,
  directionOfNumber,
  filterJournalTrades,
  type MeJournalFilter,
  tradeSummaryAmount,
} from "./meJournalModel";

const WEEKDAY_HEADS = ["월", "화", "수", "목", "금"] as const;

type CalendarCellStyle = CSSProperties & { readonly "--cal-pct": string };

export interface MeJournalSectionProps {
  readonly active: boolean;
  readonly onOpenJournalPage: () => void;
  readonly onSelectTrade?: (trade: JournalTrade, today: string, afterCost: boolean) => void;
}

export function MeJournalSection({ active, onOpenJournalPage, onSelectTrade }: MeJournalSectionProps) {
  const publicMode = usePublicMode();
  if (publicMode) {
    return (
      <div className="phone-me-section-body" data-testid="phone-me-journal-section">
        <EmptyState kind="none" title="이 기기에서는 일지를 볼 수 없습니다">
          개인 엔진에 연결된 기기에서 매매 일지와 복기 요약을 확인합니다.
        </EmptyState>
      </div>
    );
  }
  return (
    <MeJournalLocalSection
      active={active}
      onOpenJournalPage={onOpenJournalPage}
      onSelectTrade={onSelectTrade}
    />
  );
}

function MeJournalLocalSection({ active, onOpenJournalPage, onSelectTrade }: MeJournalSectionProps) {
  const ordersStatus = useOrdersStatus();
  const orderAccount = useOrderAccount();
  const accountReady = orderAccount.current !== null || ordersStatus.isError;
  const accountRef = orderAccount.current?.ref ?? null;

  const fallbackToday = useMemo(() => todayKstIso(), []);
  const [period, setPeriod] = useState<JournalPeriod>(() => ({ type: "month", anchor: fallbackToday }));
  const [anchorTouched, setAnchorTouched] = useState(false);
  const [filter, setFilter] = useState<MeJournalFilter>({ kind: "none" });
  const afterCost = true;

  const historyRange = useMemo(() => computeHistoryQueryRange(period, fallbackToday), [period, fallbackToday]);
  const historyEnabled = active && accountReady;
  const historyQuery = useTradingExecutionHistory(accountRef, historyRange, historyEnabled);
  const { data: historyData, dataUpdatedAt: historyUpdatedAt, isPending, isError, isFetching, refetch } = historyQuery;

  const serverToday = useMemo(() => {
    const raw = historyData?.today ?? "";
    return raw !== "" ? normalizeDayString(raw) : "";
  }, [historyData?.today]);

  const today = serverToday || fallbackToday;

  useEffect(() => {
    if (anchorTouched || serverToday === "" || period.anchor === serverToday) return;
    setPeriod({ type: "month", anchor: serverToday });
  }, [anchorTouched, serverToday, period.anchor]);

  const daysMap = useMemo(() => {
    const map = new Map<string, readonly TradingExecution[]>();
    for (const entry of historyData?.days ?? []) {
      map.set(normalizeDayString(entry.day), entry.executions);
    }
    return map;
  }, [historyData?.days]);

  const mergedHistory = useMemo(
    () => combineDayExecutionsWithForensics(daysMap, "", []),
    [daysMap],
  );

  const allTrades = useMemo(() => buildRoundTrips(mergedHistory), [mergedHistory]);

  const contextsEnabled =
    historyEnabled &&
    historyData !== undefined &&
    !isFetching &&
    (historyData.pendingDays ?? 0) === 0 &&
    allTrades.length > 0;

  const contextsQuery = useEntryContexts(accountRef, historyRange, historyUpdatedAt, contextsEnabled);
  const patternIndex = useMemo(
    () => patternIndexOf(buildPatternReadings(allTrades, contextsQuery.data?.items ?? [])),
    [allTrades, contextsQuery.data?.items],
  );

  const view = useMemo(
    () =>
      buildMeJournalSummaryView({
        period,
        allTrades,
        today,
        afterCost,
        patternIndex,
      }),
    [period, allTrades, today, afterCost, patternIndex],
  );

  const visibleTrades = useMemo(
    () => filterJournalTrades(view.orderedTrades, filter),
    [view.orderedTrades, filter],
  );

  const isLoading = isPending && allTrades.length === 0;
  const hasError = isError && allTrades.length === 0;
  const atToday = isPeriodAtToday(period, view.range, today);

  const stepMonth = (dir: -1 | 1) => {
    setAnchorTouched(true);
    setFilter({ kind: "none" });
    setPeriod((prev) => ({ type: prev.type, anchor: stepPeriodAnchor(prev, dir, today) }));
  };

  if (isLoading) {
    return (
      <div className="phone-me-section-body" data-testid="phone-me-journal-section">
        <Skeleton shape="card" rows={4} />
      </div>
    );
  }

  if (hasError) {
    return (
      <div className="phone-me-section-body" data-testid="phone-me-journal-section">
        <ErrorState message="일지 자료를 불러오지 못했습니다" retry={() => void refetch()} />
      </div>
    );
  }

  const periodBar = (
    <div className="phone-me-period-bar" data-testid="phone-me-journal-range">
      <span className="phone-me-period-label">{view.periodLabel}</span>
      <div className="phone-me-period-nav">
        <button
          type="button"
          className="phone-shell-icon-btn"
          aria-label="이전 달"
          onClick={() => stepMonth(-1)}
        >
          <ChevronLeftIcon size={16} />
        </button>
        <button
          type="button"
          className="phone-shell-icon-btn"
          aria-label="다음 달"
          disabled={atToday}
          onClick={() => stepMonth(1)}
        >
          <ChevronRightIcon size={16} />
        </button>
      </div>
    </div>
  );

  if (view.summary.count === 0) {
    return (
      <div className="phone-me-section-body" data-testid="phone-me-journal-section">
        {periodBar}
        <EmptyState kind="none" title="일지 자료가 없습니다">
          체결 기록이 쌓이면 기간 손익과 승률 요약을 보여 드립니다.
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="phone-me-section-body" data-testid="phone-me-journal-section">
      {periodBar}

      <div className="phone-me-kpi-grid" data-testid="phone-me-journal-kpis">
        <div className="phone-me-kpi">
          <span className="phone-me-kpi-value num" data-tone={view.pnlTone}>
            {view.pnlText}
          </span>
          <span className="phone-me-kpi-label">{view.calendar.monthLabel} 손익</span>
        </div>
        <div className="phone-me-kpi">
          <span className="phone-me-kpi-value num">{view.winRateText}</span>
          <span className="phone-me-kpi-label">승률 · {view.summary.count}건</span>
        </div>
        <div className="phone-me-kpi">
          <span className="phone-me-kpi-value num">{view.rrText}</span>
          <span className="phone-me-kpi-label">손익비</span>
        </div>
      </div>

      <section className="phone-me-block" aria-label="일별 손익 달력" data-testid="phone-me-calendar">
        <div className="phone-me-block-head">
          <h2 className="phone-me-block-title">일별 손익</h2>
          <span className="phone-me-block-sub">
            {view.calendar.monthLabel} · 수익 {view.calendar.winDays}일 · 손실 {view.calendar.lossDays}일
          </span>
        </div>
        <div className="phone-me-cal-head" aria-hidden="true">
          {WEEKDAY_HEADS.map((dow) => (
            <span key={dow} className="phone-me-cal-dow">
              {dow}
            </span>
          ))}
        </div>
        <div className="phone-me-cal-grid">
          {view.calendar.weeks.map((week, weekIndex) => (
            <div key={weekIndex} className="phone-me-cal-week">
              {week.map((cell, dayIndex) => {
                if (cell === null) {
                  return <span key={`pad-${weekIndex}-${dayIndex}`} className="phone-me-cal-pad" aria-hidden="true" />;
                }
                const selected = filter.kind === "day" && filter.day === cell.day;
                const style: CalendarCellStyle = {
                  "--cal-pct": `${cell.empty ? 0 : matrixTintPercent(cell.intensity)}%`,
                };
                return (
                  <button
                    key={cell.day}
                    type="button"
                    className="phone-me-cal-cell num"
                    disabled={cell.empty}
                    data-day={cell.day}
                    data-tone={cell.empty ? undefined : cell.tone}
                    data-selected={selected ? "true" : undefined}
                    style={style}
                    aria-label={
                      cell.empty
                        ? `${cell.dayNum}일 매매 없음`
                        : `${cell.dayNum}일 ${formatCompactWon(cell.pnl)} ${cell.count}건`
                    }
                    onClick={() =>
                      setFilter((prev) =>
                        prev.kind === "day" && prev.day === cell.day
                          ? { kind: "none" }
                          : { kind: "day", day: cell.day },
                      )
                    }
                  >
                    <span className="phone-me-cal-day">{cell.dayNum}</span>
                    {!cell.empty && <span className="phone-me-cal-pnl">{formatCompactWon(cell.pnl)}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </section>

      <section className="phone-me-block" aria-label="시간대별 진입 맥락 승률 교차표" data-testid="phone-me-matrix">
        <div className="phone-me-block-head">
          <h2 className="phone-me-block-title">시간대 × {view.matrix.contextName}</h2>
          <span className="phone-me-block-sub">승률(%)</span>
        </div>
        <div className="phone-me-matrix-scroll">
          <MatrixGrid columns={view.matrix.columns.length} rowHeaderWidth="56px" ariaLabel="시간대 진입 맥락 승률 교차표">
            <span className="phone-matrix-head" aria-hidden="true" />
            {view.matrix.columns.map((column) => (
              <span key={column.key} className="phone-matrix-head">
                {column.label}
              </span>
            ))}
            {view.matrix.rows.map((row) => (
              <Fragment key={row.id}>
                <span className="phone-me-matrix-rowhead">{row.label}</span>
                {row.cells.map((cell) => {
                  const selected = filter.kind === "cell" && filter.key === cell.key;
                  const display = cell.hidden || cell.winRate === null ? "·" : `${Math.round(cell.winRate)}`;
                  const ariaLabel = cell.count === 0
                    ? `${row.label} ${cell.colLabel} 매매 없음`
                    : cell.hidden
                      ? `${row.label} ${cell.colLabel} ${cell.count}건 표본 부족`
                      : `${row.label} ${cell.colLabel} 승률 ${Math.round(cell.winRate ?? 0)}% ${cell.count}건`;
                  return (
                    <MatrixCell
                      key={cell.key}
                      value={display}
                      tone={cell.tone}
                      intensity={cell.intensity}
                      empty={cell.hidden}
                      label={ariaLabel}
                      className={selected ? "phone-me-matrix-cell-active" : ""}
                      onClick={
                        cell.count > 0
                          ? () =>
                              setFilter((prev) =>
                                prev.kind === "cell" && prev.key === cell.key
                                  ? { kind: "none" }
                                  : {
                                      kind: "cell",
                                      key: cell.key,
                                      label: `${row.label} × ${cell.colLabel}`,
                                      tradeIds: cell.tradeIds,
                                    },
                              )
                          : undefined
                      }
                    />
                  );
                })}
              </Fragment>
            ))}
          </MatrixGrid>
        </div>
        <p className="phone-me-hint">
          칸을 누르면 해당 조건의 매매 목록을 봅니다. {view.matrix.minTrades}건 미만 칸은 숫자를 감춥니다.
        </p>
      </section>

      {filter.kind !== "none" && (
        <div className="phone-me-filter-bar" data-testid="phone-me-journal-filter">
          <span>
            {filter.kind === "day" ? `${dayShortLabel(filter.day)} 매매` : filter.label} · {visibleTrades.length}건
          </span>
          <button
            type="button"
            className="phone-me-filter-clear"
            onClick={() => setFilter({ kind: "none" })}
          >
            해제
          </button>
        </div>
      )}

      <section className="phone-me-block" aria-label="매매 목록" data-testid="phone-me-trade-list">
        <div className="phone-me-block-head">
          <h2 className="phone-me-block-title">매매 기록</h2>
          <span className="phone-me-block-sub">{visibleTrades.length}건</span>
        </div>
        <ul className="phone-me-list">
          {visibleTrades.map((trade) => {
            const pnl = tradeSummaryAmount(trade, afterCost);
            const ret = tradeRetPct(trade, afterCost);
            const tone = directionOfNumber(pnl);
            const arrow = pnl > 0 ? "▲ " : pnl < 0 ? "▼ " : "";
            return (
              <li key={trade.id} data-row={trade.id}>
                <button
                  type="button"
                  className="phone-me-list-row"
                  data-testid="phone-me-trade-row"
                  onClick={() => onSelectTrade?.(trade, today, afterCost)}
                >
                  <span className="phone-me-row-main">
                    <b className="phone-me-row-name">{trade.name}</b>
                    <span className="phone-me-row-sub">
                      {dayShortLabel(trade.exitDay)} {formatMinutes(trade.entryMin)} · {formatHoldDuration(trade)}
                    </span>
                  </span>
                  <span className="phone-me-row-right num">
                    <span className="phone-me-row-val" data-tone={tone}>
                      {formatCompactWon(pnl)}
                    </span>
                    <span className="phone-me-row-rate" data-tone={tone}>
                      {arrow}
                      {formatPct(ret, 2)}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <button type="button" className="phone-me-action-btn" onClick={onOpenJournalPage}>
        전체 매매 복기 열기
      </button>
    </div>
  );
}
