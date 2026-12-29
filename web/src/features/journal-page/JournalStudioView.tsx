import { scrollBehavior } from "../../lib/motion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExecutionForensic } from "../../api/generated/ExecutionForensic";
import { FillsNeeded, type FillRequest } from "./AllFillsRequest";
import { FilteredResults } from "./FilteredResults";
import { isHeldId, soldAfterHeld, soldAlongside, type HeldInPeriod } from "./heldTrades";
import { hitHostOf } from "./hitHost";
import { FillsTable } from "./FillsTable";
import { fillOfKey, keyedFills } from "./journalFills";
import { JournalCandleChart } from "./JournalCandleChart";
import { JournalEntryCard } from "./JournalEntryCard";
import { JournalForensicsPanel } from "./JournalForensicsPanel";
import { JournalSummaryBand } from "./JournalSummaryBand";
import { JournalTopBar } from "./JournalTopBar";
import { MEMO_INPUT_ID, MemoPanel } from "./MemoPanel";
import { Observations } from "./Observations";
import {
  activeFilterTokens,
  autoTfForTrades,
  buildDaySymbolGroups,
  clamp,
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
  type JournalBar,
  type JournalNote,
  type JournalSummary,
  type JournalSymbolGroup,
  type JournalTrade,
} from "./journalTypes";
import { JournalPatternSection, type JournalPatternData } from "./JournalPatternSection";
import { HistoryGapState, type HistoryGap } from "./HistoryGapState";
import { JournalWhereSection } from "./JournalWhereSection";
import { ReplayBar } from "./replay/ReplayBar";
import { useReplay } from "./replay/useReplay";
import { isReviewed, matchesQuick, nextUnreviewed, observations, pnlBuckets } from "./review";
import { listRows, salesMatchingFilters, type OpenSale, type SaleStatus } from "./realizedTrades";
import { JournalRulesSection } from "./rules/JournalRulesSection";
import { SaleDetail } from "./SaleDetail";
import { TradeDetailHead, TradeFacts } from "./TradeDetail";
import { TradeList } from "./TradeList";
import type { NoteSaveState } from "./usePublicJournalNotes";
import { useSelectionStore } from "../../stores/selection";
import { useStudioShortcuts } from "./useStudioShortcuts";

