import { useCallback, useEffect, useMemo, useState } from "react";
import type { DayRange } from "../../journal/realizedSales";
import type { FillRequest } from "./AllFillsRequest";
import { isHeldId, soldAfterHeld, soldAlongside, type HeldInPeriod } from "./heldTrades";
import { FillsTable } from "./FillsTable";
import { fillOfKey, keyedFills } from "./journalFills";
import { codeOfSelection, openingBuyDay } from "./symbolHistory";
import { mergedSale, openStatus, symbolRows, type SymbolRow } from "./symbolRows";
import type { SymbolHistoryStatus } from "./useSymbolHistory";
import { JournalSummaryBand } from "./JournalSummaryBand";
import { JournalTopBar } from "./JournalTopBar";
import { MEMO_INPUT_ID, MemoPanel } from "./MemoPanel";
import {
  activeFilterTokens,
  autoTfForTrades,
  clamp,
  isPeriodAtToday,
  resolveNote,
  tradePnl,
  tradeRetPct,
} from "./journalEngine";
import { useJournalStore } from "./journalStore";
import { periodAround, periodLabel as periodLabelOf, periodName } from "./pickedPeriod";
import type { JournalBar, JournalFill, JournalNote, JournalSummary, JournalTf, JournalTrade } from "./journalTypes";
import { HistoryGapState, type HistoryGap } from "./HistoryGapState";
import { NoTradesState } from "./NoTradesState";
import { BookRun } from "./replay/BookRun";
import { ReplayColumn } from "./replay/ReplayColumn";
import { ReplayTransport } from "./replay/ReplayTransport";
import { StudioChart } from "./replay/StudioChart";
import { useStudioReplay } from "./replay/useStudioReplay";
import { isReviewed, nextUnreviewed } from "./review";
import { BrokenRules } from "./rules/BrokenRules";
import type { Judgements } from "./rules/ruleJudgement";
import { salesMatchingFilters, type OpenSale, type SaleStatus } from "./realizedTrades";
import { SaleDetail } from "./SaleDetail";
import { symbolNamesOf, symbolOptionsOf } from "./symbolOptions";
import { TradeDetailHead } from "./TradeDetail";
import { TradeList } from "./TradeList";
import { TradeRounds } from "./TradeRounds";
import type { NoteSaveState } from "./usePublicJournalNotes";
import { useSelectionStore } from "../../stores/selection";
import { useStudioShortcuts } from "./useStudioShortcuts";

interface Props {
  readonly allTrades: readonly JournalTrade[];
  readonly holdings: readonly JournalTrade[];
  readonly symbolSoldDays: number;
  readonly symbolHistory: SymbolHistoryStatus;
  readonly onShownCode: (code: string | null) => void;
  readonly periodTrades: readonly JournalTrade[];
  readonly filteredTrades: readonly JournalTrade[];
  readonly visibleList: readonly JournalTrade[];
  readonly held: HeldInPeriod;
  readonly sales: readonly OpenSale[];
  readonly saleStatusOf: (sale: OpenSale) => SaleStatus;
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
  readonly judged: Judgements;
  readonly hasRules: boolean;
  readonly nearestTradedDay: string | null;
  readonly notesOverride?: Record<string, JournalNote>;
  readonly noteSaveStateOf?: (tradeId: string) => NoteSaveState;
  readonly onSaveMemo?: (trade: JournalTrade, memo: string, fallbackTags: readonly string[]) => void;
  readonly onToggleTradeTag?: (trade: JournalTrade, tag: string, fallbackMemo: string, fallbackTags: readonly string[]) => void;
  readonly onFlushMemo?: () => void;
}

interface FillPick {
  readonly code: string;
  readonly key: string;
}

interface TfPick {
  readonly code: string;
  readonly replaying: boolean;
  readonly onePicked: boolean;
  readonly tf: JournalTf;
}

const NO_TRADES: readonly JournalTrade[] = [];

