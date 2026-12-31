import { PATTERN_CONDITIONS } from "./journalPatternConditions";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useOrdersStatus } from "../../session/system";
import { useQueryClient } from "@tanstack/react-query";
import { addDays, enumerateDays, isWeekday } from "../../journal/historyPlan";
import { missesSoldDay, realizedWindows, type DayRange } from "../../journal/realizedSales";
import { useEntryContexts, useTradingExecutionHistory } from "../../journal/journalQueries";
import { useExecutionForensics } from "../../journal/tradingApi";
import { useHasOrderableAccount } from "../order/KeyGate";
import { usePublicMode } from "../../api/serverMode";
import { ordersRuntime } from "../../orders/start";
import { useOrderAccount } from "../order/useOrderAccount";
import { ErrorState, Skeleton } from "../overlay/State";
import { PageFrame } from "../pages/PageFrame";
import type { FillRequest } from "./AllFillsRequest";
import { fillRuns } from "./fillRuns";
import { latestTradedDay, matchesHeldFilter, openingDay, withHeldNotes } from "./heldTrades";
import { useHeldTrades } from "./useHeldTrades";
import { REALIZED_SALES_QUERY_KEY, useRealizedSales } from "./useRealizedSales";
import type { HistoryGap } from "./HistoryGapState";
import { JournalAnalyticsView } from "./JournalAnalyticsView";
import {
  aggregateSummary,
  buildRoundTrips,
  computeHistoryQueryRange,
  computePeriodRange,
  formatUtcMsToDay,
  generateDemoTrades,
  matchTradeFilter,
  parseDayUtcMs,
  todayKstIso,
} from "./journalEngine";
import { combineDayExecutionsWithForensics, normalizeDayString } from "./journalNotes";
import { buildPatternReadings, patternIndexOf, type PatternStatus } from "./journalPatternModel";
import { useJournalStore } from "./journalStore";
import type { JournalTrade } from "./journalTypes";
import { openSales, salesMatchingFilters, summaryWithSales, withRealizedCosts, type OpenSale, type SaleStatus } from "./realizedTrades";
import { isReviewed, matchesQuick } from "./review";
import { type JournalTab, journalTabOf, JournalTabs } from "./JournalTabs";
import { JournalReviewView } from "./JournalReviewView";
import { JournalStudioView } from "./JournalStudioView";
import { PhoneJournalView } from "./PhoneJournalView";
import {
  isTodayOnlyError,
  PUBLIC_HISTORY_ERROR_TEXT,
  PublicNoKeyNotice,
  TodayOnlyNotice,
  PastUnavailableNotice,
} from "./TodayOnlyNotice";
import { usePendingDaysBackfill } from "./usePendingDaysBackfill";
import { usePublicJournalNotes } from "./usePublicJournalNotes";
import "./journalPage.css";
import "./journalReview.css";

const NO_SALES: readonly OpenSale[] = [];
const NO_TRADES: readonly JournalTrade[] = [];
const BUY_LOOKBACK_DAYS = 14;
const PAGE_TITLE: Readonly<Record<JournalTab, string>> = { studio: "매매 복기", review: "복기 분석", analytics: "수익 분석" };

function daysAround(picked: string | null): DayRange | null {
  if (picked === null) return null;
  if (picked.length === 10) return [addDays(picked, -BUY_LOOKBACK_DAYS), picked];
  const [from, to] = computePeriodRange({ type: "month", anchor: `${picked}-01` }, [], picked);
  return [addDays(from, -BUY_LOOKBACK_DAYS), to];
}

interface AccumulatedHistory {
  readonly accountKey: string;
  readonly days: ReadonlyMap<string, readonly TradingExecution[]>;
  readonly received: ReadonlySet<string>;
}

interface ContentProps {
  readonly tab: JournalTab;
  readonly publicMode: boolean;
  readonly desktop: boolean;
}

function PhoneJournalNoKey() {
  return (
    <div className="phone-shell-screen phone-jrn-root" data-testid="journal-page">
      <div className="phone-shell-scroll">
        <PublicNoKeyNotice />
      </div>
    </div>
  );
}

