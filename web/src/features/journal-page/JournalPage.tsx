import { PATTERN_CONDITIONS } from "./journalPatternConditions";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useOrdersStatus } from "../../session/system";
import { realizedRange } from "../../journal/realizedSales";
import { useEntryContexts, useExecutionForensics, useRealizedSales, useTradingExecutionHistory } from "../../journal/tradingApi";
import { useHasOrderableAccount } from "../order/KeyGate";
import { usePublicMode } from "../../api/serverMode";
import { ordersRuntime } from "../../orders/start";
import { useOrderAccount } from "../order/useOrderAccount";
import { ErrorState, Skeleton } from "../overlay/State";
import { PageFrame } from "../pages/PageFrame";
import { JOURNAL_ANALYTICS_PATH } from "../page-rail/pages";
import { usePhoneShellChrome } from "../phone-shell/phoneChromeContext";
import { PhoneShellHeader } from "../phone-shell/PhoneShellHeader";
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
import { openSales, salesMatchingFilters, summaryWithSales, withRealizedCosts, type OpenSale, type SaleStatus } from "./realizedTrades";
import { isReviewed, matchesQuick } from "./review";
import { JournalTabs } from "./JournalTabs";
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

interface AccumulatedHistory {
  readonly accountKey: string;
  readonly days: ReadonlyMap<string, readonly TradingExecution[]>;
}

interface ContentProps {
  readonly isAnalytics: boolean;
  readonly publicMode: boolean;
  readonly desktop: boolean;
}

function PhoneJournalNoKey({ pageTitle }: { readonly pageTitle: string }) {
  const chrome = usePhoneShellChrome();
  const noop = () => {};
  return (
    <div className="phone-shell-screen phone-jrn-root" data-testid="journal-page">
      <PhoneShellHeader
        menuOpen={chrome?.menuOpen ?? false}
        menuButtonRef={chrome?.menuButtonRef}
        title={pageTitle}
        onOpenMenu={chrome?.onOpenMenu ?? noop}
        onOpenHome={chrome?.onOpenHome ?? noop}
        onOpenSearch={chrome?.onOpenSearch ?? noop}
      />
      <div className="phone-shell-scroll">
        <PublicNoKeyNotice />
      </div>
    </div>
  );
}

export function JournalPage() {
  const { pathname } = useLocation();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const isAnalytics = pathname.replace(/\/+$/, "") === JOURNAL_ANALYTICS_PATH;
  const pageTitle = isAnalytics ? "수익 분석" : "매매 복기";
  const publicMode = usePublicMode();
  const demoMode = useJournalStore((s) => s.demoMode);
  const keyConnected = useHasOrderableAccount();

  if (publicMode && !keyConnected && !demoMode) {
    if (!desktop) {
      return <PhoneJournalNoKey pageTitle={pageTitle} />;
    }
    return (
      <PageFrame title={pageTitle} fullWidth>
        <div className="jrn-root" data-testid="journal-page">
          <PublicNoKeyNotice />
        </div>
      </PageFrame>
    );
  }

  return (
    <JournalContent
      isAnalytics={isAnalytics}
      publicMode={publicMode}
      desktop={desktop}
    />
  );
}