interface Props {
  readonly allTrades: readonly JournalTrade[];
  readonly periodTrades: readonly JournalTrade[];
  readonly filteredTrades: readonly JournalTrade[];
  readonly visibleList: readonly JournalTrade[];
  readonly held: HeldInPeriod;
  readonly sales: readonly OpenSale[];
  readonly saleStatusOf: (sale: OpenSale) => SaleStatus;
  readonly counting: boolean;
  readonly fillRequest: FillRequest | null;
  readonly summary: JournalSummary;
  readonly range: readonly [string, string];
  readonly today: string;
  readonly hasRealTrades: boolean;
  readonly isSyncingHistory: boolean;
  readonly pendingDays: number;
  readonly historyError: string | null;
  readonly historyGap: HistoryGap | null;
  readonly onRetryHistory: () => void;
  readonly pattern: JournalPatternData;
  readonly notesOverride?: Record<string, JournalNote>;
  readonly noteSaveStateOf?: (tradeId: string) => NoteSaveState;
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
  held,
  sales,
  saleStatusOf,
  counting,
  fillRequest,
  summary,
  range,
  today,
  hasRealTrades,
  isSyncingHistory,
  pendingDays,
  historyError,
  historyGap,
  onRetryHistory,
  pattern,
  notesOverride,
  noteSaveStateOf,
  onSaveMemo,
  onToggleTradeTag,
  onFlushMemo,
  forensicsItems = [],
  forensicsLoading = false,
}: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollTop = () => {
    rootRef.current?.closest(".page-stage")?.scrollTo({ top: 0, behavior: scrollBehavior() });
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

  const [highlightKey, setHighlightKey] = useState<string | null>(null);
  const [resetTick, setResetTick] = useState(0);
  const [savedFlash, setSavedFlash] = useState(false);
  const [bars, setBars] = useState<readonly JournalBar[]>([]);

  const symbolNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const sale of sales) map.set(sale.code, sale.name);
    for (const t of [...allTrades, ...held.period]) map.set(t.code, t.name);
    return map;
  }, [allTrades, held.period, sales]);

  const periodSymbols = useMemo(() => {
    const map = new Map<string, string>();
    for (const sale of sales) map.set(sale.code, sale.name);
    for (const t of [...periodTrades, ...held.period]) map.set(t.code, t.name);
    if (filters.sym !== null && !map.has(filters.sym)) {
      map.set(filters.sym, symbolNames.get(filters.sym) ?? filters.sym);
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], "ko"));
  }, [periodTrades, held.period, sales, filters.sym, symbolNames]);

  const soldGroups = useMemo(
    () => buildDaySymbolGroups(visibleList, sort, sortDir, afterCost),
    [visibleList, sort, sortDir, afterCost],
  );
  const heldGroups = useMemo(
    () => buildDaySymbolGroups(held.visible, sort, sortDir, afterCost),
    [held.visible, sort, sortDir, afterCost],
  );
  const groups = useMemo(() => [...heldGroups, ...soldGroups], [heldGroups, soldGroups]);

  const shownSales = useMemo(() => salesMatchingFilters(sales, filters, quick), [sales, filters, quick]);
  const heldRows = useMemo(() => listRows(heldGroups, [], sort, sortDir, afterCost), [heldGroups, sort, sortDir, afterCost]);
  const soldRows = useMemo(() => listRows(soldGroups, shownSales, sort, sortDir, afterCost), [soldGroups, shownSales, sort, sortDir, afterCost]);
  const rows = useMemo(() => [...heldRows, ...soldRows], [heldRows, soldRows]);
  const activeSale = useMemo(() => {
    const picked = selection?.kind === "group" && !groups.some((group) => group.key === selection.key)
      ? shownSales.find((sale) => sale.key === selection.key)
      : undefined;
    if (picked !== undefined || groups.length > 0) return picked ?? null;
    const first = rows[0];
    return first?.kind === "sale" ? first.sale : null;
  }, [selection, groups, shownSales, rows]);

  const resolved = useMemo<ResolvedSelection | null>(() => {
    if (groups.length === 0 || activeSale !== null) return null;
    if (selection?.kind === "trade") {
      for (const group of groups) {
        const trade = group.trades.find((t) => t.id === selection.id);
        if (trade !== undefined) return { kind: "trade", group, trade };
      }
      if (isHeldId(selection.id)) {
        const trade = soldAfterHeld(selection.id, groups.flatMap((group) => group.trades));
        const group = groups.find((candidate) => trade !== undefined && candidate.trades.includes(trade));
        return trade === undefined || group === undefined ? null : { kind: "trade", group, trade };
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
  }, [groups, selection, activeSale]);

  const activeGroup = resolved?.group ?? null;
  const activeRowKey = activeSale !== null ? `sale:${activeSale.key}` : (activeGroup?.key ?? null);
  const selectedTrade = resolved?.kind === "trade" ? resolved.trade : null;
  const activeTrades = useMemo(
    () => (resolved === null ? [] : resolved.kind === "group" ? resolved.group.trades : [resolved.trade]),
    [resolved],
  );
  const activeTf = activeTrades.length > 0 ? tfOverride ?? autoTfForTrades(activeTrades) : "1";

  const glyphCap = useMemo(() => {
    const shown = [...visibleList, ...held.visible];
    if (shown.length === 0) return 5;
    const reaches = shown.map((t) => Math.max(t.afterBuy?.high ?? 0, -(t.afterBuy?.low ?? 0), Math.abs(t.exitRet))).sort((a, b) => a - b);
    return Math.max(1.2, reaches[Math.floor((reaches.length - 1) * 0.9)] ?? 5);
  }, [visibleList, held.visible]);

  const showDayHeaders = sort === "time" && range[0] !== range[1];
  const tokens = useMemo(() => activeFilterTokens(filters, symbolNames), [filters, symbolNames]);
  const extraTokens = useMemo(() => tokens.filter((t) => t.key !== "sym" && t.key !== "tag"), [tokens]);

  const selectionIdentity = resolved === null ? "" : resolved.kind === "group" ? `g:${resolved.group.key}` : `t:${resolved.trade.id}`;
  useEffect(() => {
    setHighlightKey(null);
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
    () => pnlBuckets(bucketTrades, range, period.type, afterCost, salesMatchingFilters(sales, { ...filters, day: null }, "all")),
    [bucketTrades, range, period.type, afterCost, sales, filters],
  );
  const reviewed = useCallback((trade: JournalTrade) => isReviewed(trade, notes[trade.id]), [notes]);
  const reviewable = useMemo(() => [...filteredTrades, ...held.filtered], [filteredTrades, held.filtered]);
  const reviewedCount = useMemo(() => reviewable.filter(reviewed).length, [reviewable, reviewed]);
  const ordered = useMemo(() => groups.flatMap((g) => g.trades), [groups]);
  const upcoming = selectedTrade === null ? null : nextUnreviewed(ordered, selectedTrade.id, reviewed);
  const replay = useReplay(selectedTrade, bars, activeTf);
  const unsold = replay.known.sold ? null : replay.shownTrade;
  const selectedHeld = selectedTrade?.held === undefined ? null : selectedTrade;
  const highlightFill = useMemo(() => fillOfKey(keyedFills(unsold === null ? activeTrades : [unsold]), highlightKey), [unsold, activeTrades, highlightKey]);
  const observed = useMemo(() => {
    if (selectedTrade === null || !replay.known.sold) return [];
    const seenBars = replay.cutTime === null ? bars : bars.filter((bar) => bar.t <= replay.cutTime!);
    const seenTrade = replay.known.afterBuy ? selectedTrade : { ...selectedTrade, afterBuy: null };
    return observations(seenTrade, periodTrades, seenBars, activeTf, periodLabel, afterCost);
  }, [selectedTrade, replay.known.sold, replay.known.afterBuy, replay.cutTime, periodTrades, bars, activeTf, periodLabel, afterCost]);

  const triggerFlash = () => {
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 1100);
  };

  const keepSelected = (id: string) => {
    if (selection?.kind !== "trade" || selection.id !== id) selectTrade(id);
  };

  const toggleTag = (tag: string) => {
    if (selectedTrade === null) return;
    keepSelected(selectedTrade.id);
    if (onToggleTradeTag !== undefined) {
      onToggleTradeTag(selectedTrade, tag, selectedTrade.defaultMemo, selectedTrade.defaultTags);
    } else {
      toggleTradeTag(selectedTrade.id, tag, selectedNote?.memo ?? selectedTrade.defaultMemo, selectedNote?.tags ?? selectedTrade.defaultTags);
      triggerFlash();
    }
  };

  const writeMemo = (memo: string) => {
    if (selectedTrade === null) return;
    keepSelected(selectedTrade.id);
    if (onSaveMemo !== undefined) {
      onSaveMemo(selectedTrade, memo, selectedTrade.defaultTags);
    } else {
      saveMemo(selectedTrade.id, memo, selectedNote?.tags ?? selectedTrade.defaultTags);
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
      if (rows.length === 0) return;
      const at = rows.findIndex((row) => (row.kind === "sale" ? `sale:${row.key}` : row.key) === activeRowKey);
      const next = rows[clamp((at < 0 ? 0 : at) + delta, 0, rows.length - 1)]!;
      if (next.kind === "sale" || next.group.trades.length > 1) selectGroup(next.key);
      else selectTrade(next.group.trades[0]!.id);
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
    openShortcuts: () => useSelectionStore.getState().openHotkeySheet("replay"),
    replayToggle: replay.available ? replay.toggle : null,
    replayStep: replay.active ? replay.step : null,
  });

  const positionIndex = ordered.findIndex((trade) => trade.id === selectedTrade?.id);
  const position = positionIndex < 0 || ordered.length < 2
    ? null
    : { index: positionIndex, count: ordered.length, onStep: (step: -1 | 1) => selectTrade(ordered[positionIndex + step]!.id) };

  const hitHost = hitHostOf(filters);
  const filteredResults = (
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
  );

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
        tradeCount={reviewable.length}
        isSyncingHistory={isSyncingHistory}
        pendingDays={pendingDays}
        fillRequest={fillRequest}
        historyError={historyError}
        onRetryHistory={onRetryHistory}
      />

      {historyGap !== null ? (
        <div className="jrn-state-wrap">
          <HistoryGapState gap={historyGap} errorText={historyError} onRetry={onRetryHistory} />
        </div>
      ) : (
        <div className="jrn-studio-page">
          <JournalSummaryBand
            periodLabel={periodLabel}
            allPeriod={period.type === "all"}
            afterCost={afterCost}
            summary={summary}
            counting={counting}
            heldCount={held.filtered.length}
            buckets={buckets}
            activeBucket={period.type === "day" ? (selectedTrade?.id ?? null) : filters.day}
            onPick={(bucket) => (period.type === "day" ? selectTrade(bucket.key) : toggleFilter("day", bucket.key))}
          />

          <section className="jrn-studio page-split" aria-label="타점 복기 스튜디오">
            <TradeList
              heldRows={heldRows}
              heldNotice={held.notice}
              rows={soldRows}
              saleStatusOf={saleStatusOf}
              counting={counting}
              count={visibleList.length}
              sort={sort}
              quick={quick}
              quickCount={(value) => reviewable.filter((trade) => matchesQuick(trade, value, reviewed)).length}
              activeKey={activeRowKey}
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
              onSelectSale={selectGroup}
              onClear={() => clearFilter("*")}
              onDemo={() => setDemoMode(true)}
            />

            <section className="jrn-detail-col" aria-label="개별 거래 타점 복기">
              {activeSale !== null ? (
                <SaleDetail sale={activeSale} status={saleStatusOf(activeSale)} afterCost={afterCost} onAsk={selectGroup} />
              ) : resolved === null || activeGroup === null ? (
                <div className="jrn-detail-empty">거래를 선택하면 차트와 체결 내역이 표시됩니다</div>
              ) : (
                <>
                  <TradeDetailHead group={activeGroup} trade={selectedTrade} totals={activeTotals} tf={activeTf} onTf={setTf} position={position} sold={unsold === null} soldAlongside={selectedHeld === null ? 0 : soldAlongside(selectedHeld, allTrades)} />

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
                        {unsold === null && (
                          <span className={toneClass(activeGroup.net) ? `jrn-${toneClass(activeGroup.net)}` : ""}>
                            {formatWon(activeGroup.net)}
                          </span>
                        )}
                      </button>
                      {activeGroup.trades.map((t, idx) => {
                        const tp = tradePnl(t, afterCost);
                        const tr = tradeRetPct(t, afterCost);
                        const hidden = unsold !== null && selectedTrade?.id === t.id;
                        const dotTone = hidden ? "flat" : tp > 0 ? "up" : tp < 0 ? "dn" : "flat";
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
                            {!hidden && <span className={toneClass(tr) ? `jrn-${toneClass(tr)}` : ""}>{formatPct(tr)}</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <TradeFacts group={activeGroup} trade={selectedTrade} totals={activeTotals} unsold={unsold} afterBuySeen={replay.known.afterBuy} />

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

                  {unsold === null && <JournalForensicsPanel items={activeForensics} loading={forensicsLoading} />}

                  <div className="jrn-d-foot">
                    {selectedTrade !== null && selectedNote !== null ? (
                      <MemoPanel
                        note={selectedNote}
                        saveState={noteSaveStateOf?.(selectedTrade.id)}
                        savedFlash={savedFlash}
                        held={selectedHeld !== null}
                        reviewed={reviewed(selectedTrade!)}
                        hasNext={upcoming !== null}
                        onToggleTag={toggleTag}
                        onMemo={writeMemo}
                        onFlush={() => onFlushMemo?.()}
                        onNext={goNext}
                        onShortcuts={() => useSelectionStore.getState().openHotkeySheet("replay")}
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
                    <div className="jrn-d-side">
                      {selectedNote !== null && <Observations lines={observed} memo={selectedNote.memo} onMemo={writeMemo} />}
                      <FillsTable
                        trades={unsold === null ? activeTrades : [unsold]}
                        grouped={resolved.kind === "group"}
                        day={activeGroup.day}
                        afterCost={afterCost && unsold === null && selectedHeld === null}
                        highlightKey={highlightKey}
                        onHighlight={setHighlightKey}
                      />
                    </div>
                  </div>
                </>
              )}
            </section>
          </section>

          {selectedTrade !== null && (
            <JournalEntryCard
              trade={selectedTrade}
              sold={unsold === null}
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

          {fillRequest !== null ? (
            <FillsNeeded />
          ) : (
            <>
              <JournalWhereSection
                periodTrades={periodTrades}
                patternIndex={pattern.index}
                filteredListCount={visibleList.length}
                onScrollTop={scrollTop}
                hitHost={hitHost}
                hits={filteredResults}
                receiving={pendingDays > 0}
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
            </>
          )}
          {hitHost === "outside" && filteredResults}
        </div>
      )}
    </div>
  );
}
