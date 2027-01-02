import { scrollBehavior } from "../../lib/motion";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ExecutionForensic } from "../../api/generated/ExecutionForensic";
import { ChevronIcon, FunnelIcon } from "../../ui/icons";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { PhoneHeaderPortal } from "../phone-shell/headerPortal";
import { usePhoneViews } from "../phone-shell/phoneViews";
import { heldPnl, NO_HELD, soldAlongside, type HeldInPeriod } from "./heldTrades";
import { AllFillsButton, type FillRequest } from "./AllFillsRequest";
import { HistoryGapState, type HistoryGap } from "./HistoryGapState";
import {
  aggregateSummary,
  formatCompactWon,
  formatPct,
  formatWon,
  isPeriodAtToday,
  resolveNote,
  tradePnl,
  tradeRetPct,
} from "./journalEngine";
import { salePnl, saleRetPct, salesMatchingFilters, summaryWithSales, type OpenSale, type SaleStatus } from "./realizedTrades";
import type { JournalPatternData } from "./journalPatternModel";
import { PhoneJournalPatternSection } from "./PhoneJournalPatternSection";
import { useJournalStore } from "./journalStore";
import { ordinalOfDay } from "./symbolRows";
import { useJournalTags } from "./journalTags";
import { periodLabel as periodLabelOf } from "./pickedPeriod";
import {
  type JournalNote,
  type JournalPeriod,
  type JournalSummary,
  type JournalTrade,
} from "./journalTypes";
import {
  formatHoldMinutes,
  WHERE_SESSIONS,
  WHERE_STYLES,
} from "./journalWhereModel";
import { PeriodPnlSection } from "./PeriodPnlSection";
import { PhoneJournalFold } from "./PhoneJournalFold";
import {
  PhoneJournalAxisTable,
  PhoneJournalDays,
  PhoneJournalTradeTable,
  toneCssClass,
  type PhoneJournalGroup,
  type PhoneJournalRow,
} from "./PhoneJournalTables";
import {
  PhoneJournalFilterSheet,
  PhoneJournalPeriodSheet,
  PhoneJournalTradeSheet,
} from "./PhoneJournalSheets";
import { PastUnavailableNotice, TodayOnlyNotice } from "./TodayOnlyNotice";
import type { NoteSaveState } from "./usePublicJournalNotes";

export type PhoneJournalTab = "trades" | "analytics";

const PHONE_JOURNAL_VIEWS: readonly { readonly id: PhoneJournalTab; readonly label: string }[] = [
  { id: "trades", label: "거래" },
  { id: "analytics", label: "분석" },
];

export type PhoneJournalSheet =
  | { readonly kind: "period" }
  | { readonly kind: "filter" }
  | { readonly kind: "trade"; readonly tradeId: string }
  | null;

const NO_SALES: readonly OpenSale[] = [];
const unmatchedSale = (): SaleStatus => "unmatched";

interface AnalyticsEntry {
  readonly day: string;
  readonly pnl: number;
}

export interface PhoneJournalViewProps {
  readonly initialTab: PhoneJournalTab;
  readonly allTrades: readonly JournalTrade[];
  readonly periodTrades: readonly JournalTrade[];
  readonly filteredTrades: readonly JournalTrade[];
  readonly visibleList: readonly JournalTrade[];
  readonly held?: HeldInPeriod;
  readonly sales?: readonly OpenSale[];
  readonly saleStatusOf?: (sale: OpenSale) => SaleStatus;
  readonly counting?: boolean;
  readonly fillRequest?: FillRequest | null;
  readonly summary: JournalSummary;
  readonly range: readonly [string, string];
  readonly today: string;
  readonly hasRealTrades: boolean;
  readonly isSyncingHistory: boolean;
  readonly pendingDays: number;
  readonly historyError: string | null;
  readonly historyGap: HistoryGap | null;
  readonly initialErrorText: string;
  readonly todayOnly: boolean;
  readonly pastCutBefore: string | null;
  readonly isInitialLoading: boolean;
  readonly isInitialError: boolean;
  readonly onRetryHistory: () => void;
  readonly pattern: JournalPatternData;
  readonly notesOverride?: Record<string, JournalNote>;
  readonly noteSaveStateOf?: (tradeId: string) => NoteSaveState;
  readonly onSaveMemo?: (trade: JournalTrade, memo: string, fallbackTags: readonly string[]) => void;
  readonly onToggleTradeTag?: (
    trade: JournalTrade,
    tag: string,
    fallbackMemo: string,
    fallbackTags: readonly string[],
  ) => void;
  readonly onFlushMemo?: () => void;
  readonly forensicsItems?: readonly ExecutionForensic[];
  readonly forensicsLoading?: boolean;
}