function JournalContent({ isAnalytics, publicMode, desktop }: ContentProps) {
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
  const syncInitialAnchor = useJournalStore((s) => s.syncInitialAnchor);
  const clearFilter = useJournalStore((s) => s.clearFilter);
  const patternRequested = useJournalStore((s) => s.patternRequested);

  const fallbackToday = useMemo(() => todayKstIso(), []);
  const historyRange = useMemo<readonly [string, string] | null>(() => {
    if (publicMode && period.type === "day") {
      const anchor = normalizeDayString(period.anchor || fallbackToday);
      const from = formatUtcMsToDay(parseDayUtcMs(anchor) - 14 * 86_400_000);
      return [from, anchor];
    }
    return computeHistoryQueryRange(period, fallbackToday);
  }, [publicMode, period, fallbackToday]);
  const historyEnabled = !demoMode && engineConnected && accountReady;
  const pickedDay = selection?.kind === "group" ? selection.key.slice(0, 10) : filters.day?.length === 10 ? filters.day : null;
  const pickedDayRef = useRef(pickedDay);
  useEffect(() => {
    pickedDayRef.current = pickedDay;
  }, [pickedDay]);
  const wantedDay = useCallback(() => pickedDayRef.current, []);
  const historyQuery = useTradingExecutionHistory(accountRef, historyRange, historyEnabled, wantedDay);
  const { data: historyResult, dataUpdatedAt: historyUpdatedAt, isFetching: historyFetching, isError: historyHasError, isPending: historyPending, refetch: refetchHistory } = historyQuery;
  const historyData = historyResult?.history;

  const serverToday = useMemo(() => {
    const raw = historyData?.today ?? "";
    return raw !== "" ? normalizeDayString(raw) : "";
  }, [historyData?.today]);

  const today = serverToday || fallbackToday;

  const [accumulated, setAccumulated] = useState<AccumulatedHistory>(() => ({
    accountKey,
    days: new Map(),
  }));

  useEffect(() => {
    setAccumulated((prev) =>
      prev.accountKey === accountKey ? prev : { accountKey, days: new Map() },
    );
  }, [accountKey]);

  useEffect(() => {
    if (historyData === undefined) return;
    setAccumulated((prev) => {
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
          if (existingDay >= from && existingDay <= to && !returnedDays.has(existingDay)) {
            next.delete(existingDay);
          }
        }
      }
      return { accountKey, days: next };
    });
  }, [accountKey, historyData]);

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

  const rangeKey = historyRange === null ? "all" : `${historyRange[0]}..${historyRange[1]}`;
  const backfillScopeKey = `${accountKey}|${rangeKey}`;
  const pendingFromServer = historyData?.pendingDays ?? 0;

  const historyStalled = usePendingDaysBackfill({
    scopeKey: backfillScopeKey,
    enabled: !demoMode,
    pendingDays: pendingFromServer,
    isFetching: historyFetching,
    isError: historyHasError,
    refetch: refetchHistory,
  });

  useEffect(() => {
    if (serverToday !== "") syncInitialAnchor(serverToday);
  }, [serverToday, syncInitialAnchor]);

  const mergedHistory = useMemo(
    () =>
      combineDayExecutionsWithForensics(
        daysForAccount,
        forensicsQuery.data?.date ?? "",
        forensicsQuery.data?.items ?? [],
      ),
    [daysForAccount, forensicsQuery.data?.date, forensicsQuery.data?.items],
  );

  const realizedSpan = useMemo(() => realizedRange(accountRef, today), [accountRef, today]);
  const realizedQuery = useRealizedSales(accountRef, realizedSpan, historyEnabled);
  const realizedSales = realizedQuery.data;
  const realTrades = useMemo(() => withRealizedCosts(buildRoundTrips(mergedHistory), realizedSales ?? []), [mergedHistory, realizedSales]);
  const demoTrades = useMemo(() => (demoMode ? generateDemoTrades(today) : []), [demoMode, today]);
  const allTrades = demoMode ? demoTrades : realTrades;

  const range = useMemo(() => computePeriodRange(period, allTrades, today), [period, allTrades, today]);

  const periodSales = useMemo(() => {
    if (demoMode || (desktop && isAnalytics) || realizedSpan === null || realizedSales === undefined) return NO_SALES;
    if (period.type === "all" || range[0] < realizedSpan[0]) return NO_SALES;
    return openSales(realTrades, realizedSales.filter((sale) => sale.day >= range[0] && sale.day <= range[1]));
  }, [demoMode, desktop, isAnalytics, realizedSpan, realizedSales, period.type, range, realTrades]);
  const filteredSales = useMemo(() => salesMatchingFilters(periodSales, filters, "all"), [periodSales, filters]);

  const publicNotes = usePublicJournalNotes(publicMode && !demoMode, accountRef, range, realTrades);
  const notes = publicMode && !demoMode ? publicNotes.notes : storeNotes;

  const periodTrades = useMemo(
    () => allTrades.filter((t) => t.exitDay >= range[0] && t.exitDay <= range[1]),
    [allTrades, range],
  );

  const contextsQuery = useEntryContexts(
    accountRef,
    historyRange,
    historyUpdatedAt,
    historyEnabled && patternRequested && historyData !== undefined && !historyFetching && pendingFromServer === 0,
  );
  const patternReadings = useMemo(
    () => demoMode ? new Map(allTrades.map((t, i) => [t.id, { context: { daily: { state: "measured", prevClose: 100 }, size: { state: "measured", marketCapWon: 5e12, avgValueWon20d: 2e10 }, volume: { state: "measured", intradayState: "measured", volumeToEntry: 2, prevVolumeToSameTime: 1, prevVolume: 1, avgVolume20d: 1, valueRankToEntry: 1 + (i % 300) }, market: { state: "measured", intradayState: "measured", indexChangePctAtEntry: (i % 5) - 2 }, intraday: { state: "measured", highToEntry: t.avgBuy * 1.02, lowToEntry: t.avgBuy * 0.98 }, flow: { state: "measured", programNetWonToEntry: ((i % 9) - 4) * 1e8, valueWonToEntry: 1e10 }, book: { state: "symbol_not_collected", asks: [], bids: [] }, price: t.avgBuy }, bins: new Map(PATTERN_CONDITIONS.map((c, k) => [c.id, c.bins[(i * (k + 3) + k) % c.bins.length]!])) } as never])) : buildPatternReadings(allTrades, contextsQuery.data?.items ?? []),
    [allTrades, demoMode, contextsQuery.data?.items],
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

  const summary = useMemo(
    () => summaryWithSales(aggregateSummary(filteredTrades, afterCost), filteredSales, afterCost),
    [filteredTrades, filteredSales, afterCost],
  );

  const pendingDays = demoMode ? 0 : pendingFromServer;
  const isSyncingHistory = !demoMode && (historyFetching || pendingDays > 0);
  const todayOnly = !demoMode && !historyFetching && isTodayOnlyError(historyQuery.error);
  const pastCut = !demoMode && !todayOnly && historyResult?.past.kind === "cut" ? historyResult.past : null;
  const isInitialLoading = !demoMode && historyEnabled && (historyPending || (!accountReady && ordersStatus.isPending)) && realTrades.length === 0 && filteredSales.length === 0;
  const isInitialError = !demoMode && historyHasError && !todayOnly && realTrades.length === 0 && filteredSales.length === 0;
  const historyErrorText = publicMode ? PUBLIC_HISTORY_ERROR_TEXT : "체결 이력을 불러오지 못했습니다";
  const initialErrorText = publicMode ? PUBLIC_HISTORY_ERROR_TEXT : "매매 복기 데이터를 불러오지 못했습니다";
  const historyBroken = historyHasError || historyStalled;
  const historyError = !demoMode && historyBroken && !todayOnly ? historyErrorText : null;
  const historyGap: HistoryGap | null =
    demoMode || !historyEnabled || (!historyPending && !historyBroken && pendingDays === 0)
      ? null
      : historyBroken
        ? periodTrades.length === 0 && filteredSales.length === 0 && (historyResult === undefined || pendingDays > 0) ? "failed" : null
        : filteredTrades.length === 0 && filteredSales.length === 0 ? "receiving" : null;
  const saleStatus: SaleStatus = historyBroken ? "failed" : historyPending || pendingDays > 0 ? "receiving" : "unmatched";
  const setPeriod = useJournalStore((s) => s.setPeriod);
  const retryHistory = () => {
    void refetchHistory();
    if (realizedSpan !== null) void realizedQuery.refetch();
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
        sales={periodSales}
        saleStatus={saleStatus}
        summary={summary}
        range={range}
        today={today}
        hasRealTrades={realTrades.length > 0}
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
        notesOverride={publicMode && !demoMode ? publicNotes.notes : undefined}
        noteSaveState={publicMode && !demoMode ? publicNotes.saveState : undefined}
        onSaveMemo={publicMode && !demoMode ? publicNotes.saveMemo : undefined}
        onToggleTradeTag={publicMode && !demoMode ? publicNotes.toggleTradeTag : undefined}
        onFlushMemo={publicMode && !demoMode ? publicNotes.flushPending : undefined}
        forensicsItems={demoMode ? [] : (forensicsQuery.data?.items ?? [])}
        forensicsLoading={!demoMode && forensicsEnabled && forensicsQuery.isPending}
      />
    );
  }

  return (
    <PageFrame title="매매 복기" titleAside={<JournalTabs analytics={isAnalytics} />} fullWidth>
      <div className="jrn-root" data-testid="journal-page">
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
            summary={summary}
            range={range}
            today={today}
            isSyncingHistory={isSyncingHistory}
            pendingDays={pendingDays}
            historyError={historyError}
            historyGap={historyGap}
            onRetryHistory={retryHistory}
          />
        ) : (
          <JournalStudioView
            allTrades={allTrades}
            periodTrades={periodTrades}
            filteredTrades={filteredTrades}
            visibleList={visibleList}
            sales={periodSales}
            saleStatus={saleStatus}
            summary={summary}
            range={range}
            today={today}
            hasRealTrades={realTrades.length > 0}
            isSyncingHistory={isSyncingHistory}
            pendingDays={pendingDays}
            historyError={historyError}
            historyGap={historyGap}
            onRetryHistory={retryHistory}
            pattern={{ readings: patternReadings, index: patternIndex, status: patternStatus, retry: () => void contextsQuery.refetch() }}
            notesOverride={publicMode && !demoMode ? publicNotes.notes : undefined}
            noteSaveState={publicMode && !demoMode ? publicNotes.saveState : undefined}
            onSaveMemo={publicMode && !demoMode ? publicNotes.saveMemo : undefined}
            onToggleTradeTag={publicMode && !demoMode ? publicNotes.toggleTradeTag : undefined}
            onFlushMemo={publicMode && !demoMode ? publicNotes.flushPending : undefined}
            forensicsItems={demoMode ? [] : (forensicsQuery.data?.items ?? [])}
            forensicsLoading={!demoMode && forensicsEnabled && forensicsQuery.isPending}
          />
        )}
      </div>
    </PageFrame>
  );
}
