import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExecutionForensic } from "../../api/generated/ExecutionForensic";
import { Segmented } from "../ui/Segmented";
import { FilteredResults } from "./FilteredResults";
import { FillsTable } from "./FillsTable";
import { JournalCandleChart } from "./JournalCandleChart";
import { JournalEntryCard } from "./JournalEntryCard";
import { JournalForensicsPanel } from "./JournalForensicsPanel";
import { JournalSummaryBand } from "./JournalSummaryBand";
import { JournalTopBar } from "./JournalTopBar";
import { MEMO_INPUT_ID, MemoPanel } from "./MemoPanel";
import {
  activeFilterTokens,
  autoTfForTrades,
  buildDaySymbolGroups,
  clamp,
  dayShortLabel,
  formatCompactWon,
  formatHoldDuration,
  formatMinutes,
  formatPct,
  formatPeriodLabel,
  formatWon,
  isPeriodAtToday,
  matchTradeFilter,
  resolveNote,
  toneClass,
  tradePnl,
  tradeRetPct,
} from "./journalEngine";
import { useJournalStore } from "./journalStore";
import {
  JOURNAL_TFS,
  type JournalBar,
  type JournalFill,
  type JournalNote,
  type JournalSummary,
  type JournalSymbolGroup,
  type JournalTrade,
} from "./journalTypes";
import { JournalPatternSection, type JournalPatternData } from "./JournalPatternSection";
import { JournalWhereSection } from "./JournalWhereSection";
import { ReplayBar } from "./replay/ReplayBar";
import { useReplay } from "./replay/useReplay";
import { isReviewed, nextUnreviewed, observations, pnlBuckets } from "./review";
import { JournalRulesSection } from "./rules/JournalRulesSection";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { TradeList } from "./TradeList";
import type { NoteSaveState } from "./usePublicJournalNotes";
import { useStudioShortcuts } from "./useStudioShortcuts";

interface Props {
  readonly allTrades: readonly JournalTrade[];
  readonly periodTrades: readonly JournalTrade[];
  readonly filteredTrades: readonly JournalTrade[];
  readonly visibleList: readonly JournalTrade[];
  readonly summary: JournalSummary;
  readonly range: readonly [string, string];
  readonly today: string;
  readonly hasRealTrades: boolean;
  readonly isSyncingHistory: boolean;
  readonly pendingDays: number;
  readonly historyError: string | null;
  readonly onRetryHistory: () => void;
  readonly pattern: JournalPatternData;
  readonly notesOverride?: Record<string, JournalNote>;
  readonly noteSaveState?: NoteSaveState;
  readonly onSaveMemo?: (trade: JournalTrade, memo: string, fallbackTags: readonly string[]) => void;
  readonly onToggleTradeTag?: (trade: JournalTrade, tag: string, fallbackMemo: string, fallbackTags: readonly string[]) => void;
  readonly onFlushMemo?: () => void;
  readonly forensicsItems?: readonly ExecutionForensic[];
  readonly forensicsLoading?: boolean;
}

type ResolvedSelection =
  | { readonly kind: "group"; readonly group: JournalSymbolGroup }
  | { readonly kind: "trade"; readonly group: JournalSymbolGroup; readonly trade: JournalTrade };

