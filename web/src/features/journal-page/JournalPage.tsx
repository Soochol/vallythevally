import { PATTERN_CONDITIONS } from "./journalPatternConditions";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useOrdersStatus } from "../../session/system";
import { useQueryClient } from "@tanstack/react-query";
import { addDays, isWeekday, MAX_CACHED_DAYS_PER_ACCOUNT } from "../../journal/historyPlan";
import { missesSoldDay, realizedWindows, type DayRange } from "../../journal/realizedSales";
import { useEntryContexts, useTradingExecutionHistory } from "../../journal/journalQueries";
import { useExecutionForensics } from "../../journal/tradingApi";
import { useHasOrderableAccount } from "../order/KeyGate";
import { usePublicMode } from "../../api/serverMode";
import { useTradingCalendar } from "../../stores/tradingCalendar";
import { ordersRuntime } from "../../orders/start";
import { useOrderAccount } from "../order/useOrderAccount";
import { ErrorState, Skeleton } from "../overlay/State";
import { PageFrame } from "../pages/PageFrame";
import type { FillRequest } from "./AllFillsRequest";
import { emptyHistory, withHistory, type AccumulatedHistory } from "./accumulatedHistory";
import { fillRuns } from "./fillRuns";
import { latestTradedDay, matchesHeldFilter, openingDay, withHeldNotes } from "./heldTrades";
import { useHeldTrades } from "./useHeldTrades";
import { unsettledRealizedSales, useRealizedSales } from "./useRealizedSales";
import type { HistoryGap } from "./HistoryGapState";
import { coverageFrom, daysIn, firstDemoDay, incomeRange, OLDEST_PICKABLE_DAY, recentMonths } from "./income/incomeModel";
import { IncomeView } from "./income/IncomeView";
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
import { useJournalTags, withoutRemovedTags } from "./journalTags";
import type { JournalTrade } from "./journalTypes";
import { openSales, salesMatchingFilters, summaryWithSales, withRealizedCosts, type OpenSale, type SaleStatus } from "./realizedTrades";
import { matchesQuick } from "./review";
import { type JournalTab, journalTabOf, JournalTabs } from "./JournalTabs";
import { JournalStudioView } from "./JournalStudioView";
import { PhoneJournalView } from "./PhoneJournalView";
import {
  isTodayOnlyError,
  PUBLIC_HISTORY_ERROR_TEXT,
  PublicNoKeyNotice,
  TodayOnlyNotice,
  PastUnavailableNotice,
} from "./TodayOnlyNotice";
import { nearestDay } from "./pickedPeriod";
import { usePendingDaysBackfill } from "./usePendingDaysBackfill";
import { isBroken } from "./rules/ruleJudgement";
import { RulesView } from "./rules/RulesView";
import { useJudgedTrades } from "./rules/useJudgedTrades";
import { useJournalRules } from "./rules/useJournalRules";
import { usePublicJournalNotes } from "./usePublicJournalNotes";
import { useSymbolHistory } from "./useSymbolHistory";
import "./journalPage.css";
import "./journalReview.css";

const NO_SALES: readonly OpenSale[] = [];
const NO_TRADES: readonly JournalTrade[] = [];
const BUY_LOOKBACK_DAYS = 14;
const AUTO_FILL_DAYS = { income: 45, rules: 100, studio: 45 } as const;
const RULES_MONTHS = 3;
const INCOME_LOOKBACK_DAYS = 365;
const PAGE_TITLE: Readonly<Record<JournalTab, string>> = { studio: "매매 복기", review: "복기 분석", analytics: "수익 현황" };