function formatDayHeading(dayIso: string): string {
  return `${Number(dayIso.slice(5, 7))}월 ${Number(dayIso.slice(8, 10))}일`;
}

function groupOf(key: string, label: string, trades: readonly JournalTrade[], afterCost: boolean): PhoneJournalGroup {
  let pnl = 0;
  let wins = 0;
  for (const trade of trades) {
    const value = tradePnl(trade, afterCost);
    pnl += value;
    if (value > 0) wins += 1;
  }
  return { key, label, count: trades.length, wins, pnl };
}

export function PhoneJournalView({
  initialTab,
  allTrades,
  periodTrades,
  filteredTrades,
  visibleList,
  held = NO_HELD,
  sales = NO_SALES,
  saleStatusOf = unmatchedSale,
  counting = false,
  fillRequest = null,
  summary,
  range,
  today,
  hasRealTrades,
  pendingDays,
  historyError,
  historyGap,
  initialErrorText,
  todayOnly,
  pastCutBefore,
  isInitialLoading,
  isInitialError,
  onRetryHistory,
  pattern,
  notesOverride,
  noteSaveStateOf,
  onSaveMemo,
  onToggleTradeTag,
  onFlushMemo,
  forensicsItems = [],
  forensicsLoading = false,
}: PhoneJournalViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [activeTab, setActiveTab] = useState<PhoneJournalTab>(initialTab);
  const [sheet, setSheet] = useState<PhoneJournalSheet>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);
  const openDefaultPeriod = useJournalStore((s) => s.openDefaultPeriod);
  useLayoutEffect(() => {
    openDefaultPeriod(activeTab === "analytics" ? "month" : "day");
  }, [activeTab, openDefaultPeriod]);
  usePhoneViews({
    label: "매매 복기 보기",
    items: PHONE_JOURNAL_VIEWS,
    activeId: activeTab,
    onSelect: (id) => setActiveTab(id === "analytics" ? "analytics" : "trades"),
  });

  useEffect(() => {
    setSelectedDay(null);
  }, [range[0], range[1]]);

  const period = useJournalStore((s) => s.period);
  const afterCost = useJournalStore((s) => s.afterCost);
  const filters = useJournalStore((s) => s.filters);
  const sort = useJournalStore((s) => s.sort);
  const sortDir = useJournalStore((s) => s.sortDir);
  const quick = useJournalStore((s) => s.quick);
  const demoMode = useJournalStore((s) => s.demoMode);
  const storeNotes = useJournalStore((s) => s.notes);
  const notes = notesOverride ?? storeNotes;

  const setPeriodType = useJournalStore((s) => s.setPeriodType);
  const setPeriod = useJournalStore((s) => s.setPeriod);
  const stepPeriod = useJournalStore((s) => s.stepPeriod);
  const jumpToday = useJournalStore((s) => s.jumpToday);
  const toggleAfterCost = useJournalStore((s) => s.toggleAfterCost);
  const setFilter = useJournalStore((s) => s.setFilter);
  const clearFilter = useJournalStore((s) => s.clearFilter);
  const setSort = useJournalStore((s) => s.setSort);
  const resetSort = useJournalStore((s) => s.resetSort);
  const setQuick = useJournalStore((s) => s.setQuick);
  const selectTrade = useJournalStore((s) => s.selectTrade);
  const selectGroup = useJournalStore((s) => s.selectGroup);
  const setDemoMode = useJournalStore((s) => s.setDemoMode);
  const saveMemoStore = useJournalStore((s) => s.saveMemo);
  const toggleTradeTagStore = useJournalStore((s) => s.toggleTradeTag);

  const periodLabel = useMemo(() => periodLabelOf(period, range, today), [period, range, today]);
  const isAtToday = isPeriodAtToday(period, range, today);

  const heroSummary = useMemo(
    () => (quick === "all" ? summary : aggregateSummary(visibleList, afterCost)),
    [quick, summary, visibleList, afterCost],
  );


  const hasActiveFilter = useMemo(
    () =>
      Object.values(filters).some((value) => value !== null) ||
      quick !== "all" ||
      sort !== "time" ||
      sortDir !== -1,
    [filters, quick, sort, sortDir],
  );

  const symbolNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const trade of allTrades) map.set(trade.code, trade.name);
    return map;
  }, [allTrades]);

  const periodSymbols = useMemo(() => {
    const map = new Map<string, string>();
    for (const trade of [...periodTrades, ...held.period]) map.set(trade.code, trade.name);
    if (filters.sym !== null && !map.has(filters.sym)) {
      map.set(filters.sym, symbolNames.get(filters.sym) ?? filters.sym);
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], "ko"));
  }, [periodTrades, held.period, filters.sym, symbolNames]);

  const { shownKeys } = useJournalTags();
  const availableTags = useMemo(() => {
    const set = new Set<string>(shownKeys);
    for (const trade of [...periodTrades, ...held.period]) {
      for (const tg of resolveNote(trade, notes).tags) set.add(tg);
    }
    if (filters.tag !== null) set.add(filters.tag);
    return [...set];
  }, [shownKeys, periodTrades, held.period, notes, filters.tag]);

  const allFilteredSales = useMemo(() => salesMatchingFilters(sales, filters, "all"), [sales, filters]);
  const shownSales = useMemo(() => salesMatchingFilters(sales, filters, quick), [sales, filters, quick]);

  const dayBars = useMemo<readonly AnalyticsEntry[]>(() => {
    const byDay = new Map<string, number>();
    const add = (day: string, pnl: number) => byDay.set(day, (byDay.get(day) ?? 0) + pnl);
    for (const trade of visibleList) add(trade.exitDay, tradePnl(trade, afterCost));
    for (const sale of shownSales) add(sale.day, salePnl(sale, afterCost));
    return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, pnl]) => ({ day, pnl }));
  }, [visibleList, shownSales, afterCost]);

  const sortedTrades = useMemo(() => {
    const copy = visibleList.slice();
    copy.sort((a, b) => {
      if (sort === "pnl") {
        const diff = (tradePnl(a, afterCost) - tradePnl(b, afterCost)) * sortDir;
        if (diff !== 0) return diff;
      } else if (sort === "ret") {
        const diff = (tradeRetPct(a, afterCost) - tradeRetPct(b, afterCost)) * sortDir;
        if (diff !== 0) return diff;
      }
      const timeDiff = (a.entryOrd - b.entryOrd) * sortDir;
      return timeDiff !== 0 ? timeDiff : a.id.localeCompare(b.id);
    });
    return copy;
  }, [visibleList, sort, sortDir, afterCost]);

  const effectiveSelectedDay = useMemo(
    () => (selectedDay !== null && dayBars.some((entry) => entry.day === selectedDay) ? selectedDay : null),
    [selectedDay, dayBars],
  );

  const displayedTrades = useMemo(
    () =>
      effectiveSelectedDay === null
        ? sortedTrades
        : sortedTrades.filter((trade) => trade.exitDay === effectiveSelectedDay),
    [sortedTrades, effectiveSelectedDay],
  );

  const displayedRows = useMemo(() => {
    const tradeRows = displayedTrades.map((trade) => ({ kind: "trade", day: trade.exitDay, pnl: tradePnl(trade, afterCost), ret: tradeRetPct(trade, afterCost), trade }) as const);
    const saleRows = shownSales
      .filter((sale) => effectiveSelectedDay === null || sale.day === effectiveSelectedDay)
      .map((sale) => ({ kind: "sale", day: sale.day, pnl: salePnl(sale, afterCost), ret: saleRetPct(sale, afterCost), sale }) as const);
    if (saleRows.length === 0) return tradeRows;
    const boughtAt = (row: (typeof tradeRows)[number] | (typeof saleRows)[number]) => (row.kind === "trade" ? row.trade.entryOrd : ordinalOfDay(row.day));
    return [...tradeRows, ...saleRows].sort((a, b) => (sort === "time" ? boughtAt(a) - boughtAt(b) : a[sort] - b[sort]) * sortDir);
  }, [displayedTrades, shownSales, effectiveSelectedDay, sort, sortDir, afterCost]);

  const displayedHeld = useMemo(() => {
    const value = (trade: JournalTrade) => (sort === "time" ? trade.entryOrd : sort === "pnl" ? tradePnl(trade, afterCost) : tradeRetPct(trade, afterCost));
    return held.visible
      .filter((trade) => effectiveSelectedDay === null || trade.exitDay === effectiveSelectedDay)
      .sort((a, b) => (value(a) - value(b)) * sortDir);
  }, [held.visible, effectiveSelectedDay, sort, sortDir, afterCost]);
  const displayedHeldPnl = heldPnl(displayedHeld, afterCost);

  const activeSheetTrade = useMemo(() => {
    if (sheet?.kind !== "trade") return null;
    return [...allTrades, ...held.period].find((trade) => trade.id === sheet.tradeId) ?? null;
  }, [sheet, allTrades, held.period]);

  const avgHoldMin = useMemo(() => {
    if (filteredTrades.length === 0) return null;
    const total = filteredTrades.reduce((acc, trade) => acc + trade.holdMin, 0);
    return total / filteredTrades.length;
  }, [filteredTrades]);

  const slotGroups = useMemo(
    () =>
      WHERE_SESSIONS.map((session) =>
        groupOf(String(session.idx), session.short, filteredTrades.filter((trade) => trade.entrySlot === session.idx), afterCost),
      ).filter((group) => group.count > 0),
    [filteredTrades, afterCost],
  );

  const styleGroups = useMemo(
    () =>
      WHERE_STYLES.map((style) =>
        groupOf(String(style.idx), style.name, filteredTrades.filter((trade) => trade.styleIdx === style.idx), afterCost),
      ).filter((group) => group.count > 0),
    [filteredTrades, afterCost],
  );

  const dayGroups = useMemo(() => {
    const byDay = new Map<string, { count: number; wins: number; pnl: number }>();
    const add = (day: string, pnl: number) => {
      const prev = byDay.get(day) ?? { count: 0, wins: 0, pnl: 0 };
      byDay.set(day, { count: prev.count + 1, wins: prev.wins + (pnl > 0 ? 1 : 0), pnl: prev.pnl + pnl });
    };
    for (const trade of filteredTrades) add(trade.exitDay, tradePnl(trade, afterCost));
    for (const sale of allFilteredSales) add(sale.day, salePnl(sale, afterCost));
    return [...byDay.entries()]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([day, entry]) => ({ key: day, label: `${day.slice(5, 7)}.${day.slice(8, 10)}`, ...entry }));
  }, [filteredTrades, allFilteredSales, afterCost]);

  const tableRows = useMemo<readonly PhoneJournalRow[]>(() => {
    const heldRows: PhoneJournalRow[] = displayedHeld.map((trade) => ({ kind: "held", trade }));
    const closedRows: PhoneJournalRow[] = displayedRows.map((row) =>
      row.kind === "sale" ? { kind: "sale", sale: row.sale } : { kind: "trade", trade: row.trade, pnl: row.pnl, ret: row.ret },
    );
    if (heldRows.length === 0) return closedRows;
    const head: PhoneJournalRow = { kind: "held-group", count: heldRows.length, pnl: displayedHeldPnl };
    return closedRows.length === 0
      ? [head, ...heldRows]
      : [head, ...heldRows, { kind: "closed-group" }, ...closedRows];
  }, [displayedHeld, displayedRows, displayedHeldPnl]);

  const daySummary = useMemo(() => {
    if (effectiveSelectedDay === null) return heroSummary;
    return summaryWithSales(
      aggregateSummary(displayedTrades, afterCost),
      shownSales.filter((sale) => sale.day === effectiveSelectedDay),
      afterCost,
    );
  }, [effectiveSelectedDay, heroSummary, displayedTrades, shownSales, afterCost]);

  const periodSection = (
    <PeriodPnlSection
      allTrades={allTrades}
      filteredTrades={filteredTrades}
      sales={allFilteredSales}
      counting={counting}
      summary={summary}
      range={range}
      today={today}
      onJumpToPeriod={(next) => handleJumpToPeriod(next)}
    />
  );

  const scrollTop = () => {
    scrollRef.current?.scrollTo({ top: 0, behavior: scrollBehavior() });
  };

  const handleOpenTrade = (tradeId: string) => {
    selectTrade(tradeId);
    setSheet({ kind: "trade", tradeId });
  };

  const handleSaveMemo = (trade: JournalTrade, memo: string) => {
    if (onSaveMemo !== undefined) {
      onSaveMemo(trade, memo, trade.defaultTags);
    } else {
      saveMemoStore(trade.id, memo, resolveNote(trade, notes).tags);
    }
  };

  const handleToggleTag = (trade: JournalTrade, tag: string) => {
    if (onToggleTradeTag !== undefined) {
      onToggleTradeTag(trade, tag, trade.defaultMemo, trade.defaultTags);
    } else {
      const note = resolveNote(trade, notes);
      toggleTradeTagStore(trade.id, tag, note.memo, note.tags);
    }
  };

  const handleResetFilters = () => {
    clearFilter("*");
    setSelectedDay(null);
    resetSort();
  };

  const handleJumpToPeriod = (nextPeriod: JournalPeriod) => {
    setPeriod(nextPeriod);
    setActiveTab("trades");
  };

  const shownSummary = activeTab === "trades" ? daySummary : heroSummary;
  const heroTone = toneCssClass(shownSummary.net);
  const costLabel = afterCost ? "세후" : "세전";
  const countLabel =
    effectiveSelectedDay !== null
      ? counting ? formatDayHeading(effectiveSelectedDay) : `${formatDayHeading(effectiveSelectedDay)} · ${displayedTrades.length}건`
      : counting ? "거래" : `거래 ${displayedTrades.length}건`;
  const hero = (
    <section className="phone-jrn-hero" data-testid="phone-journal-hero">
      <span className={`phone-jrn-hero-pnl ${heroTone}`}>{`${formatWon(shownSummary.net)}원`}</span>
      <span className={`phone-jrn-hero-ret ${heroTone}`}>{formatPct(shownSummary.retPct)}</span>
      <span className="phone-jrn-hero-sub">
        {activeTab === "trades" ? (
          <>
            <span data-testid="phone-journal-list-heading">{countLabel}</span>
            {!counting && ` · ${shownSummary.wins}승 ${shownSummary.losses}패`}
            {` · ${costLabel}`}
          </>
        ) : counting ? (
          `${costLabel} 실현`
        ) : (
          `${costLabel} 실현 · ${shownSummary.count}건 · ${shownSummary.wins}승 ${shownSummary.losses}패`
        )}
      </span>
      {activeTab === "trades" && effectiveSelectedDay !== null && (
        <button type="button" className="phone-jrn-clear-btn" onClick={() => setSelectedDay(null)}>
          전체 보기
        </button>
      )}
    </section>
  );

  return (
    <div className="phone-shell-screen phone-jrn-root" data-testid="journal-page">
      <PhoneHeaderPortal
        owner="journal"
        titleSlot={
          <button
            type="button"
            className="phone-jrn-period-btn"
            aria-haspopup="dialog"
            data-testid="phone-journal-period-trigger"
            onClick={() => setSheet({ kind: "period" })}
          >
            <span className="phone-jrn-period-text">{periodLabel}</span>
            <ChevronIcon size={16} />
          </button>
        }
        actions={
          <button
            type="button"
            className="phone-shell-icon-btn phone-jrn-filter-btn"
            aria-label="종목과 태그로 거르기"
            aria-haspopup="dialog"
            aria-pressed={hasActiveFilter}
            data-active={hasActiveFilter ? "true" : undefined}
            data-testid="phone-journal-filter-trigger"
            onClick={() => setSheet({ kind: "filter" })}
          >
            <FunnelIcon size={18} />
          </button>
        }
      />

      <div ref={scrollRef} className="phone-shell-scroll">
        {pastCutBefore !== null && <PastUnavailableNotice before={pastCutBefore} />}
        {historyError !== null && !isInitialError && historyGap !== "failed" && (
          <div className="phone-jrn-banner" role="alert">
            <span>{historyError}</span>
            <button type="button" className="phone-jrn-clear-btn" onClick={onRetryHistory}>
              다시 시도
            </button>
          </div>
        )}

        {pendingDays > 0 && historyError === null && (
          <div className="phone-jrn-hero">
            <p className="phone-jrn-hero-sub" data-testid="phone-journal-sync-status">
              {`과거 체결 불러오는 중 (${pendingDays}일 남음)`}
            </p>
          </div>
        )}

        {fillRequest !== null && historyGap === null && (
          <div className="phone-jrn-banner">
            <span>누른 거래의 체결만 받습니다</span>
            <AllFillsButton request={fillRequest} className="phone-jrn-clear-btn" />
          </div>
        )}

        {todayOnly ? (
          <TodayOnlyNotice onToday={() => setPeriod({ type: "day", anchor: today })} />
        ) : isInitialLoading ? (
          <div className="phone-jrn-empty">
            <Skeleton label="매매 복기 데이터를 불러오는 중" rows={6} />
          </div>
        ) : isInitialError ? (
          <div className="phone-jrn-empty">
            <ErrorState message={initialErrorText} retry={onRetryHistory} />
          </div>
        ) : historyGap !== null ? (
          <div className="phone-jrn-empty">
            <HistoryGapState gap={historyGap} errorText={historyError} onRetry={onRetryHistory} />
          </div>
        ) : (
          <>
            {activeTab === "trades" ? (
              <>
                {dayBars.length > 1 && (
                  <PhoneJournalDays
                    days={dayBars}
                    selected={effectiveSelectedDay}
                    onSelect={(day) => setSelectedDay((prev) => (prev === day ? null : day))}
                  />
                )}
                {hero}
                {held.notice !== null && (
                  <p className="phone-jrn-held-failed" role="status">{held.notice}</p>
                )}
                {tableRows.length > 0 && (
                  <div data-testid="phone-journal-trade-list">
                    <PhoneJournalTradeTable
                      rows={tableRows}
                      dated={range[0] !== range[1] && effectiveSelectedDay === null}
                      saleStatusOf={saleStatusOf}
                      onOpenTrade={handleOpenTrade}
                      onOpenSale={selectGroup}
                    />
                  </div>
                )}
                {displayedRows.length === 0 &&
                  displayedHeld.length === 0 &&
                  !(held.notice !== null && pendingDays === 0 && !hasActiveFilter && effectiveSelectedDay === null) && (
                  <div className="phone-jrn-empty">
                    <EmptyState
                      kind={pendingDays > 0 ? "waiting" : "none"}
                      title={
                        pendingDays > 0
                          ? "체결 내역을 불러오는 중입니다"
                          : hasActiveFilter || effectiveSelectedDay !== null
                            ? "조건에 맞는 거래가 없습니다"
                            : "이 기간에 완료된 거래가 없습니다"
                      }
                    />
                    <div className="phone-jrn-empty-actions">
                      {(hasActiveFilter || effectiveSelectedDay !== null) && (
                        <button
                          type="button"
                          className="phone-jrn-action-btn"
                          onClick={handleResetFilters}
                        >
                          필터 초기화
                        </button>
                      )}
                      {!hasRealTrades && !demoMode && (
                        <button
                          type="button"
                          className="phone-jrn-action-btn"
                          onClick={() => setDemoMode(true)}
                        >
                          예시 데이터 보기
                        </button>
                      )}
                    </div>
                  </div>
                  )}
              </>
            ) : counting && fillRequest === null && filteredTrades.length === 0 ? (
              <>
                {hero}
                <div className="phone-jrn-empty">
                  <HistoryGapState gap="receiving" errorText={null} onRetry={onRetryHistory} />
                </div>
              </>
            ) : (
              <div className="phone-jrn-analytics" data-testid="phone-journal-analytics">
                {hero}
                {fillRequest === null && (
                  <>
                    <dl className="phone-jrn-kv" data-testid="phone-journal-kpis">
                      <div>
                        <dt>승률</dt>
                        <dd>{summary.count > 0 ? `${summary.winRate.toFixed(1)}%` : "—"}</dd>
                      </div>
                      <div>
                        <dt>손익비</dt>
                        <dd>{summary.rr > 0 ? (Number.isFinite(summary.rr) ? summary.rr.toFixed(2) : "∞") : "—"}</dd>
                      </div>
                      <div>
                        <dt>평균 수익</dt>
                        <dd className="phone-jrn-tone-up">{summary.wins > 0 ? formatCompactWon(summary.avgWin) : "—"}</dd>
                      </div>
                      <div>
                        <dt>평균 손실</dt>
                        <dd className="phone-jrn-tone-dn">{summary.losses > 0 ? formatCompactWon(summary.avgLoss) : "—"}</dd>
                      </div>
                      <div>
                        <dt>평균 보유</dt>
                        <dd>{formatHoldMinutes(avgHoldMin)}</dd>
                      </div>
                      <div>
                        <dt>비용</dt>
                        <dd>{formatCompactWon(summary.cost, false)}</dd>
                      </div>
                    </dl>
                    <PhoneJournalAxisTable
                      slots={slotGroups}
                      styles={styleGroups}
                      days={dayGroups}
                      periodTrades={periodTrades}
                      pattern={pattern}
                      onPickDay={(day) => handleJumpToPeriod({ type: "day", anchor: day })}
                    />
                  </>
                )}

                {fillRequest !== null ? (
                  <div className="phone-jrn-embedded">{periodSection}</div>
                ) : (
                  <>
                    <PhoneJournalFold label="기간별 손익 자세히">
                      <div className="phone-jrn-embedded">{periodSection}</div>
                    </PhoneJournalFold>
                    <PhoneJournalFold label="매매패턴 자세히">
                      <div className="phone-jrn-embedded">
                        <PhoneJournalPatternSection
                          periodTrades={periodTrades}
                          pattern={pattern}
                          filteredListCount={visibleList.length}
                          onScrollTop={scrollTop}
                        />
                      </div>
                    </PhoneJournalFold>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <PhoneJournalPeriodSheet
        open={sheet?.kind === "period"}
        period={period}
        periodLabel={periodLabel}
        isAtToday={isAtToday}
        afterCost={afterCost}
        onClose={() => setSheet(null)}
        onSetPeriodType={(type) => setPeriodType(type)}
        onStepPeriod={(dir) => stepPeriod(dir, today)}
        onJumpToday={() => jumpToday(today)}
        onToggleAfterCost={toggleAfterCost}
      />

      <PhoneJournalFilterSheet
        open={sheet?.kind === "filter"}
        filters={filters}
        quick={quick}
        sort={sort}
        sortDir={sortDir}
        symbols={periodSymbols}
        tags={availableTags}
        onClose={() => setSheet(null)}
        onSetSymbol={(code) => setFilter("sym", code)}
        onSetTag={(tag) => setFilter("tag", tag)}
        onSetQuick={setQuick}
        onSetSort={setSort}
        onResetAll={handleResetFilters}
      />

      <PhoneJournalTradeSheet
        trade={activeSheetTrade}
        soldAlongside={activeSheetTrade?.held === undefined ? 0 : soldAlongside(activeSheetTrade, allTrades)}
        afterCost={afterCost}
        notes={notes}
        noteSaveStateOf={noteSaveStateOf}
        forensicsItems={forensicsItems}
        forensicsLoading={forensicsLoading}
        onClose={() => setSheet(null)}
        onSaveMemo={handleSaveMemo}
        onToggleTag={handleToggleTag}
        onFlushMemo={onFlushMemo}
      />
    </div>
  );
}