export function JournalStudioView({
  allTrades,
  periodTrades,
  filteredTrades,
  visibleList,
  summary,
  range,
  today,
  hasRealTrades,
  isSyncingHistory,
  pendingDays,
  historyError,
  onRetryHistory,
  pattern,
  notesOverride,
  noteSaveState,
  onSaveMemo,
  onToggleTradeTag,
  onFlushMemo,
  forensicsItems = [],
  forensicsLoading = false,
}: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollTop = () => {
    rootRef.current?.closest(".page-stage")?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const period = useJournalStore((s) => s.period);
  const afterCost = useJournalStore((s) => s.afterCost);
  const filters = useJournalStore((s) => s.filters);
  const sort = useJournalStore((s) => s.sort);
  const sortDir = useJournalStore((s) => s.sortDir);
  const quick = useJournalStore((s) => s.quick);
  const selection = useJournalStore((s) => s.selection);
  const tfOverride = useJournalStore((s) => s.tf);
  const demoMode = useJournalStore((s) => s.demoMode);
  const storeNotes = useJournalStore((s) => s.notes);
  const notes = notesOverride ?? storeNotes;

  const clearFilter = useJournalStore((s) => s.clearFilter);
  const setSort = useJournalStore((s) => s.setSort);
  const setQuick = useJournalStore((s) => s.setQuick);
  const selectTrade = useJournalStore((s) => s.selectTrade);
  const selectGroup = useJournalStore((s) => s.selectGroup);
  const setTf = useJournalStore((s) => s.setTf);
  const setDemoMode = useJournalStore((s) => s.setDemoMode);
  const saveMemo = useJournalStore((s) => s.saveMemo);
  const toggleTradeTag = useJournalStore((s) => s.toggleTradeTag);
  const toggleFilter = useJournalStore((s) => s.toggleFilter);
  const patternRequested = useJournalStore((s) => s.patternRequested);
  const requestPatterns = useJournalStore((s) => s.requestPatterns);

  const [highlightFill, setHighlightFill] = useState<JournalFill | null>(null);
  const [resetTick, setResetTick] = useState(0);
  const [savedFlash, setSavedFlash] = useState(false);
  const [bars, setBars] = useState<readonly JournalBar[]>([]);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const symbolNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of allTrades) map.set(t.code, t.name);
    return map;
  }, [allTrades]);

  const periodSymbols = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of periodTrades) map.set(t.code, t.name);
    if (filters.sym !== null && !map.has(filters.sym)) {
      map.set(filters.sym, symbolNames.get(filters.sym) ?? filters.sym);
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], "ko"));
  }, [periodTrades, filters.sym, symbolNames]);

  const groups = useMemo(
    () => buildDaySymbolGroups(visibleList, sort, sortDir, afterCost),
    [visibleList, sort, sortDir, afterCost],
  );

  const resolved = useMemo<ResolvedSelection | null>(() => {
    if (groups.length === 0) return null;
    if (selection?.kind === "trade") {
      for (const group of groups) {
        const trade = group.trades.find((t) => t.id === selection.id);
        if (trade !== undefined) return { kind: "trade", group, trade };
      }
    }
    if (selection?.kind === "group") {
      const group = groups.find((g) => g.key === selection.key);
      if (group !== undefined) {
        return group.trades.length > 1
          ? { kind: "group", group }
          : { kind: "trade", group, trade: group.trades[0]! };
      }
    }
    const first = groups[0]!;
    return first.trades.length > 1
      ? { kind: "group", group: first }
      : { kind: "trade", group: first, trade: first.trades[0]! };
  }, [groups, selection]);

  const activeGroup = resolved?.group ?? null;
  const selectedTrade = resolved?.kind === "trade" ? resolved.trade : null;
  const activeTrades = useMemo(
    () => (resolved === null ? [] : resolved.kind === "group" ? resolved.group.trades : [resolved.trade]),
    [resolved],
  );
  const activeTf = activeTrades.length > 0 ? tfOverride ?? autoTfForTrades(activeTrades) : "1";

  const glyphCap = useMemo(() => {
    if (visibleList.length === 0) return 5;
    const reaches = visibleList.map((t) => Math.max(t.mfe, -t.mae, Math.abs(t.exitRet))).sort((a, b) => a - b);
    return Math.max(1.2, reaches[Math.floor((reaches.length - 1) * 0.9)] ?? 5);
  }, [visibleList]);

  const showDayHeaders = sort === "time" && range[0] !== range[1];
  const tokens = useMemo(() => activeFilterTokens(filters, symbolNames), [filters, symbolNames]);
  const extraTokens = useMemo(() => tokens.filter((t) => t.key !== "sym" && t.key !== "tag"), [tokens]);

  const selectionIdentity = resolved === null ? "" : resolved.kind === "group" ? `g:${resolved.group.key}` : `t:${resolved.trade.id}`;
  useEffect(() => {
    setHighlightFill(null);
  }, [selectionIdentity]);

  const activeTotals = useMemo(() => {
    let net = 0;
    let buyAmt = 0;
    let sellAmt = 0;
    let cost = 0;
    let qty = 0;
    let buyCount = 0;
    let sellCount = 0;
    for (const t of activeTrades) {
      net += tradePnl(t, afterCost);
      buyAmt += t.buyAmt;
      sellAmt += t.sellAmt;
      cost += t.cost;
      qty += t.qty;
      buyCount += t.buys.length;
      sellCount += t.sells.length;
    }
    return {
      net,
      buyAmt,
      sellAmt,
      cost,
      qty,
      buyCount,
      sellCount,
      avgBuy: qty > 0 ? buyAmt / qty : 0,
      avgSell: qty > 0 ? sellAmt / qty : 0,
      retPct: buyAmt > 0 ? (net / buyAmt) * 100 : 0,
    };
  }, [activeTrades, afterCost]);

  const selectedNote = selectedTrade ? resolveNote(selectedTrade, notes) : null;
  const activeForensics = useMemo(() => {
    if (forensicsItems.length === 0 || activeTrades.length === 0) return [];
    const orderNos = new Set<string>();
    for (const trade of activeTrades) {
      for (const fill of trade.buys) orderNos.add(fill.orderNo);
      for (const fill of trade.sells) orderNos.add(fill.orderNo);
    }
    return forensicsItems.filter((item) => orderNos.has(item.orderNo));
  }, [forensicsItems, activeTrades]);
  const periodLabel = formatPeriodLabel(period, range);
  const bucketTrades = useMemo(
    () => periodTrades.filter((t) => matchTradeFilter(t, filters, notes, afterCost, pattern.index, "day")),
    [periodTrades, filters, notes, afterCost, pattern.index],
  );
  const buckets = useMemo(
    () => pnlBuckets(bucketTrades, range, period.type, afterCost),
    [bucketTrades, range, period.type, afterCost],
  );
  const reviewed = useCallback((trade: JournalTrade) => isReviewed(resolveNote(trade, notes)), [notes]);
  const reviewedCount = useMemo(() => filteredTrades.filter(reviewed).length, [filteredTrades, reviewed]);
  const ordered = useMemo(() => groups.flatMap((g) => g.trades), [groups]);
  const upcoming = selectedTrade === null ? null : nextUnreviewed(ordered, selectedTrade.id, reviewed);
  const replay = useReplay(selectedTrade, bars, activeTf);
  const observed = useMemo(
    () => (selectedTrade === null || replay.active ? [] : observations(selectedTrade, periodTrades, bars, activeTf, periodLabel, afterCost)),
    [selectedTrade, replay.active, periodTrades, bars, activeTf, periodLabel, afterCost],
  );

  const triggerFlash = () => {
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1100);
  };

  const toggleTag = (tag: string) => {
    if (selectedTrade === null) return;
    if (onToggleTradeTag !== undefined) {
      onToggleTradeTag(selectedTrade, tag, selectedTrade.defaultMemo, selectedTrade.defaultTags);
    } else {
      toggleTradeTag(selectedTrade.id, tag, selectedTrade.defaultMemo, selectedTrade.defaultTags);
      triggerFlash();
    }
  };

  const writeMemo = (memo: string) => {
    if (selectedTrade === null) return;
    if (onSaveMemo !== undefined) {
      onSaveMemo(selectedTrade, memo, selectedTrade.defaultTags);
    } else {
      saveMemo(selectedTrade.id, memo, selectedTrade.defaultTags);
      triggerFlash();
    }
  };

  const goNext = () => {
    if (upcoming === null) return;
    onFlushMemo?.();
    selectTrade(upcoming.id);
  };

  useStudioShortcuts({
    moveGroup: (delta) => {
      if (groups.length === 0) return;
      const at = groups.findIndex((g) => g.key === activeGroup?.key);
      const next = groups[clamp((at < 0 ? 0 : at) + delta, 0, groups.length - 1)]!;
      if (next.trades.length > 1) selectGroup(next.key);
      else selectTrade(next.trades[0]!.id);
    },
    moveRound: (delta) => {
      if (activeGroup === null || activeGroup.trades.length < 2) return;
      const at = resolved?.kind === "trade" ? activeGroup.trades.findIndex((t) => t.id === resolved.trade.id) + 1 : 0;
      const next = clamp(at + delta, 0, activeGroup.trades.length);
      if (next === 0) selectGroup(activeGroup.key);
      else selectTrade(activeGroup.trades[next - 1]!.id);
    },
    chooseTf: setTf,
    resetView: () => setResetTick((value) => value + 1),
    escape: () => (replay.active ? replay.close() : clearFilter("*")),
    nextTrade: goNext,
    focusMemo: () => document.getElementById(MEMO_INPUT_ID)?.focus(),
    openShortcuts: () => setShortcutsOpen(true),
    replayToggle: replay.available ? replay.toggle : null,
    replayStep: replay.active ? replay.step : null,
  });

  const detailMeta = useMemo(() => {
    if (resolved === null) return "";
    if (resolved.kind === "group") {
      const g = resolved.group;
      const venueTag = g.hasNxt ? "NXT · " : "";
      return `${g.code} · ${venueTag}${dayShortLabel(g.day)} ${formatMinutes(g.earliestEntryMin)}–${formatMinutes(g.latestExitMin)}`;
    }
    const t = resolved.trade;
    const venueTag = t.venue === "nxt" ? "NXT · " : "";
    const span = t.swing
      ? `${dayShortLabel(t.entryDay)} ${formatMinutes(t.entryMin)} → ${dayShortLabel(t.exitDay)} ${formatMinutes(t.exitMin)}`
      : `${dayShortLabel(t.exitDay)} ${formatMinutes(t.entryMin)}–${formatMinutes(t.exitMin)}`;
    return `${t.code} · ${venueTag}${span}`;
  }, [resolved]);

  return (
    <div ref={rootRef} className="jrn-shell">
      <JournalTopBar
        periodLabel={periodLabel}
        atToday={isPeriodAtToday(period, range, today)}
        today={today}
        symbols={periodSymbols}
        tokens={extraTokens}
        summary={summary}
        reviewedCount={reviewedCount}
        tradeCount={filteredTrades.length}
        isSyncingHistory={isSyncingHistory}
        pendingDays={pendingDays}
        historyError={historyError}
        onRetryHistory={onRetryHistory}
      />

      <div className="jrn-studio-page">
        <JournalSummaryBand
          periodLabel={periodLabel}
          allPeriod={period.type === "all"}
          afterCost={afterCost}
          summary={summary}
          buckets={buckets}
          activeBucket={period.type === "day" ? (selectedTrade?.id ?? null) : filters.day}
          onPick={(bucket) => (period.type === "day" ? selectTrade(bucket.key) : toggleFilter("day", bucket.key))}
        />

        <section className="jrn-studio page-split" aria-label="타점 복기 스튜디오">
          <TradeList
            groups={groups}
            count={visibleList.length}
            sort={sort}
            quick={quick}
            activeKey={activeGroup?.key ?? null}
            showDayHeaders={showDayHeaders}
            singleDay={range[0] === range[1]}
            afterCost={afterCost}
            glyphCap={glyphCap}
            filtered={tokens.length > 0 || quick !== "all"}
            syncing={isSyncingHistory}
            demoOffered={!hasRealTrades && !demoMode}
            reviewed={reviewed}
            onSort={setSort}
            onQuick={setQuick}
            onSelect={(group) => (group.trades.length > 1 ? selectGroup(group.key) : selectTrade(group.trades[0]!.id))}
            onClear={() => clearFilter("*")}
            onDemo={() => setDemoMode(true)}
          />

          <section className="jrn-detail-col" aria-label="개별 거래 타점 복기">
            {resolved === null || activeGroup === null ? (
              <div className="jrn-detail-empty">거래를 선택하면 차트와 체결 내역이 표시됩니다</div>
            ) : (
              <>
                <div className="jrn-d-head">
                  <div className="jrn-d-title">
                    <b className="page-section-title" data-testid="journal-detail-name">{activeGroup.name}</b>
                    <span className="jrn-code jrn-mono">{detailMeta}</span>
                  </div>
                  <div className="jrn-d-head-right">
                    <div className="jrn-d-pnl-pair">
                      <b className={toneClass(activeTotals.net) ? `jrn-${toneClass(activeTotals.net)}` : ""}>
                        {`${formatWon(activeTotals.net)}원`}
                      </b>
                      <span className={toneClass(activeTotals.retPct) ? `jrn-${toneClass(activeTotals.retPct)}` : ""}>
                        {formatPct(activeTotals.retPct)}
                      </span>
                    </div>
                    <Segmented
                      label="봉 주기"
                      mode="pressed"
                      size="sm"
                      value={activeTf}
                      options={JOURNAL_TFS.map(({ tf, label }) => ({ value: tf, label }))}
                      onChange={(tf) => setTf(tf)}
                    />
                  </div>
                </div>

                {activeGroup.trades.length > 1 && (
                  <div className="jrn-rt-tabs" role="group" aria-label="회차 선택" data-testid="journal-rt-tabs">
                    <button
                      type="button"
                      className="jrn-rt-tab"
                      aria-pressed={resolved.kind === "group"}
                      data-testid="journal-rt-tab-all"
                      onClick={() => selectGroup(activeGroup.key)}
                    >
                      <span>{`전체 ${activeGroup.trades.length}건`}</span>
                      <span className={toneClass(activeGroup.net) ? `jrn-${toneClass(activeGroup.net)}` : ""}>
                        {formatWon(activeGroup.net)}
                      </span>
                    </button>
                    {activeGroup.trades.map((t, idx) => {
                      const tp = tradePnl(t, afterCost);
                      const tr = tradeRetPct(t, afterCost);
                      const dotTone = tp > 0 ? "up" : tp < 0 ? "dn" : "flat";
                      const label = t.swing
                        ? `${idx + 1}회 스윙`
                        : `${idx + 1}회 ${formatMinutes(t.entryMin)}–${formatMinutes(t.exitMin)}`;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className="jrn-rt-tab"
                          aria-pressed={selectedTrade?.id === t.id}
                          data-testid={`journal-rt-tab-${idx + 1}`}
                          onClick={() => selectTrade(t.id)}
                        >
                          <span className={`jrn-wl-dot jrn-wl-dot-${dotTone}`} aria-hidden="true" />
                          <span>{label}</span>
                          <span className={toneClass(tr) ? `jrn-${toneClass(tr)}` : ""}>{formatPct(tr)}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <dl className="jrn-d-stats">
                  <div>
                    <dt>평단 → 청산</dt>
                    <dd>{`${formatWon(activeTotals.avgBuy, false)} → ${formatWon(activeTotals.avgSell, false)}원`}</dd>
                  </div>
                  {selectedTrade !== null ? (
                    <div>
                      <dt>보유</dt>
                      <dd>{formatHoldDuration(selectedTrade)}</dd>
                    </div>
                  ) : (
                    <div>
                      <dt>승패</dt>
                      <dd>{`${activeGroup.wins}승 ${activeGroup.losses}패`}</dd>
                    </div>
                  )}
                  <div>
                    <dt>수량 · 금액</dt>
                    <dd>{`${activeTotals.qty.toLocaleString("ko-KR")}주 · ${formatCompactWon(activeTotals.buyAmt, false)}`}</dd>
                  </div>
                  {selectedTrade !== null ? (
                    <div>
                      <dt>보유 중 최저 / 최고</dt>
                      <dd>
                        {selectedTrade.measuredExcursion ? (
                          <>
                            <span className="jrn-dn">{formatPct(selectedTrade.mae)}</span>
                            <small> / </small>
                            <span className="jrn-up">{formatPct(selectedTrade.mfe)}</span>
                          </>
                        ) : (
                          "—"
                        )}
                      </dd>
                    </div>
                  ) : (
                    <div>
                      <dt>체결</dt>
                      <dd>{`매수 ${activeTotals.buyCount} · 매도 ${activeTotals.sellCount}`}</dd>
                    </div>
                  )}
                </dl>

                <JournalCandleChart
                  trades={activeTrades}
                  tf={activeTf}
                  today={today}
                  afterCost={afterCost}
                  highlightFill={highlightFill}
                  resetTick={resetTick}
                  replayCutTime={replay.cutTime}
                  replayTrade={replay.shownTrade}
                  onBars={setBars}
                />

                {selectedTrade !== null && <ReplayBar replay={replay} />}

                <JournalForensicsPanel items={activeForensics} loading={forensicsLoading} />

                <div className="jrn-d-foot">
                  {selectedTrade !== null && selectedNote !== null ? (
                    <MemoPanel
                      trade={selectedTrade}
                      note={selectedNote}
                      saveState={noteSaveState}
                      savedFlash={savedFlash}
                      observations={observed}
                      reviewed={isReviewed(selectedNote)}
                      hasNext={upcoming !== null}
                      onToggleTag={toggleTag}
                      onMemo={writeMemo}
                      onFlush={() => onFlushMemo?.()}
                      onNext={goNext}
                      onShortcuts={() => setShortcutsOpen((open) => !open)}
                    />
                  ) : (
                    <div className="jrn-memo-area">
                      <h3>
                        <span className="page-part-title">회차별 메모</span>
                        <span className="jrn-mute">{`${activeGroup.trades.length}건`}</span>
                      </h3>
                      <div className="jrn-group-memos" data-testid="journal-group-memos">
                        {activeGroup.trades.map((t, idx) => {
                          const n = resolveNote(t, notes);
                          const tr = tradeRetPct(t, afterCost);
                          const text = n.memo || n.tags.map((x) => `#${x}`).join(" ");
                          return (
                            <button key={t.id} type="button" className="jrn-group-memo-item" onClick={() => selectTrade(t.id)}>
                              <span className="jrn-gm-head">
                                <b>{`${idx + 1}회 · ${formatMinutes(t.entryMin)}–${formatMinutes(t.exitMin)}`}</b>
                                <span className={toneClass(tr) ? `jrn-${toneClass(tr)}` : ""}>{formatPct(tr)}</span>
                              </span>
                              <span className={text !== "" ? "jrn-gm-body" : "jrn-gm-empty"}>{text !== "" ? text : "메모 작성"}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <FillsTable
                    trades={activeTrades}
                    grouped={resolved.kind === "group"}
                    day={activeGroup.day}
                    afterCost={afterCost}
                    highlight={highlightFill}
                    onHighlight={setHighlightFill}
                  />
                </div>
              </>
            )}
          </section>
        </section>

        {selectedTrade !== null && (
          <JournalEntryCard
            trade={selectedTrade}
            reading={pattern.readings.get(selectedTrade.id)}
            status={pattern.status}
            requested={patternRequested}
            afterCost={afterCost}
            activeKey={filters.pattern}
            periodTrades={periodTrades}
            patternIndex={pattern.index}
            onRequest={requestPatterns}
            onRetry={pattern.retry}
            onToggle={(key) => toggleFilter("pattern", key)}
          />
        )}

        <JournalWhereSection
          periodTrades={periodTrades}
          patternIndex={pattern.index}
          filteredListCount={visibleList.length}
          onScrollTop={scrollTop}
        />
        <JournalRulesSection
          trades={filteredTrades}
          periodTradeCount={periodTrades.length}
          notes={notes}
          patterns={pattern.index}
          afterCost={afterCost}
          demo={demoMode}
          today={today}
          onClearFilters={() => clearFilter("*")}
        />
        <JournalPatternSection
          periodTrades={periodTrades}
          pattern={pattern}
          filteredListCount={visibleList.length}
          onScrollTop={scrollTop}
        />
        <FilteredResults
          periodTrades={periodTrades}
          filteredTrades={filteredTrades}
          notes={notes}
          patterns={pattern.index}
          afterCost={afterCost}
          demo={demoMode}
          onPick={(trade) => {
            selectTrade(trade.id);
            scrollTop();
          }}
          onShowList={scrollTop}
        />
        {shortcutsOpen && (
          <ShortcutsDialog
            anchor={() => rootRef.current?.querySelector<HTMLElement>("[data-testid=journal-shortcuts]") ?? rootRef.current}
            onClose={() => setShortcutsOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