export function JournalPage() {
  const { pathname } = useLocation();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const tab = journalTabOf(pathname);
  const pageTitle = PAGE_TITLE[tab];
  const publicMode = usePublicMode();
  const demoMode = useJournalStore((s) => s.demoMode);
  const keyConnected = useHasOrderableAccount();

  if (publicMode && !keyConnected && !demoMode) {
    if (!desktop) {
      return <PhoneJournalNoKey />;
    }
    return (
      <PageFrame title={pageTitle} fullWidth drop>
        <div className="jrn-root" data-testid="journal-page">
          <PublicNoKeyNotice />
        </div>
      </PageFrame>
    );
  }

  return (
    <JournalContent
      tab={tab}
      publicMode={publicMode}
      desktop={desktop}
    />
  );
}

function JournalContent({ tab, publicMode, desktop }: ContentProps) {
  const isAnalytics = tab === "analytics";
  const ordersStatus = useOrdersStatus();
  const orderAccount = useOrderAccount();
  const engineConnected = ordersRuntime() !== null;
  const accountReady = orderAccount.current !== null;
  const accountRef = orderAccount.current?.ref ?? null;
  const accountKey = accountRef ?? "";

  const period = useJournalStore((s) => s.period);
  const afterCost = useJournalStore((s) => s.afterCost);
  const filters = useJournalStore((s) => s.filters);
  const quick = useJournalStore((s) => s.quick);
  const demoMode = useJournalStore((s) => s.demoMode);
  const storeNotes = useJournalStore((s) => s.notes);
  const selection = useJournalStore((s) => s.selection);
  const anchorTouched = useJournalStore((s) => s.anchorTouched);
  const periodPicked = useJournalStore((s) => s.periodPicked);
  const syncInitialAnchor = useJournalStore((s) => s.syncInitialAnchor);
  const openDefaultPeriod = useJournalStore((s) => s.openDefaultPeriod);
  const clearFilter = useJournalStore((s) => s.clearFilter);
  const patternRequested = useJournalStore((s) => s.patternRequested);

  useLayoutEffect(() => {
    if (desktop) openDefaultPeriod(isAnalytics ? "month" : "week");
  }, [desktop, isAnalytics, openDefaultPeriod]);

  const fallbackToday = useMemo(() => todayKstIso(), []);
  const [openedDayFor, setOpenedDayFor] = useState("");
  const historyRange = useMemo<readonly [string, string] | null>(() => {
    const opensOnLastTrade = period.type === "day" || period.type === "week";
    const untouched = !anchorTouched && !periodPicked && opensOnLastTrade;
    const opening = { type: period.type, anchor: untouched && openedDayFor === "" ? fallbackToday : period.anchor };
    const throughToday = (day: string) => (anchorTouched || day > fallbackToday ? day : fallbackToday);
    if (publicMode && opening.type === "day") {
      const anchor = normalizeDayString(opening.anchor || fallbackToday);
      const from = formatUtcMsToDay(parseDayUtcMs(anchor) - BUY_LOOKBACK_DAYS * 86_400_000);
      return [from, throughToday(anchor)];
    }
    const wanted = computeHistoryQueryRange(opening, fallbackToday);
    return wanted === null || !opensOnLastTrade ? wanted : [wanted[0], throughToday(wanted[1])];
  }, [publicMode, period, anchorTouched, periodPicked, openedDayFor, fallbackToday]);
  const historyEnabled = !demoMode && engineConnected && accountReady;
  const pickedDay = selection?.kind === "group" ? selection.key.slice(0, 10) : filters.day?.length === 10 ? filters.day : null;
  const pickedDayRef = useRef(pickedDay);
  useEffect(() => {
    pickedDayRef.current = pickedDay;
  }, [pickedDay]);
  const wantedDay = useCallback(() => pickedDayRef.current, []);
  const queryClient = useQueryClient();
  const rangeKey = historyRange === null ? "all" : `${historyRange[0]}..${historyRange[1]}`;
  const fillScopeKey = `${accountKey}|${rangeKey}`;
  const [accumulated, setAccumulated] = useState<AccumulatedHistory>(() => ({
    accountKey,
    days: new Map(),
    received: new Set(),
  }));
  const [allFillsScope, setAllFillsScope] = useState<string | null>(null);
  const windows = useMemo(() => realizedWindows(accountRef, historyRange, fallbackToday), [accountRef, historyRange, fallbackToday]);
  const { data: realizedSales, failed: realizedFailed } = useRealizedSales(accountRef, windows, historyEnabled, fallbackToday);
  const realizedIncomplete = useMemo(
    () => realizedSales !== undefined && accumulated.accountKey === accountKey && missesSoldDay(realizedSales, accumulated.days, windows, fallbackToday),
    [realizedSales, accumulated, accountKey, windows, fallbackToday],
  );
  const fillsOnDemand =
    !demoMode && (period.type === "year" || period.type === "all") && windows.length > 0 && !realizedFailed && !realizedIncomplete && allFillsScope !== fillScopeKey;
  const viewed = pickedDay ?? filters.day;
  const viewedDays = useMemo(() => daysAround(viewed), [viewed]);
  const askedDays = fillsOnDemand ? viewedDays : "all";
  const historyQuery = useTradingExecutionHistory(accountRef, historyRange, historyEnabled, wantedDay, askedDays);
  const { data: historyResult, dataUpdatedAt: historyUpdatedAt, isFetching: historyFetching, isError: historyHasError, isPending: historyPending, refetch: refetchHistory } = historyQuery;
  const historyData = historyResult?.history;

  const serverToday = useMemo(() => {
    const raw = historyData?.today ?? "";
    return raw !== "" ? normalizeDayString(raw) : "";
  }, [historyData?.today]);

  const today = serverToday || fallbackToday;


  useEffect(() => {
    setAccumulated((prev) =>
      prev.accountKey === accountKey ? prev : { accountKey, days: new Map(), received: new Set() },
    );
  }, [accountKey]);

  useEffect(() => {
    if (historyResult === undefined) return;
    const { history: historyData, missingDays } = historyResult;
    setAccumulated((prev) => {
      const missing = new Set(missingDays);
      const received = new Set(prev.accountKey === accountKey ? prev.received : []);
      const next = prev.accountKey === accountKey ? new Map(prev.days) : new Map<string, readonly TradingExecution[]>();
      const returnedDays = new Set<string>();
      for (const entry of historyData.days) {
        const day = normalizeDayString(entry.day);
        returnedDays.add(day);
        next.set(day, entry.executions);
      }
      if (historyData.pendingDays === 0) {
        const from = normalizeDayString(historyData.from);
        const to = normalizeDayString(historyData.to);
        for (const existingDay of [...next.keys()]) {
          if (existingDay >= from && existingDay <= to && !returnedDays.has(existingDay) && !missing.has(existingDay)) {
            next.delete(existingDay);
          }
        }
      }
      const lastDay = historyData.to < historyData.today ? historyData.to : historyData.today;
      for (const day of enumerateDays(normalizeDayString(historyData.from), normalizeDayString(lastDay))) {
        if (isWeekday(day) && !missing.has(day)) received.add(day);
      }
      return { accountKey, days: next, received };
    });
  }, [accountKey, historyResult]);

  const daysForAccount = accumulated.accountKey === accountKey ? accumulated.days : new Map<string, readonly TradingExecution[]>();
  const { received } = accumulated;

  const dayForensicsDate = useMemo(() => {
    if (period.type !== "day") return undefined;
    const anchor = normalizeDayString(period.anchor || today);
    if (anchor === "" || anchor > today) return undefined;
    return anchor.replace(/-/g, "");
  }, [period.type, period.anchor, today]);

  const publicSelectedDay = useMemo(() => {
    if (!publicMode) return undefined;
    if (dayForensicsDate !== undefined) return dayForensicsDate;
    if (selection?.kind === "trade") {
      const parts = selection.id.split(":");
      const dayPart = parts[1];
      if (dayPart !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(dayPart)) return dayPart.replace(/-/g, "");
    }
    if (selection?.kind === "group") {
      const dayPart = selection.key.split("|")[0];
      if (dayPart !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(dayPart)) return dayPart.replace(/-/g, "");
    }
    const availableDays = [...daysForAccount.keys()].sort();
    const latest = availableDays[availableDays.length - 1];
    return latest !== undefined ? latest.replace(/-/g, "") : undefined;
  }, [publicMode, dayForensicsDate, selection, daysForAccount]);

  const forensicsDate = publicMode ? publicSelectedDay : dayForensicsDate;
  const forensicsDayIso = forensicsDate !== undefined ? normalizeDayString(forensicsDate) : "";
  const publicForensicsExecutions = publicMode && forensicsDayIso !== "" ? daysForAccount.get(forensicsDayIso) : undefined;
  const forensicsEnabled = publicMode
    ? historyEnabled && forensicsDate !== undefined && publicForensicsExecutions !== undefined && publicForensicsExecutions.length > 0
    : historyEnabled;

  const forensicsQuery = useExecutionForensics(accountRef, forensicsEnabled, forensicsDate, publicForensicsExecutions);

  const backfillScopeKey = `${fillScopeKey}|${askedDays === "all" ? "all" : (askedDays?.join("~") ?? "saved")}`;
  const pendingFromServer = historyData?.pendingDays ?? 0;

  const historyStalled = usePendingDaysBackfill({
    scopeKey: backfillScopeKey,
    enabled: !demoMode,
    pendingDays: pendingFromServer,
    isFetching: historyFetching,
    isError: historyHasError,
    refetch: refetchHistory,
  });

  const demoTrades = useMemo(() => (demoMode ? generateDemoTrades(today) : NO_TRADES), [demoMode, today]);
  const historySettled = demoMode || (historyResult !== undefined && !historyFetching && pendingFromServer === 0);
  useEffect(() => {
    if (anchorTouched) return;
    if (periodPicked) {
      if (serverToday !== "" && period.anchor === fallbackToday) syncInitialAnchor(serverToday);
      return;
    }
    if (period.type !== "day" && period.type !== "week") {
      setOpenedDayFor("");
      if (serverToday !== "") syncInitialAnchor(serverToday);
      return;
    }
    const opening = demoMode ? "demo" : `account:${accountKey}`;
    if (selection !== null || openedDayFor === opening) return;
    const tradedDays = demoMode
      ? demoTrades.map((trade) => trade.exitDay)
      : [...(realizedSales ?? []).map((sale) => sale.day), ...(historyData?.days ?? []).filter((entry) => entry.executions.length > 0).map((entry) => normalizeDayString(entry.day))];
    const open = openingDay(latestTradedDay(tradedDays, today, BUY_LOOKBACK_DAYS), received, today, historySettled);
    if (open === null) return;
    if (open.final) setOpenedDayFor(opening);
    syncInitialAnchor(open.day);
  }, [anchorTouched, periodPicked, openedDayFor, period.type, period.anchor, fallbackToday, serverToday, demoMode, accountKey, historySettled, selection, demoTrades, realizedSales, historyData, received, today, syncInitialAnchor]);

  const mergedHistory = useMemo(
    () =>
      combineDayExecutionsWithForensics(
        daysForAccount,
        forensicsQuery.data?.date ?? "",
        forensicsQuery.data?.items ?? [],
      ),
    [daysForAccount, forensicsQuery.data?.date, forensicsQuery.data?.items],
  );

  const realTrades = useMemo(() => {
    const trades = fillRuns(mergedHistory, received).flatMap((run) => buildRoundTrips(run)).sort((left, right) => left.exitOrd - right.exitOrd);
    return withRealizedCosts(trades, realizedSales ?? []);
  }, [mergedHistory, received, realizedSales]);
  const allTrades = demoMode ? demoTrades : realTrades;
  const held = useHeldTrades({
    accountRef,
    enabled: historyEnabled,
    history: mergedHistory,
    received,
    viewed: historyRange,
    viewedSettled: historySettled && !fillsOnDemand,
    today,
  });
  const heldNow = demoMode ? NO_TRADES : held.trades;
  const reviewable = useMemo(() => [...realTrades, ...heldNow], [realTrades, heldNow]);

  const allSales = useMemo(() => (demoMode || realizedSales === undefined ? NO_SALES : openSales(realTrades, realizedSales)), [demoMode, realizedSales, realTrades]);
  const range = useMemo(() => {
    const [from, to] = computePeriodRange(period, allTrades, today);
    if (period.type !== "all") return [from, to] as const;
    const days = allSales.map((sale) => sale.day);
    return [days.reduce((first, day) => (day < first ? day : first), from), days.reduce((last, day) => (day > last ? day : last), to)] as const;
  }, [period, allTrades, allSales, today]);

  const periodSales = useMemo(() => allSales.filter((sale) => sale.day >= range[0] && sale.day <= range[1]), [allSales, range]);
  const filteredAllSales = useMemo(() => salesMatchingFilters(allSales, filters, "all"), [allSales, filters]);
  const filteredSales = useMemo(() => salesMatchingFilters(periodSales, filters, "all"), [periodSales, filters]);

  const publicNotes = usePublicJournalNotes(publicMode && !demoMode, accountRef, range, reviewable);
  const localNotes = useMemo(() => (demoMode ? storeNotes : withHeldNotes(storeNotes, realTrades)), [demoMode, storeNotes, realTrades]);
  const notes = publicMode && !demoMode ? publicNotes.notes : localNotes;

  const periodTrades = useMemo(
    () => allTrades.filter((t) => t.exitDay >= range[0] && t.exitDay <= range[1]),
    [allTrades, range],
  );
  const periodHeld = useMemo(() => heldNow.filter((t) => t.exitDay >= range[0] && t.exitDay <= range[1]), [heldNow, range]);

  const contextsQuery = useEntryContexts(
    accountRef,
    historyRange,
    historyUpdatedAt,
    historyEnabled && patternRequested && historyData !== undefined && !historyFetching && pendingFromServer === 0 && !fillsOnDemand,
  );
  const patternReadings = useMemo(
    () => demoMode ? new Map(allTrades.map((t, i) => [t.id, { context: { daily: { state: "measured", prevClose: 100 }, size: { state: "measured", marketCapWon: 5e12, avgValueWon20d: 2e10 }, volume: { state: "measured", intradayState: "measured", volumeToEntry: 2, prevVolumeToSameTime: 1, prevVolume: 1, avgVolume20d: 1, valueRankToEntry: 1 + (i % 300) }, market: { state: "measured", intradayState: "measured", indexChangePctAtEntry: (i % 5) - 2 }, intraday: { state: "measured", highToEntry: t.avgBuy * 1.02, lowToEntry: t.avgBuy * 0.98 }, flow: { state: "measured", programNetWonToEntry: ((i % 9) - 4) * 1e8, valueWonToEntry: 1e10 }, book: { state: "symbol_not_collected", asks: [], bids: [] }, price: t.avgBuy }, bins: new Map(PATTERN_CONDITIONS.map((c, k) => [c.id, c.bins[(i * (k + 3) + k) % c.bins.length]!])) } as never])) : buildPatternReadings([...allTrades, ...heldNow], contextsQuery.data?.items ?? []),
    [allTrades, heldNow, demoMode, contextsQuery.data?.items],
  );
  const patternIndex = useMemo(() => patternIndexOf(patternReadings), [patternReadings]);

  usePendingDaysBackfill({
    scopeKey: backfillScopeKey,
    enabled: !demoMode,
    pendingDays: contextsQuery.data?.pendingDays ?? 0,
    isFetching: contextsQuery.isFetching,
    isError: contextsQuery.isError,
    refetch: contextsQuery.refetch,
  });

  const filteredAllTrades = useMemo(
    () => allTrades.filter((t) => matchTradeFilter(t, filters, notes, afterCost, patternIndex)),
    [allTrades, filters, notes, afterCost, patternIndex],
  );

  const filteredTrades = useMemo(
    () => periodTrades.filter((t) => matchTradeFilter(t, filters, notes, afterCost, patternIndex)),
    [periodTrades, filters, notes, afterCost, patternIndex],
  );

  const filteredHeld = useMemo(
    () => periodHeld.filter((t) => matchesHeldFilter(t, filters, notes, afterCost, patternIndex)),
    [periodHeld, filters, notes, afterCost, patternIndex],
  );

  const patternStatus: PatternStatus = demoMode
    ? "ready"
    : contextsQuery.isError
      ? "error"
      : contextsQuery.data === undefined
        ? "loading"
        : "ready";

  const patternUnavailable = patternStatus === "error";
  useEffect(() => {
    if (patternUnavailable && filters.pattern !== null) clearFilter("pattern");
  }, [patternUnavailable, filters.pattern, clearFilter]);

  const visibleList = useMemo(
    () =>
      filteredTrades.filter((t) => matchesQuick(t, quick, (trade) => isReviewed(trade, notes[trade.id]))),
    [filteredTrades, quick, notes],
  );

  const visibleHeld = useMemo(
    () => filteredHeld.filter((t) => matchesQuick(t, quick, (trade) => isReviewed(trade, notes[trade.id]))),
    [filteredHeld, quick, notes],
  );

  const summary = useMemo(
    () => summaryWithSales(aggregateSummary(filteredTrades, afterCost), filteredSales, afterCost),
    [filteredTrades, filteredSales, afterCost],
  );

  const pendingDays = demoMode ? 0 : pendingFromServer;
  const unreceivedDays = fillsOnDemand ? (historyResult?.missingDays ?? []).filter((day) => !received.has(day)).length : 0;
  const fillRequest: FillRequest | null = unreceivedDays > 0 ? { days: unreceivedDays, ask: () => setAllFillsScope(fillScopeKey) } : null;
  const counting = !demoMode && filteredSales.length > 0 && (historyPending || pendingDays > 0 || fillRequest !== null);
  const realizedPending = fillsOnDemand && historyEnabled && realizedSales === undefined;
  const isSyncingHistory = !demoMode && (historyFetching || pendingDays > 0);
  const todayOnly = !demoMode && !historyFetching && isTodayOnlyError(historyQuery.error);
  const pastCut = !demoMode && !todayOnly && historyResult?.past.kind === "cut" ? historyResult.past : null;
  const isInitialLoading = !demoMode && historyEnabled && (historyPending || (!accountReady && ordersStatus.isPending)) && reviewable.length === 0 && filteredSales.length === 0;
  const isInitialError = !demoMode && historyHasError && !todayOnly && reviewable.length === 0 && filteredSales.length === 0;
  const historyErrorText = publicMode ? PUBLIC_HISTORY_ERROR_TEXT : "체결 이력을 불러오지 못했습니다";
  const initialErrorText = publicMode ? PUBLIC_HISTORY_ERROR_TEXT : "매매 복기 데이터를 불러오지 못했습니다";
  const historyBroken = historyHasError || historyStalled;
  const historyError = !demoMode && historyBroken && !todayOnly ? historyErrorText : null;
  const historyGap: HistoryGap | null = realizedPending
    ? "receiving"
    : demoMode || !historyEnabled || (!historyPending && !historyBroken && pendingDays === 0)
      ? null
      : historyBroken
        ? periodTrades.length === 0 && periodHeld.length === 0 && filteredSales.length === 0 && (historyResult === undefined || pendingDays > 0) ? "failed" : null
        : filteredTrades.length === 0 && filteredHeld.length === 0 && filteredSales.length === 0 ? "receiving" : null;
  const saleStatusOf = (sale: OpenSale): SaleStatus => {
    const asked = askedDays === "all" || (askedDays !== null && sale.day >= askedDays[0] && sale.day <= askedDays[1]);
    if (!received.has(sale.day) && !asked) return "unasked";
    if (historyBroken) return "failed";
    return asked && (historyPending || pendingDays > 0) ? "receiving" : "unmatched";
  };
  const setPeriod = useJournalStore((s) => s.setPeriod);
  const retryHistory = () => {
    void refetchHistory();
    void queryClient.invalidateQueries({ queryKey: [...REALIZED_SALES_QUERY_KEY, accountRef ?? ""] });
    void forensicsQuery.refetch();
  };

  if (!desktop) {
    return (
      <PhoneJournalView
        initialTab={isAnalytics ? "analytics" : "trades"}
        allTrades={allTrades}
        periodTrades={periodTrades}
        filteredTrades={filteredTrades}
        visibleList={visibleList}
        held={{ period: periodHeld, filtered: filteredHeld, visible: visibleHeld, notice: demoMode ? null : held.notice }}
        sales={periodSales}
        saleStatusOf={saleStatusOf}
        counting={counting}
        fillRequest={fillRequest}
        summary={summary}
        range={range}
        today={today}
        hasRealTrades={reviewable.length > 0}
        isSyncingHistory={isSyncingHistory}
        pendingDays={pendingDays}
        historyError={historyError}
        historyGap={historyGap}
        initialErrorText={initialErrorText}
        todayOnly={todayOnly}
        pastCutBefore={pastCut?.before ?? null}
        isInitialLoading={isInitialLoading}
        isInitialError={isInitialError}
        onRetryHistory={retryHistory}
        pattern={{
          readings: patternReadings,
          index: patternIndex,
          status: patternStatus,
          retry: () => void contextsQuery.refetch(),
        }}
        notesOverride={notes}
        noteSaveStateOf={publicMode && !demoMode ? publicNotes.saveStateOf : undefined}
        onSaveMemo={publicMode && !demoMode ? publicNotes.saveMemo : undefined}
        onToggleTradeTag={publicMode && !demoMode ? publicNotes.toggleTradeTag : undefined}
        onFlushMemo={publicMode && !demoMode ? publicNotes.flushPending : undefined}
        forensicsItems={demoMode ? [] : (forensicsQuery.data?.items ?? [])}
        forensicsLoading={!demoMode && forensicsEnabled && forensicsQuery.isPending}
      />
    );
  }

  return (
    <PageFrame title="매매 복기" titleDisplay="sr-only" fullWidth drop>
      <JournalTabs current={tab} />
      <div className="jrn-root" data-fill={tab === "studio" ? "" : undefined} data-private="" data-testid="journal-page">
        {pastCut !== null && <PastUnavailableNotice before={pastCut.before} />}
        {todayOnly ? (
          <TodayOnlyNotice onToday={() => setPeriod({ type: "day", anchor: today })} />
        ) : isInitialLoading ? (
          <div className="jrn-state-wrap">
            <Skeleton label="매매 복기 데이터를 불러오는 중" rows={8} />
          </div>
        ) : isInitialError ? (
          <div className="jrn-state-wrap">
            <ErrorState message={initialErrorText} retry={retryHistory} />
          </div>
        ) : isAnalytics ? (
          <JournalAnalyticsView
            allTrades={allTrades}
            filteredAllTrades={filteredAllTrades}
            periodTrades={periodTrades}
            filteredTrades={filteredTrades}
            allSales={filteredAllSales}
            sales={filteredSales}
            counting={counting}
            fillRequest={fillRequest}
            summary={summary}
            range={range}
            today={today}
            isSyncingHistory={isSyncingHistory}
            pendingDays={pendingDays}
            historyError={historyError}
            historyGap={historyGap}
            onRetryHistory={retryHistory}
          />
        ) : tab === "review" ? (
          <JournalReviewView
            allTrades={allTrades}
            periodTrades={periodTrades}
            filteredTrades={filteredTrades}
            visibleList={visibleList}
            held={{ period: periodHeld, filtered: filteredHeld, visible: visibleHeld, notice: null }}
            sales={periodSales}
            fillRequest={fillRequest}
            summary={summary}
            range={range}
            today={today}
            isSyncingHistory={isSyncingHistory}
            pendingDays={pendingDays}
            historyError={historyError}
            historyGap={historyGap}
            onRetryHistory={retryHistory}
            pattern={{ readings: patternReadings, index: patternIndex, status: patternStatus, retry: () => void contextsQuery.refetch() }}
            notes={notes}
          />
        ) : (
          <JournalStudioView
            allTrades={allTrades}
            periodTrades={periodTrades}
            filteredTrades={filteredTrades}
            visibleList={visibleList}
            held={{ period: periodHeld, filtered: filteredHeld, visible: visibleHeld, notice: demoMode ? null : held.notice }}
            sales={periodSales}
            saleStatusOf={saleStatusOf}
        counting={counting}
        fillRequest={fillRequest}
            summary={summary}
            range={range}
            today={today}
            hasRealTrades={reviewable.length > 0}
            isSyncingHistory={isSyncingHistory}
            pendingDays={pendingDays}
            historyError={historyError}
            historyGap={historyGap}
            onRetryHistory={retryHistory}
            notesOverride={notes}
            noteSaveStateOf={publicMode && !demoMode ? publicNotes.saveStateOf : undefined}
            onSaveMemo={publicMode && !demoMode ? publicNotes.saveMemo : undefined}
            onToggleTradeTag={publicMode && !demoMode ? publicNotes.toggleTradeTag : undefined}
            onFlushMemo={publicMode && !demoMode ? publicNotes.flushPending : undefined}
          />
        )}
      </div>
    </PageFrame>
  );
}
