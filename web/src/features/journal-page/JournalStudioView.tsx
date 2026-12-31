import { useCallback, useEffect, useMemo, useState } from "react";
import type { FillRequest } from "./AllFillsRequest";
import { isHeldId, soldAfterHeld, soldAlongside, type HeldInPeriod } from "./heldTrades";
import { FillsTable } from "./FillsTable";
import { fillOfKey, keyedFills } from "./journalFills";
import { JournalSummaryBand } from "./JournalSummaryBand";
import { JournalTopBar } from "./JournalTopBar";
import { MEMO_INPUT_ID, MemoPanel } from "./MemoPanel";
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
import { HistoryGapState, type HistoryGap } from "./HistoryGapState";
import { BookRun } from "./replay/BookRun";
import { ReplayColumn } from "./replay/ReplayColumn";
import { ReplayTransport } from "./replay/ReplayTransport";
import { StudioChart } from "./replay/StudioChart";
import { useStudioReplay } from "./replay/useStudioReplay";
import { isReviewed, nextUnreviewed } from "./review";
import { listRows, salesMatchingFilters, type OpenSale, type SaleStatus } from "./realizedTrades";
import { SaleDetail } from "./SaleDetail";
import { symbolNamesOf, symbolOptionsOf } from "./symbolOptions";
import { TradeDetailHead } from "./TradeDetail";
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
  readonly notesOverride?: Record<string, JournalNote>;
  readonly noteSaveStateOf?: (tradeId: string) => NoteSaveState;
  readonly onSaveMemo?: (trade: JournalTrade, memo: string, fallbackTags: readonly string[]) => void;
  readonly onToggleTradeTag?: (trade: JournalTrade, tag: string, fallbackMemo: string, fallbackTags: readonly string[]) => void;
  readonly onFlushMemo?: () => void;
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
  notesOverride,
  noteSaveStateOf,
  onSaveMemo,
  onToggleTradeTag,
  onFlushMemo,
}: Props) {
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
  const selectTrade = useJournalStore((s) => s.selectTrade);
  const selectGroup = useJournalStore((s) => s.selectGroup);
  const setTf = useJournalStore((s) => s.setTf);
  const setDemoMode = useJournalStore((s) => s.setDemoMode);
  const saveMemo = useJournalStore((s) => s.saveMemo);
  const toggleTradeTag = useJournalStore((s) => s.toggleTradeTag);

  const [highlightKey, setHighlightKey] = useState<string | null>(null);
  const [resetTick, setResetTick] = useState(0);
  const [savedFlash, setSavedFlash] = useState(false);
  const [bars, setBars] = useState<readonly JournalBar[]>([]);

  const symbolNames = useMemo(() => symbolNamesOf(allTrades, held, sales), [allTrades, held.period, sales]);
  const periodSymbols = useMemo(
    () => symbolOptionsOf(symbolNamesOf(periodTrades, held, sales), symbolNames, filters.sym),
    [periodTrades, held.period, sales, symbolNames, filters.sym],
  );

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

  const showDayHeaders = sort === "time" && range[0] !== range[1];
  const tokens = useMemo(() => activeFilterTokens(filters, symbolNames), [filters, symbolNames]);
  const extraTokens = useMemo(() => tokens.filter((t) => t.key !== "sym" && t.key !== "tag"), [tokens]);

  const selectionIdentity = resolved === null ? "" : resolved.kind === "group" ? `g:${resolved.group.key}` : `t:${resolved.trade.id}`;
  useEffect(() => {
    setHighlightKey(null);
  }, [selectionIdentity]);

  const activeTotals = useMemo(() => {
    const net = activeTrades.reduce((sum, trade) => sum + tradePnl(trade, afterCost), 0);
    const buyAmt = activeTrades.reduce((sum, trade) => sum + trade.buyAmt, 0);
    return { net, retPct: buyAmt > 0 ? (net / buyAmt) * 100 : 0 };
  }, [activeTrades, afterCost]);

  const selectedNote = selectedTrade ? resolveNote(selectedTrade, notes) : null;
  const periodLabel = formatPeriodLabel(period, range);
  const reviewed = useCallback((trade: JournalTrade) => isReviewed(trade, notes[trade.id]), [notes]);
  const reviewable = useMemo(() => [...filteredTrades, ...held.filtered], [filteredTrades, held.filtered]);
  const reviewedCount = useMemo(() => reviewable.filter(reviewed).length, [reviewable, reviewed]);
  const ordered = useMemo(() => groups.flatMap((g) => g.trades), [groups]);
  const upcoming = selectedTrade === null ? null : nextUnreviewed(ordered, selectedTrade.id, reviewed);
  const replay = useStudioReplay(selectionIdentity, activeTrades, bars, activeTf);
  const columnShown = replay.open && (replay.source === "book" || replay.source === "waiting") && activeTrades.length > 0;
  const selectedHeld = selectedTrade?.held === undefined ? null : selectedTrade;
  const highlightFill = useMemo(() => fillOfKey(keyedFills(activeTrades), highlightKey), [activeTrades, highlightKey]);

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
    escape: () => (replay.started ? replay.rewind() : clearFilter("*")),
    nextTrade: goNext,
    focusMemo: () => document.getElementById(MEMO_INPUT_ID)?.focus(),
    openShortcuts: () => useSelectionStore.getState().openHotkeySheet("replay"),
    replayToggle: activeTrades.length > 0 ? replay.toggle : null,
    replayStep: replay.started ? replay.stepBar : null,
    replayFill: activeTrades.length > 0 ? replay.stepFill : null,
  });

  return (
    <div className="jrn-shell">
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
        <>
          {replay.target !== null && <BookRun key={`${replay.target.code}|${replay.target.date}`} {...replay.target} speed={replay.speed} onChange={replay.onRun} />}
          <section className="jrn-studio page-split" data-side={columnShown ? "" : undefined} aria-label="매매복기">
            <TradeList
              summary={
                <JournalSummaryBand
                  periodLabel={periodLabel}
                  allPeriod={period.type === "all"}
                  afterCost={afterCost}
                  summary={summary}
                />
              }
              heldRows={heldRows}
              heldNotice={held.notice}
              rows={soldRows}
              saleStatusOf={saleStatusOf}
              counting={counting}
              count={visibleList.length}
              sort={sort}
              quick={quick}
              activeKey={activeRowKey}
              showDayHeaders={showDayHeaders}
              singleDay={range[0] === range[1]}
              afterCost={afterCost}
              filtered={tokens.length > 0 || quick !== "all"}
              syncing={isSyncingHistory}
              demoOffered={!hasRealTrades && !demoMode}
              reviewed={reviewed}
              onSort={setSort}
              onSelect={(group) => (group.trades.length > 1 ? selectGroup(group.key) : selectTrade(group.trades[0]!.id))}
              onSelectSale={selectGroup}
              onClear={() => clearFilter("*")}
              onDemo={() => setDemoMode(true)}
            />

            <section className="jrn-detail-col" aria-label="고른 매매">
              {activeSale !== null ? (
                <SaleDetail sale={activeSale} status={saleStatusOf(activeSale)} afterCost={afterCost} onAsk={selectGroup} />
              ) : resolved === null || activeGroup === null ? (
                <div className="jrn-detail-empty">거래를 선택하면 차트와 체결 내역이 표시됩니다</div>
              ) : (
                <>
                  <TradeDetailHead
                    group={activeGroup}
                    trade={selectedTrade}
                    totals={activeTotals}
                    tf={activeTf}
                    onTf={setTf}
                    soldAlongside={selectedHeld === null ? 0 : soldAlongside(selectedHeld, allTrades)}
                  />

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

                  <StudioChart
                    replay={replay}
                    trades={activeTrades}
                    bars={bars}
                    tf={activeTf}
                    today={today}
                    afterCost={afterCost}
                    highlightFill={highlightFill}
                    resetTick={resetTick}
                    onBars={setBars}
                  />

                  <ReplayTransport replay={replay} />

                  <div className="jrn-d-foot">
                    <FillsTable
                      trades={activeTrades}
                      grouped={resolved.kind === "group"}
                      day={activeGroup.day}
                      withAmount={!columnShown}
                      highlightKey={highlightKey}
                      onHighlight={setHighlightKey}
                      onPick={replay.seekFill}
                    />
                    {selectedTrade !== null && selectedNote !== null ? (
                      <MemoPanel
                        note={selectedNote}
                        saveState={noteSaveStateOf?.(selectedTrade.id)}
                        savedFlash={savedFlash}
                        held={selectedHeld !== null}
                        onToggleTag={toggleTag}
                        onMemo={writeMemo}
                        onFlush={() => onFlushMemo?.()}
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
                  </div>
                </>
              )}
            </section>
            {columnShown && activeGroup !== null && <ReplayColumn code={activeGroup.code} today={today} replay={replay} />}
          </section>
        </>
      )}
    </div>
  );
}