const tradeWith = (trades: readonly JournalTrade[], fill: JournalFill): JournalTrade | null =>
  trades.find((trade) => trade.buys.includes(fill) || trade.sells.includes(fill)) ?? null;

export function JournalStudioView({
  allTrades,
  holdings,
  symbolSoldDays,
  symbolHistory,
  onShownCode,
  periodTrades,
  filteredTrades,
  visibleList,
  held,
  sales,
  saleStatusOf,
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
  judged,
  hasRules,
  nearestTradedDay,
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
  const selectSymbol = useJournalStore((s) => s.selectSymbol);
  const setTf = useJournalStore((s) => s.setTf);
  const setPeriod = useJournalStore((s) => s.setPeriod);
  const setDemoMode = useJournalStore((s) => s.setDemoMode);
  const saveMemo = useJournalStore((s) => s.saveMemo);
  const toggleTradeTag = useJournalStore((s) => s.toggleTradeTag);

  const [highlightKey, setHighlightKey] = useState<string | null>(null);
  const [pointed, setPointed] = useState<JournalTrade | null>(null);
  const [resetTick, setResetTick] = useState(0);
  const [savedFlash, setSavedFlash] = useState(false);
  const [bars, setBars] = useState<readonly JournalBar[]>([]);
  const [fillPick, setFillPick] = useState<FillPick | null>(null);
  const [tfPick, setTfPick] = useState<TfPick | null>(null);
  const [replaying, setReplaying] = useState(false);

  const symbolNames = useMemo(() => symbolNamesOf(allTrades, held, sales), [allTrades, held.period, sales]);
  const symbolName = useCallback((each: string) => symbolNames.get(each) ?? each, [symbolNames]);
  const periodSymbols = useMemo(
    () => symbolOptionsOf(symbolNamesOf(periodTrades, held, sales), symbolNames, filters.sym),
    [periodTrades, held.period, sales, symbolNames, filters.sym],
  );

  const shownSales = useMemo(() => salesMatchingFilters(sales, filters, quick), [sales, filters, quick]);
  const heldRows = useMemo(() => symbolRows(held.visible, [], sort, sortDir, afterCost), [held.visible, sort, sortDir, afterCost]);
  const soldRows = useMemo(() => symbolRows(visibleList, shownSales, sort, sortDir, afterCost), [visibleList, shownSales, sort, sortDir, afterCost]);
  const rows = useMemo(() => [...heldRows, ...soldRows], [heldRows, soldRows]);

  const chosen = useMemo(() => {
    if (selection?.kind !== "trade") return null;
    const every = [...allTrades, ...holdings];
    return every.find((trade) => trade.id === selection.id) ?? (isHeldId(selection.id) ? (soldAfterHeld(selection.id, every) ?? null) : null);
  }, [selection, allTrades, holdings]);
  const chosenCode = chosen?.code ?? codeOfSelection(selection);
  const wantsHeld = chosen === null ? selection?.kind === "symbol" && selection.held : chosen.held !== undefined;
  const writtenRow = useMemo(() => {
    if (chosen === null || ![...filteredTrades, ...held.filtered].some((trade) => trade.id === chosen.id)) return null;
    return symbolRows([chosen], [], "time", -1, afterCost)[0] ?? null;
  }, [chosen, filteredTrades, held.filtered, afterCost]);
  const activeRow = rows.find((row) => row.code === chosenCode && row.held === wantsHeld) ?? rows.find((row) => row.code === chosenCode) ?? writtenRow ?? rows[0] ?? null;
  const code = activeRow?.code ?? null;
  useEffect(() => onShownCode(code), [code, onShownCode]);

  const activeTrades = useMemo(
    () => (code === null ? NO_TRADES : [...allTrades, ...holdings].filter((trade) => trade.code === code).sort((left, right) => left.entryOrd - right.entryOrd || left.exitOrd - right.exitOrd)),
    [code, allTrades, holdings],
  );
  const pickedTrade = chosen !== null && chosen.code === code ? chosen : null;
  const onlyTrade = activeTrades.length === 1 && (symbolSoldDays <= 1 || symbolHistory !== "receiving") ? activeTrades[0]! : null;
  const selectedTrade = pickedTrade ?? onlyTrade;
  const activeSale = useMemo(() => (activeTrades.length > 0 || activeRow === null ? null : mergedSale(activeRow.sales)), [activeTrades, activeRow]);

  const fills = useMemo(() => keyedFills(activeTrades), [activeTrades]);
  const pickedKey = fillPick !== null && fillPick.code === code && pickedTrade !== null ? fillPick.key : null;
  const pickedFill = useMemo(() => fillOfKey(fills, pickedKey), [fills, pickedKey]);
  const openingDay = useMemo(
    () => pickedFill?.day ?? pickedTrade?.buys[0]?.day ?? openingBuyDay(activeTrades, range),
    [pickedFill, pickedTrade, activeTrades, range],
  );

  const latestTrade = useMemo(
    () => activeTrades.findLast((trade) => trade.exitDay >= range[0] && trade.exitDay <= range[1]) ?? activeTrades.at(-1) ?? null,
    [activeTrades, range],
  );
  const nearTrade = pickedTrade ?? latestTrade;
  const focus = useMemo(() => (nearTrade === null ? NO_TRADES : [nearTrade]), [nearTrade]);
  const manyDays = symbolSoldDays > 1 || new Set(activeTrades.map((trade) => trade.exitDay)).size > 1;
  const minuteTf = (trades: readonly JournalTrade[], forLong: JournalTf): JournalTf => {
    const wanted = tfOverride === null || tfOverride === "D" ? autoTfForTrades(trades) : tfOverride;
    return wanted === "D" ? forLong : wanted;
  };
  const onePicked = pickedTrade !== null && activeTrades.length > 1;
  const wholeTf: JournalTf = manyDays ? "D" : (tfOverride ?? autoTfForTrades(activeTrades));
  const chosenTf = tfPick !== null && tfPick.code === code && tfPick.replaying === replaying && tfPick.onePicked === onePicked ? tfPick.tf : null;
  const activeTf: JournalTf = chosenTf ?? (replaying ? minuteTf(focus, "1") : onePicked && wholeTf === "D" ? minuteTf(focus, "10") : wholeTf);
  const chooseTf = (tf: JournalTf) => {
    if (code !== null) setTfPick({ code, replaying, onePicked, tf });
    setTf(tf);
  };

  const tokens = useMemo(() => activeFilterTokens(filters, symbolNames), [filters, symbolNames]);
  const extraTokens = useMemo(() => tokens.filter((t) => t.key !== "sym" && t.key !== "tag" && t.key !== "broken"), [tokens]);

  const selectionIdentity = selectedTrade?.id ?? code ?? "";
  useEffect(() => {
    setHighlightKey(null);
    setPointed(null);
  }, [selectionIdentity]);

  const periodLabel = periodLabelOf(period, range, today);
  const totals = useMemo(() => {
    if (selectedTrade !== null && (pickedTrade !== null || activeRow?.sales.length === 0)) {
      return { net: tradePnl(selectedTrade, afterCost), retPct: tradeRetPct(selectedTrade, afterCost), basis: selectedTrade.held === undefined ? null : "평가손익" };
    }
    return { net: activeRow?.net ?? 0, retPct: activeRow?.retPct ?? 0, basis: activeRow?.held === true ? "평가손익" : periodLabel };
  }, [selectedTrade, pickedTrade, activeRow, afterCost, periodLabel]);

  const selectedNote = selectedTrade ? resolveNote(selectedTrade, notes) : null;
  const reviewed = useCallback((trade: JournalTrade) => isReviewed(trade, notes[trade.id]), [notes]);
  const ordered = useMemo(() => rows.flatMap((row) => row.trades), [rows]);
  const upcoming = nextUnreviewed(ordered, selectedTrade?.id ?? "", reviewed);

  const keepFill = (fill: JournalFill) => {
    const trade = tradeWith(activeTrades, fill);
    const key = fills.find((row) => row.fill === fill)?.key;
    if (trade === null || key === undefined) return;
    setFillPick({ code: trade.code, key });
    selectTrade(trade.id);
  };
  const replay = useStudioReplay({ identity: `${code ?? ""}|${range.join("~")}`, trades: activeTrades, openingDay, bars, tf: activeTf, opened: replaying, onOpened: setReplaying, onFill: keepFill });
  const columnShown = replay.open && (replay.source === "book" || replay.source === "waiting") && activeTrades.length > 0;
  const showAll = () => {
    if (activeRow === null || pickedTrade === null) return;
    setFillPick(null);
    selectSymbol(activeRow.code, activeRow.held);
  };
  const pickFill = (fill: JournalFill) => {
    if (replay.open) replay.seekFill(fill);
    else if (pickedFill === fill) setFillPick(null);
    else keepFill(fill);
  };
  const pickTrade = (trade: JournalTrade) => {
    setFillPick(null);
    selectTrade(trade.id);
    const first = trade.buys[0];
    if (replay.open && first !== undefined) replay.seekFill(first);
  };
  const toggleTrade = (trade: JournalTrade) => {
    if (onePicked && pickedTrade?.id === trade.id) showAll();
    else pickTrade(trade);
  };
  const pickRow = (row: SymbolRow) => {
    setFillPick(null);
    selectSymbol(row.code, row.held);
  };
  const minuteDays = useMemo<DayRange>(() => {
    if (replaying && replay.day !== null) return [replay.day, replay.day];
    if (nearTrade === null) return [today, today];
    return [nearTrade.entryDay, nearTrade.held === undefined ? nearTrade.exitDay : today];
  }, [replaying, replay.day, nearTrade, today]);
  const highlighted = useMemo<readonly JournalFill[] | null>(() => {
    const fill = fillOfKey(fills, highlightKey);
    if (fill !== null) return [fill];
    return pointed === null ? null : [...pointed.buys, ...pointed.sells];
  }, [fills, highlightKey, pointed]);
  const chartView = useMemo(
    () => ({ focus, days: minuteDays, picked: activeTrades.length > 1 ? pickedTrade : null, pickedFill, highlighted }),
    [focus, minuteDays, activeTrades.length, pickedTrade, pickedFill, highlighted],
  );
  const openedFills = useMemo(
    () => (selectedTrade === null ? [] : fills.filter(({ fill }) => selectedTrade.buys.includes(fill) || selectedTrade.sells.includes(fill))),
    [fills, selectedTrade],
  );
  const selectedHeld = selectedTrade?.held === undefined ? null : selectedTrade;
  const shownHeld = selectedHeld ?? (selectedTrade === null && activeRow?.held === true ? (activeRow.trades[0] ?? null) : null);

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
    pickTrade(upcoming);
  };

  useStudioShortcuts({
    moveGroup: (delta) => {
      if (rows.length === 0) return;
      const at = rows.findIndex((row) => row.key === activeRow?.key);
      pickRow(rows[clamp((at < 0 ? 0 : at) + delta, 0, rows.length - 1)]!);
    },
    moveRound: (delta) => {
      if (activeTrades.length < 2) return;
      const at = pickedTrade === null ? 0 : activeTrades.indexOf(pickedTrade) + 1;
      const next = clamp(at + delta, 0, activeTrades.length);
      if (next === 0) showAll();
      else pickTrade(activeTrades[next - 1]!);
    },
    chooseTf,
    resetView: () => setResetTick((value) => value + 1),
    escape: () => {
      if (replay.started) replay.rewind();
      else if (onePicked) showAll();
      else clearFilter("*");
    },
    nextTrade: goNext,
    focusMemo: () => document.getElementById(MEMO_INPUT_ID)?.focus(),
    openShortcuts: () => useSelectionStore.getState().openHotkeySheet("replay"),
    replayToggle: activeTrades.length > 0 ? replay.toggle : null,
    replayStep: replay.started ? replay.stepBar : null,
    replayFill: activeTrades.length > 0 ? replay.stepFill : null,
  });

  const filtered = tokens.length > 0 || quick !== "all";
  const nothing = historyGap === null && activeRow === null && !filtered && held.notice === null;

  return (
    <div className="jrn-shell">
      <JournalTopBar
        periodLabel={periodLabel}
        range={range}
        atToday={isPeriodAtToday(period, range, today)}
        today={today}
        symbols={periodSymbols}
        tokens={extraTokens}
        summary={summary}
        summaryShown={historyGap === null && !nothing}
        hasRules={hasRules}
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
      ) : nothing ? (
        <NoTradesState
          nearest={nearestTradedDay}
          year={range[0].slice(0, 4)}
          demoOffered={!hasRealTrades && !demoMode}
          onNearest={(day) => setPeriod(periodAround(period, day))}
          onDemo={() => setDemoMode(true)}
        />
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
              soldPeriod={periodName(period, range, today)}
              saleStatusOf={saleStatusOf}
              judged={judged}
              symbolName={symbolName}
              sort={sort}
              activeKey={activeRow?.key ?? null}
              filtered={filtered}
              syncing={isSyncingHistory}
              onSort={setSort}
              onSelect={pickRow}
              onClear={() => clearFilter("*")}
            />

            <section className="jrn-detail-col" aria-label="고른 매매">
              {activeSale !== null ? (
                <SaleDetail sale={activeSale} status={openStatus((activeRow?.sales ?? []).map(saleStatusOf)) ?? "unmatched"} afterCost={afterCost} onAsk={() => selectSymbol(activeSale.code, false)} />
              ) : activeRow === null || activeTrades.length === 0 ? (
                <div className="jrn-detail-empty">거래를 선택하면 차트와 체결 내역이 표시됩니다</div>
              ) : (
                <>
                  <TradeDetailHead
                    row={activeRow}
                    trade={selectedTrade}
                    tradeCount={activeTrades.length}
                    history={symbolHistory}
                    totals={totals}
                    tf={activeTf}
                    onTf={chooseTf}
                    soldAlongside={shownHeld === null ? 0 : soldAlongside(shownHeld, allTrades)}
                    onShowAll={onePicked ? showAll : null}
                    replay={replay}
                  />

                  <StudioChart
                    replay={replay}
                    trades={activeTrades}
                    bars={bars}
                    tf={activeTf}
                    today={today}
                    afterCost={afterCost}
                    resetTick={resetTick}
                    onBars={setBars}
                    view={chartView}
                    onFill={pickFill}
                  />

                  <ReplayTransport replay={replay} />

                  <TradeRounds key={code} trades={activeTrades} notes={notes} afterCost={afterCost} range={range} judged={judged} symbolName={symbolName} opened={selectedTrade} picked={pickedTrade} onToggle={toggleTrade} onPoint={setPointed}>
                    {selectedTrade !== null && selectedNote !== null && (
                      <>
                        <FillsTable fills={openedFills} pickedKey={pickedKey} withAmount={!columnShown} highlightKey={highlightKey} onHighlight={setHighlightKey} onPick={pickFill} />
                        <MemoPanel
                          note={selectedNote}
                          saveState={noteSaveStateOf?.(selectedTrade.id)}
                          savedFlash={savedFlash}
                          held={selectedHeld !== null}
                          onToggleTag={toggleTag}
                          onMemo={writeMemo}
                          onFlush={() => onFlushMemo?.()}
                        >
                          {selectedHeld === null && (
                            <BrokenRules judgement={judged.get(selectedTrade.id)} symbolName={symbolName} />
                          )}
                        </MemoPanel>
                      </>
                    )}
                  </TradeRounds>
                </>
              )}
            </section>
            {columnShown && code !== null && <ReplayColumn code={code} today={today} replay={replay} />}
          </section>
        </>
      )}
    </div>
  );
}