function daysAround(picked: string | null): readonly DayRange[] | null {
  if (picked === null) return null;
  if (picked.length === 10) return [[addDays(picked, -BUY_LOOKBACK_DAYS), picked]];
  const [from, to] = computePeriodRange({ type: "month", anchor: `${picked}-01` }, [], picked);
  return [[addDays(from, -BUY_LOOKBACK_DAYS), to]];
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
  const setDemoMode = useJournalStore((s) => s.setDemoMode);
  const keyConnected = useHasOrderableAccount();

  if (publicMode && !keyConnected && !demoMode) {
    if (!desktop) {
      return <PhoneJournalNoKey />;
    }
    return (
      <PageFrame title={pageTitle} fullWidth drop>
        <div className="jrn-root" data-testid="journal-page">
          <PublicNoKeyNotice onDemo={() => setDemoMode(true)} />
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
  const showsIncome = isAnalytics && desktop;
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
    if (desktop) openDefaultPeriod("week");
  }, [desktop, openDefaultPeriod]);

  const fallbackToday = useMemo(() => todayKstIso(), []);
  const [openedDayFor, setOpenedDayFor] = useState("");
  const incomePeriod = useJournalStore((s) => s.income);
  const incomePicked = useJournalStore((s) => s.incomePicked);
  const openIncomeMonth = useJournalStore((s) => s.openIncomeMonth);
  const seeksSoldMonth = showsIncome && !demoMode && !incomePicked;
  const [soldMonthFar, setSoldMonthFar] = useState(false);
  const returnIncomeToThisMonth = useJournalStore((s) => s.returnIncomeToThisMonth);
  useLayoutEffect(() => {
    if (!showsIncome || demoMode) return;
    setSoldMonthFar(false);
    returnIncomeToThisMonth();
  }, [showsIncome, demoMode, accountKey, returnIncomeToThisMonth]);
  const { removedKeys } = useJournalTags();
  const firstFillDay = addDays(fallbackToday, 1 - MAX_CACHED_DAYS_PER_ACCOUNT);
  const fillsFrom = demoMode ? firstDemoDay(fallbackToday) : firstFillDay;
  const income = useMemo(() => (showsIncome ? incomeRange(incomePeriod, OLDEST_PICKABLE_DAY, fallbackToday) : null), [showsIncome, incomePeriod, fallbackToday]);
  const rulesRange = useJournalStore((s) => s.rulesRange);
  const ruled = useMemo<DayRange | null>(() => {
    if (tab !== "review" || !desktop) return null;
    return rulesRange ?? recentMonths(RULES_MONTHS, OLDEST_PICKABLE_DAY, fallbackToday);
  }, [tab, desktop, rulesRange, fallbackToday]);
  const ownRange = income ?? ruled;
  const coverage = ownRange === null ? "whole" : coverageFrom(fillsFrom, ownRange);
  const historyRange = useMemo<readonly [string, string] | null>(() => {
    if (ownRange !== null) {
      const from = addDays(ownRange[0], -BUY_LOOKBACK_DAYS);
      return [from > firstFillDay ? from : firstFillDay, ownRange[1] > firstFillDay ? ownRange[1] : firstFillDay];
    }
    const opensOnLastTrade = period.type === "day" || period.type === "week";
    const untouched = !anchorTouched && !periodPicked && opensOnLastTrade;
    const opening = untouched && openedDayFor === "" ? { type: period.type, anchor: fallbackToday } : period;
    const throughToday = (day: string) => (anchorTouched || day > fallbackToday ? day : fallbackToday);
    if (publicMode && opening.type === "day") {
      const anchor = normalizeDayString(opening.anchor || fallbackToday);
      const from = formatUtcMsToDay(parseDayUtcMs(anchor) - BUY_LOOKBACK_DAYS * 86_400_000);
      return [from, throughToday(anchor)];
    }
    const wanted = computeHistoryQueryRange(opening, fallbackToday);
    if (wanted !== null && opening.type === "range" && wanted[0] < firstFillDay && wanted[1] >= firstFillDay) return [firstFillDay, wanted[1]];
    return wanted === null || !opensOnLastTrade ? wanted : [wanted[0], throughToday(wanted[1])];
  }, [ownRange, firstFillDay, publicMode, period, anchorTouched, periodPicked, openedDayFor, fallbackToday]);
  const historyEnabled = !demoMode && engineConnected && accountReady;
  const pickedDay = selection?.kind === "group" ? selection.key.slice(0, 10) : filters.day?.length === 10 ? filters.day : null;
  const pickedDayRef = useRef(pickedDay);
  const wantedDay = useCallback(() => pickedDayRef.current, []);
  const queryClient = useQueryClient();
  const rangeKey = historyRange === null ? "all" : `${historyRange[0]}..${historyRange[1]}`;
  const fillScopeKey = `${accountKey}|${rangeKey}`;
  const [accumulated, setAccumulated] = useState<AccumulatedHistory>(() => emptyHistory(accountKey));
  const [shownCode, setShownCode] = useState<string | null>(null);
  const [allFillsScope, setAllFillsScope] = useState<string | null>(null);
  const realizedRange = useMemo<DayRange | null>(
    () => {
      if (income !== null) return seeksSoldMonth && soldMonthFar ? [addDays(fallbackToday, -INCOME_LOOKBACK_DAYS), income[1]] : income;
      return ownRange === null && period.type === "range" ? [period.anchor, period.end] : historyRange;
    },
    [income, seeksSoldMonth, soldMonthFar, fallbackToday, ownRange, period, historyRange],
  );
  const windows = useMemo(() => realizedWindows(accountRef, realizedRange, fallbackToday), [accountRef, realizedRange, fallbackToday]);
  const { data: realizedSales, failed: realizedFailed } = useRealizedSales(accountRef, windows, historyEnabled, fallbackToday);
  const realizedIncomplete = useMemo(
    () => realizedSales !== undefined && accumulated.accountKey === accountKey && missesSoldDay(realizedSales, accumulated.days, windows, fallbackToday),
    [realizedSales, accumulated, accountKey, windows, fallbackToday],
  );
  const pickedSymbol = selection?.kind === "symbol" ? selection.code : null;
  const { received } = accumulated;
  const pickedSoldDay = useMemo(
    () => (realizedSales ?? []).filter(({ code, day }) => code === pickedSymbol && !received.has(day)).map(({ day }) => day).sort().at(-1) ?? null,
    [realizedSales, pickedSymbol, received],
  );
  useEffect(() => {
    pickedDayRef.current = pickedDay ?? pickedSoldDay;
  }, [pickedDay, pickedSoldDay]);
  const spansLong = ownRange === null
    ? period.type === "year" || period.type === "all" || (period.type === "range" && daysIn([period.anchor, period.end]) > AUTO_FILL_DAYS.studio)
    : daysIn(ownRange) > (income === null ? AUTO_FILL_DAYS.rules : AUTO_FILL_DAYS.income);
  const fillsOnDemand =
    !demoMode && spansLong && windows.length > 0 && !realizedFailed && !realizedIncomplete && allFillsScope !== fillScopeKey;
  const viewed = pickedDay ?? filters.day;
  const viewedDays = useMemo(() => daysAround(viewed), [viewed]);
  const askedDays = fillsOnDemand ? (ownRange === null ? viewedDays : null) : "all";
  const historyQuery = useTradingExecutionHistory(accountRef, historyRange, historyEnabled && coverage !== "none", wantedDay, askedDays);
  const { data: historyResult, dataUpdatedAt: historyUpdatedAt, isFetching: historyFetching, isError: historyHasError, isPending: historyPending, refetch: refetchHistory } = historyQuery;
  const historyData = historyResult?.history;

  const serverToday = useMemo(() => {
    const raw = historyData?.today ?? "";
    return raw !== "" ? normalizeDayString(raw) : "";
  }, [historyData?.today]);

  const today = serverToday || fallbackToday;


  useEffect(() => {
    setAccumulated((prev) =>
      prev.accountKey === accountKey ? prev : emptyHistory(accountKey),
    );
  }, [accountKey]);

  useEffect(() => {
    if (historyResult === undefined) return;
    setAccumulated((prev) => withHistory(prev, accountKey, historyResult));
  }, [accountKey, historyResult]);

  const historyArrived = historyResult !== undefined && !historyFetching && (historyData?.pendingDays ?? 0) === 0;
  const knownDays = useMemo<DayRange | null>(
    () => (askedDays === "all" ? (historyRange ?? [firstFillDay, fallbackToday]) : null),
    [askedDays, historyRange, firstFillDay, fallbackToday],
  );
  const symbolHistory = useSymbolHistory({
    accountRef,
    code: shownCode,
    enabled: historyEnabled && desktop && tab === "studio" && (selection !== null || !fillsOnDemand),
    settled: historyArrived,
    known: knownDays,
    first: firstFillDay,
    today: fallbackToday,
    lookbackDays: BUY_LOOKBACK_DAYS,
  });
  const symbolResult = symbolHistory.result;
  useEffect(() => {
    if (symbolResult !== undefined) setAccumulated((prev) => withHistory(prev, accountKey, symbolResult));
  }, [accountKey, symbolResult]);

  const daysForAccount = accumulated.accountKey === accountKey ? accumulated.days : new Map<string, readonly TradingExecution[]>();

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
    const symbolCode = selection?.kind === "symbol" ? selection.code : null;
    const availableDays = [...daysForAccount]
      .filter(([, executions]) => symbolCode === null || executions.some(({ code }) => code === symbolCode))
      .map(([day]) => day)
      .sort();
    const latest = availableDays[availableDays.length - 1];
    return latest !== undefined ? latest.replace(/-/g, "") : undefined;
  }, [publicMode, dayForensicsDate, selection, daysForAccount]);

  const forensicsDate = publicMode ? publicSelectedDay : dayForensicsDate;
  const forensicsDayIso = forensicsDate !== undefined ? normalizeDayString(forensicsDate) : "";
  const publicForensicsExecutions = publicMode && forensicsDayIso !== "" ? daysForAccount.get(forensicsDayIso) : undefined;
  const forensicsEnabled = ownRange !== null ? false : publicMode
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

  const demoTrades = useMemo(() => (demoMode ? withoutRemovedTags(generateDemoTrades(today, firstDemoDay(today)), removedKeys) : NO_TRADES), [demoMode, today, removedKeys]);
  const historySettled = demoMode || (historyResult !== undefined && !historyFetching && pendingFromServer === 0);
  useEffect(() => {
    if (anchorTouched || ownRange !== null) return;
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
  }, [ownRange, anchorTouched, periodPicked, openedDayFor, period.type, period.anchor, fallbackToday, serverToday, demoMode, accountKey, historySettled, selection, demoTrades, realizedSales, historyData, received, today, syncInitialAnchor]);

  const mergedHistory = useMemo(
    () =>
      combineDayExecutionsWithForensics(
        daysForAccount,
        forensicsQuery.data?.date ?? "",
        forensicsQuery.data?.items ?? [],
      ),
    [daysForAccount, forensicsQuery.data?.date, forensicsQuery.data?.items],
  );

  const calendar = useTradingCalendar();
  const realTrades = useMemo(() => {
    const trades = fillRuns(mergedHistory, received).flatMap((run) => buildRoundTrips(run, calendar)).sort((left, right) => left.exitOrd - right.exitOrd);
    return withoutRemovedTags(withRealizedCosts(trades, [...symbolHistory.sales, ...(realizedSales ?? [])]), removedKeys);
  }, [mergedHistory, received, realizedSales, symbolHistory.sales, removedKeys, calendar]);

  useEffect(() => {
    if (!seeksSoldMonth || income === null || realizedSales === undefined) return;
    const [from, to] = income;
    if (realizedSales.some(({ day }) => day >= from && day <= to) || realTrades.some(({ exitDay }) => exitDay >= from && exitDay <= to)) return;
    if (to >= fallbackToday && isWeekday(fallbackToday)) {
      if (accumulated.accountKey !== accountKey || !accumulated.received.has(fallbackToday)) return;
      if (accumulated.days.get(fallbackToday)?.some(({ side }) => side === "sell") === true) return;
    }
    const lastSold = realizedSales.map(({ day }) => day).filter((day) => day < from).sort().at(-1);
    if (lastSold !== undefined) openIncomeMonth(lastSold);
    else setSoldMonthFar(true);
  }, [seeksSoldMonth, income, realizedSales, realTrades, accumulated, accountKey, fallbackToday, openIncomeMonth]);
  const allTrades = demoMode ? demoTrades : realTrades;
  const held = useHeldTrades({
    accountRef,
    enabled: historyEnabled && ownRange === null,
    history: mergedHistory,
    received,
    viewed: historyRange,
    viewedSettled: historySettled && !fillsOnDemand,
    today,
  });
  const heldNow = useMemo(() => (demoMode ? NO_TRADES : withoutRemovedTags(held.trades, removedKeys)), [demoMode, held.trades, removedKeys]);
  const reviewable = useMemo(() => [...realTrades, ...heldNow], [realTrades, heldNow]);

  const allSales = useMemo(() => (demoMode || realizedSales === undefined ? NO_SALES : openSales(realTrades, realizedSales)), [demoMode, realizedSales, realTrades]);
  const range = useMemo(() => {
    if (ruled !== null) return ruled;
    const [from, to] = computePeriodRange(period, allTrades, today);
    if (period.type !== "all") return [from, to] as const;
    const days = allSales.map((sale) => sale.day);
    return [days.reduce((first, day) => (day < first ? day : first), from), days.reduce((last, day) => (day > last ? day : last), to)] as const;
  }, [ruled, period, allTrades, allSales, today]);

  const periodSales = useMemo(() => allSales.filter((sale) => sale.day >= range[0] && sale.day <= range[1]), [allSales, range]);
  const filteredSales = useMemo(() => salesMatchingFilters(periodSales, filters, "all"), [periodSales, filters]);

  const notedRange = useMemo<DayRange>(() => {
    if (ruled !== null) return range[0] < fillsFrom ? [fillsFrom, range[1]] : range;
    const oldestNoted = addDays(range[1], 1 - MAX_CACHED_DAYS_PER_ACCOUNT);
    return period.type === "range" && range[0] < oldestNoted ? [oldestNoted, range[1]] : range;
  }, [ruled, period.type, range, fillsFrom]);
  const publicNotes = usePublicJournalNotes(publicMode && !demoMode && coverage !== "none", accountRef, notedRange, reviewable, shownCode);
  const localNotes = useMemo(() => (demoMode ? storeNotes : withHeldNotes(storeNotes, realTrades)), [demoMode, storeNotes, realTrades]);
  const notes = publicMode && !demoMode ? publicNotes.notes : localNotes;

  const periodTrades = useMemo(
    () => allTrades.filter((t) => t.exitDay >= range[0] && t.exitDay <= range[1]),
    [allTrades, range],
  );
  const periodHeld = useMemo(() => heldNow.filter((t) => t.exitDay >= range[0] && t.exitDay <= range[1]), [heldNow, range]);

  const { rules } = useJournalRules(demoMode);
  const requestPatterns = useJournalStore((s) => s.requestPatterns);
  const rulesReadPatterns = desktop && rules.some(({ kind }) => kind === "pattern");
  useEffect(() => {
    if (rulesReadPatterns) requestPatterns();
  }, [rulesReadPatterns, requestPatterns]);

  const contextsQuery = useEntryContexts(
    accountRef,
    historyRange,
    historyUpdatedAt,
    historyEnabled && income === null && patternRequested && historyData !== undefined && !historyFetching && pendingFromServer === 0 && !fillsOnDemand,
  );
  const patternReadings = useMemo(
    () => demoMode ? new Map(allTrades.map((t, i) => [t.id, { context: { daily: { state: "measured", prevClose: 100 }, size: { state: "measured", marketCapWon: 5e12, avgValueWon20d: 2e10 }, volume: { state: "measured", intradayState: "measured", volumeToEntry: 2, prevVolumeToSameTime: 1, prevVolume: 1, avgVolume20d: 1, valueRankToEntry: 1 + (i % 300) }, market: { state: "measured", intradayState: "measured", indexChangePctAtEntry: (i % 5) - 2 }, intraday: { state: "measured", highToEntry: t.avgBuy * 1.02, lowToEntry: t.avgBuy * 0.98 }, flow: { state: "measured", programNetWonToEntry: ((i % 9) - 4) * 1e8, valueWonToEntry: 1e10 }, book: { state: "symbol_not_collected", asks: [], bids: [] }, price: t.avgBuy }, bins: new Map(PATTERN_CONDITIONS.map((c, k) => [c.id, c.bins[(i * (k + 3) + k) % c.bins.length]!])) } as never])) : buildPatternReadings([...allTrades, ...heldNow], contextsQuery.data?.items ?? []),
    [allTrades, heldNow, demoMode, contextsQuery.data?.items],
  );
  const patternIndex = useMemo(() => patternIndexOf(patternReadings), [patternReadings]);

  const judges = desktop && tab === "studio";
  const looked = useMemo(
    () => (judges ? allTrades.filter(({ code, exitDay }) => code === shownCode || (exitDay >= range[0] && exitDay <= range[1])) : NO_TRADES),
    [judges, allTrades, shownCode, range],
  );
  const judged = useJudgedTrades({ looked, allTrades, held: heldNow, rules, notes, patterns: patternIndex, afterCost, demo: demoMode, today });
  const brokenUnavailable = !judges || rules.length === 0;
  useEffect(() => {
    if (brokenUnavailable && filters.broken !== null) clearFilter("broken");
  }, [brokenUnavailable, filters.broken, clearFilter]);

  usePendingDaysBackfill({
    scopeKey: backfillScopeKey,
    enabled: !demoMode,
    pendingDays: contextsQuery.data?.pendingDays ?? 0,
    isFetching: contextsQuery.isFetching,
    isError: contextsQuery.isError,
    refetch: contextsQuery.refetch,
  });

  const filteredTrades = useMemo(
    () => periodTrades.filter((t) => matchTradeFilter(t, filters, notes, afterCost, patternIndex) && (filters.broken === null || isBroken(judged, t))),
    [periodTrades, filters, notes, afterCost, patternIndex, judged],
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
      filteredTrades.filter((t) => matchesQuick(t, quick)),
    [filteredTrades, quick],
  );

  const visibleHeld = useMemo(
    () => filteredHeld.filter((t) => matchesQuick(t, quick)),
    [filteredHeld, quick],
  );

  const summary = useMemo(
    () => summaryWithSales(aggregateSummary(filteredTrades, afterCost), filteredSales, afterCost),
    [filteredTrades, filteredSales, afterCost],
  );

  const nearestTradedDay = useMemo(
    () => nearestDay([...allTrades, ...heldNow].map(({ exitDay }) => exitDay).concat(allSales.map(({ day }) => day)), range),
    [allTrades, heldNow, allSales, range],
  );

  const pendingDays = demoMode ? 0 : pendingFromServer;
  const unreceivedDays = fillsOnDemand ? (historyResult?.missingDays ?? []).filter((day) => !received.has(day)).length : 0;
  const fillsAskable = coverage === "whole" || (income === null && coverage === "part");
  const fillRequest: FillRequest | null = unreceivedDays > 0 && fillsAskable ? { days: unreceivedDays, ask: () => setAllFillsScope(fillScopeKey) } : null;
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
  const symbolStatus = symbolHistory.status === "receiving" && !historyArrived && historyBroken ? "failed" : symbolHistory.status;
  const historyError = !demoMode && historyBroken && !todayOnly ? historyErrorText : null;
  const historyGap: HistoryGap | null = realizedPending
    ? "receiving"
    : demoMode || !historyEnabled || (!historyPending && !historyBroken && pendingDays === 0)
      ? null
      : historyBroken
        ? periodTrades.length === 0 && periodHeld.length === 0 && filteredSales.length === 0 && (historyResult === undefined || pendingDays > 0) ? "failed" : null
        : filteredTrades.length === 0 && filteredHeld.length === 0 && filteredSales.length === 0 ? "receiving" : null;
  const realizedFirst = windows.length > 0 && !realizedFailed;
  const cutFrom = coverage === "part" && (demoMode || income === null || windows.length === 0) ? fillsFrom : null;
  const incomeGap: HistoryGap | null = demoMode || !historyEnabled
    ? null
    : realizedFirst
      ? realizedSales === undefined ? "receiving" : null
      : coverage === "none" && windows.length === 0
        ? "unavailable"
        : (windows.length > 0 && coverage !== "whole") || (historyBroken && realTrades.length === 0)
          ? "failed"
          : realTrades.length === 0 && (historyPending || pendingDays > 0) ? "receiving" : null;
  const rulesGap: HistoryGap | null = coverage === "none"
    ? "unavailable"
    : demoMode || !historyEnabled || fillRequest !== null
    ? null
    : historyBroken
      ? periodTrades.length === 0 ? "failed" : null
      : historyPending || realizedPending || pendingDays > 0 ? "receiving" : null;
  const saleStatusOf = (sale: OpenSale): SaleStatus => {
    if (historyRange !== null && sale.day < historyRange[0] && !received.has(sale.day)) return "unavailable";
    const asked = askedDays === "all" || (askedDays !== null && askedDays.some(([from, to]) => sale.day >= from && sale.day <= to));
    if (!received.has(sale.day) && !asked) {
      if (sale.code !== shownCode || symbolStatus === "whole") return "unasked";
      return symbolStatus;
    }
    if (historyBroken) return "failed";
    return asked && (historyPending || pendingDays > 0) ? "receiving" : "unmatched";
  };
  const setPeriod = useJournalStore((s) => s.setPeriod);
  const setIncome = useJournalStore((s) => s.setIncome);
  const setRulesRange = useJournalStore((s) => s.setRulesRange);
  const showToday = () => {
    if (income !== null) setIncome({ ...incomePeriod, picked: [today, today] });
    else if (ruled !== null) setRulesRange([today, today]);
    else setPeriod({ type: "day", anchor: today });
  };
  const retryHistory = () => {
    void refetchHistory();
    symbolHistory.retry();
    void queryClient.invalidateQueries(unsettledRealizedSales(accountRef, fallbackToday));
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
      <div className="jrn-root" data-fill={tab === "review" ? undefined : ""} data-private="" data-testid="journal-page">
        {pastCut !== null && <PastUnavailableNotice before={pastCut.before} />}
        {todayOnly ? (
          <TodayOnlyNotice onToday={showToday} />
        ) : income !== null ? (
          <IncomeView
            accountRef={accountRef}
            connected={historyEnabled}
            trades={allTrades}
            sales={demoMode ? NO_SALES : (realizedSales ?? NO_SALES)}
            period={incomePeriod}
            range={income}
            first={OLDEST_PICKABLE_DAY}
            today={fallbackToday}
            coverage={coverage}
            cutFrom={cutFrom}
            counted={demoMode || (coverage === "whole" && !fillsOnDemand && !historyPending && pendingDays === 0)}
            gap={incomeGap}
            gapText={initialErrorText}
            fillRequest={fillRequest}
            isSyncingHistory={isSyncingHistory}
            pendingDays={pendingDays}
            historyError={incomeGap === "failed" ? null : historyError}
            onRetryHistory={retryHistory}
          />
        ) : ruled !== null ? (
          <RulesView
            allTrades={allTrades}
            held={heldNow}
            trades={periodTrades}
            notes={notes}
            patterns={patternIndex}
            range={ruled}
            first={OLDEST_PICKABLE_DAY}
            today={fallbackToday}
            cutFrom={cutFrom}
            gap={rulesGap}
            gapText={initialErrorText}
            fillRequest={fillRequest}
            isSyncingHistory={isSyncingHistory}
            pendingDays={pendingDays}
            historyError={rulesGap === "failed" ? null : historyError}
            onRetryHistory={retryHistory}
          />
        ) : isInitialLoading && !periodPicked ? (
          <div className="jrn-state-wrap">
            <Skeleton label="매매 복기 데이터를 불러오는 중" rows={8} />
          </div>
        ) : isInitialError && !periodPicked ? (
          <div className="jrn-state-wrap">
            <ErrorState message={initialErrorText} retry={retryHistory} />
          </div>
        ) : (
          <JournalStudioView
            allTrades={allTrades}
            holdings={heldNow}
            symbolSoldDays={demoMode ? 0 : symbolHistory.soldDays}
            symbolHistory={demoMode ? "whole" : symbolStatus}
            onShownCode={setShownCode}
            periodTrades={periodTrades}
            filteredTrades={filteredTrades}
            visibleList={visibleList}
            held={{ period: periodHeld, filtered: filteredHeld, visible: visibleHeld, notice: demoMode ? null : held.notice }}
            sales={periodSales}
            saleStatusOf={saleStatusOf}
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
            judged={judged}
            hasRules={rules.length > 0}
            nearestTradedDay={nearestTradedDay}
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
