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
  dayShortLabel,
  formatCompactWon,
  formatMinutes,
  formatPct,
  formatWon,
  isPeriodAtToday,
  resolveNote,
  toneClass,
  tradePnl,
  tradeRetPct,
} from "./journalEngine";
import { SALE_STATUS_TEXT, salePnl, saleRetPct, salesMatchingFilters, type OpenSale, type SaleStatus } from "./realizedTrades";
import type { JournalPatternData } from "./journalPatternModel";
import { PhoneJournalPatternSection } from "./PhoneJournalPatternSection";
import { useJournalStore } from "./journalStore";
import { useJournalTags } from "./journalTags";
import { periodLabel as periodLabelOf } from "./pickedPeriod";
import {
  STYLE_SHORT,
  type JournalNote,
  type JournalPeriod,
  type JournalSummary,
  type JournalTrade,
} from "./journalTypes";
import {
  formatHoldMinutes,
  formatWhereWon,
  formatWinRate,
  WHERE_SESSIONS,
  WHERE_STYLES,
} from "./journalWhereModel";
import { PeriodPnlSection } from "./PeriodPnlSection";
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

interface DayBarEntry {
  readonly day: string;
  readonly pnl: number;
  readonly count: number;
}

interface HorizontalBarRow {
  readonly id: number;
  readonly label: string;
  readonly sub: string;
  readonly pnl: number;
  readonly count: number;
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

function toneCssClass(value: number): string {
  const tone = toneClass(value);
  if (tone === "up") return "phone-jrn-tone-up";
  if (tone === "dn") return "phone-jrn-tone-dn";
  return "phone-jrn-tone-flat";
}

function formatDayHeading(dayIso: string): string {
  const month = Number(dayIso.slice(5, 7));
  const day = Number(dayIso.slice(8, 10));
  return `${month}월 ${day}일`;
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
  const tfOverride = useJournalStore((s) => s.tf);
  const demoMode = useJournalStore((s) => s.demoMode);
  const storeNotes = useJournalStore((s) => s.notes);
  const notes = notesOverride ?? storeNotes;

  const setPeriodType = useJournalStore((s) => s.setPeriodType);
  const setPeriod = useJournalStore((s) => s.setPeriod);
  const stepPeriod = useJournalStore((s) => s.stepPeriod);
  const jumpToday = useJournalStore((s) => s.jumpToday);
  const toggleAfterCost = useJournalStore((s) => s.toggleAfterCost);
  const setFilter = useJournalStore((s) => s.setFilter);
  const toggleFilter = useJournalStore((s) => s.toggleFilter);
  const clearFilter = useJournalStore((s) => s.clearFilter);
  const setSort = useJournalStore((s) => s.setSort);
  const resetSort = useJournalStore((s) => s.resetSort);
  const setQuick = useJournalStore((s) => s.setQuick);
  const selectTrade = useJournalStore((s) => s.selectTrade);
  const selectGroup = useJournalStore((s) => s.selectGroup);
  const selection = useJournalStore((s) => s.selection);
  const setTf = useJournalStore((s) => s.setTf);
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

  const { shownKeys, nameOf } = useJournalTags();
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

  const dayBars = useMemo<readonly DayBarEntry[]>(() => {
    const byDay = new Map<string, { pnl: number; count: number }>();
    const add = (day: string, pnl: number) => {
      const prev = byDay.get(day) ?? { pnl: 0, count: 0 };
      byDay.set(day, { pnl: prev.pnl + pnl, count: prev.count + 1 });
    };
    for (const trade of visibleList) add(trade.exitDay, tradePnl(trade, afterCost));
    for (const sale of shownSales) add(sale.day, salePnl(sale, afterCost));
    return [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, entry]) => ({ day, pnl: entry.pnl, count: entry.count }));
  }, [visibleList, shownSales, afterCost]);

  const maxDayAbs = useMemo(
    () => Math.max(1, ...dayBars.map((entry) => Math.abs(entry.pnl))),
    [dayBars],
  );

  const spansMultiMonth = useMemo(() => {
    if (dayBars.length < 2) return false;
    return dayBars[0]!.day.slice(0, 7) !== dayBars[dayBars.length - 1]!.day.slice(0, 7);
  }, [dayBars]);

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
      const timeDiff = (a.exitOrd - b.exitOrd) * sortDir;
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
    return [...tradeRows, ...saleRows].sort((a, b) => (sort === "time" ? a.day.localeCompare(b.day) : a[sort] - b[sort]) * sortDir);
  }, [displayedTrades, shownSales, effectiveSelectedDay, sort, sortDir, afterCost]);

  const displayedHeld = useMemo(() => {
    const value = (trade: JournalTrade) => (sort === "time" ? trade.exitOrd : sort === "pnl" ? tradePnl(trade, afterCost) : tradeRetPct(trade, afterCost));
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

  const whenRows = useMemo<readonly HorizontalBarRow[]>(() => {
    const rows: HorizontalBarRow[] = [];
    for (const session of WHERE_SESSIONS) {
      const list = filteredTrades.filter((trade) => trade.entrySlot === session.idx);
      if (list.length === 0) continue;
      let pnl = 0;
      let wins = 0;
      for (const trade of list) {
        const p = tradePnl(trade, afterCost);
        pnl += p;
        if (p > 0) wins += 1;
      }
      rows.push({
        id: session.idx,
        label: session.short,
        sub: `${list.length}건 · ${formatWinRate((wins / list.length) * 100)}`,
        pnl,
        count: list.length,
      });
    }
    return rows;
  }, [filteredTrades, afterCost]);

  const styleRows = useMemo<readonly HorizontalBarRow[]>(() => {
    return WHERE_STYLES.map((style) => {
      const list = filteredTrades.filter((trade) => trade.styleIdx === style.idx);
      let pnl = 0;
      let wins = 0;
      for (const trade of list) {
        const p = tradePnl(trade, afterCost);
        pnl += p;
        if (p > 0) wins += 1;
      }
      return {
        id: style.idx,
        label: style.name,
        sub: list.length > 0 ? `${list.length}건 · ${formatWinRate((wins / list.length) * 100)}` : "0건",
        pnl,
        count: list.length,
      };
    }).filter((row) => row.count > 0);
  }, [filteredTrades, afterCost]);

  const maxWhenAbs = useMemo(() => Math.max(1, ...whenRows.map((row) => Math.abs(row.pnl))), [whenRows]);
  const maxStyleAbs = useMemo(() => Math.max(1, ...styleRows.map((row) => Math.abs(row.pnl))), [styleRows]);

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

  const heroTone = toneCssClass(heroSummary.net);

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
            <section className="phone-jrn-hero" data-testid="phone-journal-hero">
              <div className="phone-jrn-hero-top">
                <span className={`phone-jrn-hero-pnl ${heroTone}`}>
                  {`${formatWon(heroSummary.net)}원`}
                </span>
                <span className={`phone-jrn-hero-ret ${heroTone}`}>
                  {formatPct(heroSummary.retPct)}
                </span>
              </div>
              <p className="phone-jrn-hero-sub">
                {counting
                  ? `${afterCost ? "세후" : "세전"} 실현`
                  : `${afterCost ? "세후" : "세전"} 실현 · ${heroSummary.count}건 · ${heroSummary.wins}승 ${heroSummary.losses}패`}
              </p>
            </section>

            {activeTab === "trades" ? (
              <>
                {dayBars.length > 0 && (
                  <div
                    className="phone-jrn-day-bars"
                    role="group"
                    aria-label="일별 손익 막대"
                    data-testid="phone-journal-day-bars"
                  >
                    {dayBars.map((entry) => {
                      const ratio = Math.max(0.12, Math.abs(entry.pnl) / maxDayAbs);
                      const barHeightPct = Math.round(ratio * 100);
                      const tone = toneClass(entry.pnl);
                      const dayNum = spansMultiMonth
                        ? `${Number(entry.day.slice(5, 7))}/${Number(entry.day.slice(8, 10))}`
                        : String(Number(entry.day.slice(8, 10)));
                      const selected = effectiveSelectedDay === entry.day;
                      return (
                        <button
                          key={entry.day}
                          type="button"
                          className="phone-jrn-day-btn"
                          data-journal-day={entry.day}
                          aria-pressed={selected}
                          aria-label={`${formatDayHeading(entry.day)} ${formatWon(entry.pnl)}원`}
                          onClick={() =>
                            setSelectedDay((prev) => (prev === entry.day ? null : entry.day))
                          }
                        >
                          <span className="phone-jrn-day-track" aria-hidden="true">
                            <span
                              className="phone-jrn-day-bar"
                              data-tone={tone || "flat"}
                              style={{ height: `${barHeightPct}%` }}
                            />
                          </span>
                          <span className="phone-jrn-day-num">{dayNum}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {held.notice !== null && (
                  <p className="phone-jrn-hero-sub phone-jrn-held-failed" role="status">{held.notice}</p>
                )}
                {displayedHeld.length > 0 && (
                  <>
                    <div className="phone-jrn-sec-top">
                      <p className="phone-jrn-sec-title" data-testid="phone-journal-held-heading">{`보유 중 ${displayedHeld.length}건`}</p>
                      <span className="phone-jrn-sec-title">
                        {"평가손익 "}
                        <span className={toneCssClass(displayedHeldPnl)}>{`${formatWon(displayedHeldPnl)}원`}</span>
                      </span>
                    </div>
                    <div className="phone-jrn-trade-list">
                      {displayedHeld.map((trade) => {
                        const pnl = tradePnl(trade, afterCost);
                        const boughtDay = trade.entryDay === trade.exitDay && range[0] === range[1] ? "" : `${dayShortLabel(trade.entryDay)} `;
                        const firstTag = resolveNote(trade, notes).tags[0];
                        return (
                          <button
                            key={trade.id}
                            type="button"
                            className="phone-jrn-trade-row"
                            data-testid="phone-journal-held-row"
                            data-trade-id={trade.id}
                            onClick={() => handleOpenTrade(trade.id)}
                          >
                            <span className="phone-jrn-trade-left">
                              <span className="phone-jrn-trade-name">{trade.name}</span>
                              <span className="phone-jrn-trade-sub">
                                {`${boughtDay}${formatMinutes(trade.entryMin)}${trade.entryDay === trade.exitDay ? "에" : "부터"} 삼 · ${trade.qty.toLocaleString("ko-KR")}주${firstTag === undefined ? "" : ` · #${nameOf(firstTag)}`}`}
                              </span>
                            </span>
                            <span className={`phone-jrn-trade-right ${toneCssClass(pnl)}`}>
                              <span className="phone-jrn-trade-pnl">{`${formatWon(pnl)}원`}</span>
                              <span className="phone-jrn-trade-ret">{formatPct(tradeRetPct(trade, afterCost))}</span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}

                <div className="phone-jrn-sec-top">
                  <p className="phone-jrn-sec-title" data-testid="phone-journal-list-heading">
                    {effectiveSelectedDay !== null
                      ? counting ? formatDayHeading(effectiveSelectedDay) : `${formatDayHeading(effectiveSelectedDay)} · ${displayedTrades.length}건`
                      : counting ? "거래" : `거래 ${displayedTrades.length}건`}
                  </p>
                  {effectiveSelectedDay !== null && (
                    <button
                      type="button"
                      className="phone-jrn-clear-btn"
                      onClick={() => setSelectedDay(null)}
                    >
                      전체 보기
                    </button>
                  )}
                </div>

                {displayedRows.length === 0 && (displayedHeld.length > 0 || (held.notice !== null && pendingDays === 0 && !hasActiveFilter && effectiveSelectedDay === null)) ? null : displayedRows.length === 0 ? (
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
                ) : (
                  <div className="phone-jrn-trade-list" data-testid="phone-journal-trade-list">
                    {displayedRows.map((row) => {
                      const { pnl, ret } = row;
                      const toneCls = toneCssClass(pnl);
                      if (row.kind === "sale") {
                        const { sale } = row;
                        const status = saleStatusOf(sale);
                        const asked = status === "receiving" && selection?.kind === "group" && selection.key === sale.key;
                        return (
                          <button
                            key={`sale:${sale.key}`}
                            type="button"
                            className="phone-jrn-trade-row"
                            data-testid="phone-journal-sale-row"
                            onClick={() => selectGroup(sale.key)}
                          >
                            <span className="phone-jrn-trade-left">
                              <span className="phone-jrn-trade-name">{sale.name}</span>
                              <span className="phone-jrn-trade-sub">
                                {`${dayShortLabel(sale.day)} ${sale.qty.toLocaleString("ko-KR")}주 매도 · ${asked ? "이 날부터 받는 중" : SALE_STATUS_TEXT[status]}`}
                              </span>
                            </span>
                            <span className={`phone-jrn-trade-right ${toneCls}`}>
                              <span className="phone-jrn-trade-pnl">{`${formatWon(pnl)}원`}</span>
                              <span className="phone-jrn-trade-ret">{formatPct(ret)}</span>
                            </span>
                          </button>
                        );
                      }
                      const { trade } = row;
                      const timeText = trade.swing
                        ? `${dayShortLabel(trade.entryDay)}–${dayShortLabel(trade.exitDay)}`
                        : effectiveSelectedDay === null && range[0] !== range[1]
                          ? `${dayShortLabel(trade.exitDay)} ${formatMinutes(trade.entryMin)}–${formatMinutes(trade.exitMin)}`
                          : `${formatMinutes(trade.entryMin)}–${formatMinutes(trade.exitMin)}`;
                      const note = resolveNote(trade, notes);
                      const firstTag = note.tags[0];
                      const subParts = [timeText, STYLE_SHORT[trade.styleIdx]];
                      if (firstTag !== undefined) subParts.push(`#${nameOf(firstTag)}`);
                      return (
                        <button
                          key={trade.id}
                          type="button"
                          className="phone-jrn-trade-row"
                          data-testid="phone-journal-trade-row"
                          data-trade-id={trade.id}
                          onClick={() => handleOpenTrade(trade.id)}
                        >
                          <span className="phone-jrn-trade-left">
                            <span className="phone-jrn-trade-name">{trade.name}</span>
                            <span className="phone-jrn-trade-sub">{subParts.join(" · ")}</span>
                          </span>
                          <span className={`phone-jrn-trade-right ${toneCls}`}>
                            <span className="phone-jrn-trade-pnl">{`${formatWon(pnl)}원`}</span>
                            <span className="phone-jrn-trade-ret">{formatPct(ret)}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </>
            ) : counting && fillRequest === null && filteredTrades.length === 0 ? (
              <div className="phone-jrn-empty">
                <HistoryGapState gap="receiving" errorText={null} onRetry={onRetryHistory} />
              </div>
            ) : (
              <div className="phone-jrn-analytics" data-testid="phone-journal-analytics">
                {fillRequest === null && (
                  <>
                    <section className="phone-jrn-kpi-grid" data-testid="phone-journal-kpis">
                      <div className="phone-jrn-kpi-card">
                        <span className="phone-jrn-kpi-label">승률</span>
                        <span className="phone-jrn-kpi-val">
                          {summary.count > 0 ? `${summary.winRate.toFixed(1)}%` : "—"}
                        </span>
                      </div>
                      <div className="phone-jrn-kpi-card">
                        <span className="phone-jrn-kpi-label">손익비</span>
                        <span className="phone-jrn-kpi-val">
                          {summary.rr > 0
                            ? Number.isFinite(summary.rr)
                              ? summary.rr.toFixed(2)
                              : "∞"
                            : "—"}
                        </span>
                      </div>
                      <div className="phone-jrn-kpi-card">
                        <span className="phone-jrn-kpi-label">평균 수익</span>
                        <span className="phone-jrn-kpi-val phone-jrn-tone-up">
                          {summary.wins > 0 ? formatCompactWon(summary.avgWin) : "—"}
                        </span>
                      </div>
                      <div className="phone-jrn-kpi-card">
                        <span className="phone-jrn-kpi-label">평균 손실</span>
                        <span className="phone-jrn-kpi-val phone-jrn-tone-dn">
                          {summary.losses > 0 ? formatCompactWon(summary.avgLoss) : "—"}
                        </span>
                      </div>
                      <div className="phone-jrn-kpi-card">
                        <span className="phone-jrn-kpi-label">평균 보유</span>
                        <span className="phone-jrn-kpi-val">{formatHoldMinutes(avgHoldMin)}</span>
                      </div>
                      <div className="phone-jrn-kpi-card">
                        <span className="phone-jrn-kpi-label">비용</span>
                        <span className="phone-jrn-kpi-val">
                          {formatCompactWon(summary.cost, false)}
                        </span>
                      </div>
                    </section>

                    <section className="phone-jrn-bar-card" data-testid="phone-journal-when-bars">
                      <h2 className="phone-jrn-card-title">언제 벌었나</h2>
                      {whenRows.length === 0 ? (
                        <p className="phone-jrn-hero-sub">거래가 없습니다</p>
                      ) : (
                        <div className="phone-jrn-hbar-list">
                          {whenRows.map((row) => {
                            const pct = Math.max(6, Math.round((Math.abs(row.pnl) / maxWhenAbs) * 100));
                            const tone = toneClass(row.pnl);
                            return (
                              <button
                                key={row.id}
                                type="button"
                                className="phone-jrn-hbar-row"
                                aria-pressed={filters.slot === row.id}
                                onClick={() => toggleFilter("slot", row.id)}
                              >
                                <span className="phone-jrn-hbar-name">
                                  <span>{row.label}</span>
                                  <span className="phone-jrn-hbar-sub">{row.sub}</span>
                                </span>
                                <span className="phone-jrn-hbar-track" aria-hidden="true">
                                  <span
                                    className="phone-jrn-hbar-fill"
                                    data-tone={tone || "flat"}
                                    style={{ width: `${pct}%` }}
                                  />
                                </span>
                                <span className={`phone-jrn-hbar-val ${toneCssClass(row.pnl)}`}>
                                  {formatWhereWon(row.pnl)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </section>

                    <section className="phone-jrn-bar-card" data-testid="phone-journal-style-bars">
                      <h2 className="phone-jrn-card-title">어떻게 들어갔나</h2>
                      {styleRows.length === 0 ? (
                        <p className="phone-jrn-hero-sub">거래가 없습니다</p>
                      ) : (
                        <div className="phone-jrn-hbar-list">
                          {styleRows.map((row) => {
                            const pct = Math.max(6, Math.round((Math.abs(row.pnl) / maxStyleAbs) * 100));
                            const tone = toneClass(row.pnl);
                            return (
                              <button
                                key={row.id}
                                type="button"
                                className="phone-jrn-hbar-row"
                                aria-pressed={filters.style === row.id}
                                onClick={() => toggleFilter("style", row.id)}
                              >
                                <span className="phone-jrn-hbar-name">
                                  <span>{row.label}</span>
                                  <span className="phone-jrn-hbar-sub">{row.sub}</span>
                                </span>
                                <span className="phone-jrn-hbar-track" aria-hidden="true">
                                  <span
                                    className="phone-jrn-hbar-fill"
                                    data-tone={tone || "flat"}
                                    style={{ width: `${pct}%` }}
                                  />
                                </span>
                                <span className={`phone-jrn-hbar-val ${toneCssClass(row.pnl)}`}>
                                  {formatWhereWon(row.pnl)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  </>
                )}

                <div className="phone-jrn-embedded">
                  <PeriodPnlSection
                    allTrades={allTrades}
                    filteredTrades={filteredTrades}
                    sales={allFilteredSales}
                    counting={counting}
                    summary={summary}
                    range={range}
                    today={today}
                    onJumpToPeriod={handleJumpToPeriod}
                  />
                  {fillRequest === null && (
                    <PhoneJournalPatternSection
                      periodTrades={periodTrades}
                      pattern={pattern}
                      filteredListCount={visibleList.length}
                      onScrollTop={scrollTop}
                    />
                  )}
                </div>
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
        today={today}
        afterCost={afterCost}
        tfOverride={tfOverride}
        notes={notes}
        noteSaveStateOf={noteSaveStateOf}
        forensicsItems={forensicsItems}
        forensicsLoading={forensicsLoading}
        onClose={() => setSheet(null)}
        onSetTf={setTf}
        onSaveMemo={handleSaveMemo}
        onToggleTag={handleToggleTag}
        onFlushMemo={onFlushMemo}
      />
    </div>
  );
}
