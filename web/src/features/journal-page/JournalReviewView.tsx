import { useMemo } from "react";
import { useNavigate } from "react-router";
import { JOURNAL_PATH } from "../page-rail/pages";
import { FillsNeeded, type FillRequest } from "./AllFillsRequest";
import { FilteredResults } from "./FilteredResults";
import type { HeldInPeriod } from "./heldTrades";
import { HistoryGapState, type HistoryGap } from "./HistoryGapState";
import { hitHostOf } from "./hitHost";
import { activeFilterTokens, formatPeriodLabel, isPeriodAtToday } from "./journalEngine";
import { JournalPatternSection, type JournalPatternData } from "./JournalPatternSection";
import { useJournalStore } from "./journalStore";
import { JournalTopBar } from "./JournalTopBar";
import type { JournalNote, JournalSummary, JournalTrade } from "./journalTypes";
import { JournalWhereSection } from "./JournalWhereSection";
import type { OpenSale } from "./realizedTrades";
import { isReviewed } from "./review";
import { JournalRulesSection } from "./rules/JournalRulesSection";
import { symbolNamesOf, symbolOptionsOf } from "./symbolOptions";

interface Props {
  readonly allTrades: readonly JournalTrade[];
  readonly periodTrades: readonly JournalTrade[];
  readonly filteredTrades: readonly JournalTrade[];
  readonly visibleList: readonly JournalTrade[];
  readonly held: HeldInPeriod;
  readonly sales: readonly OpenSale[];
  readonly fillRequest: FillRequest | null;
  readonly summary: JournalSummary;
  readonly range: readonly [string, string];
  readonly today: string;
  readonly isSyncingHistory: boolean;
  readonly pendingDays: number;
  readonly historyError: string | null;
  readonly historyGap: HistoryGap | null;
  readonly onRetryHistory: () => void;
  readonly pattern: JournalPatternData;
  readonly notes: Readonly<Record<string, JournalNote>>;
}

export function JournalReviewView({
  allTrades,
  periodTrades,
  filteredTrades,
  visibleList,
  held,
  sales,
  fillRequest,
  summary,
  range,
  today,
  isSyncingHistory,
  pendingDays,
  historyError,
  historyGap,
  onRetryHistory,
  pattern,
  notes,
}: Props) {
  const navigate = useNavigate();
  const period = useJournalStore((s) => s.period);
  const afterCost = useJournalStore((s) => s.afterCost);
  const filters = useJournalStore((s) => s.filters);
  const demoMode = useJournalStore((s) => s.demoMode);
  const clearFilter = useJournalStore((s) => s.clearFilter);
  const selectTrade = useJournalStore((s) => s.selectTrade);

  const every = useMemo(() => symbolNamesOf(allTrades, held, sales), [allTrades, held.period, sales]);
  const symbols = useMemo(
    () => symbolOptionsOf(symbolNamesOf(periodTrades, held, sales), every, filters.sym),
    [periodTrades, held.period, sales, every, filters.sym],
  );
  const tokens = useMemo(() => activeFilterTokens(filters, every).filter(({ key }) => key !== "sym" && key !== "tag"), [filters, every]);
  const reviewable = [...filteredTrades, ...held.filtered];
  const showList = () => void navigate(JOURNAL_PATH);
  const hitHost = hitHostOf(filters);
  const hits = (
    <FilteredResults
      periodTrades={periodTrades}
      filteredTrades={filteredTrades}
      notes={notes}
      patterns={pattern.index}
      afterCost={afterCost}
      demo={demoMode}
      onPick={(trade) => {
        selectTrade(trade.id);
        showList();
      }}
      onShowList={showList}
    />
  );
  return (
    <div className="jrn-shell" data-testid="journal-review">
      <JournalTopBar
        periodLabel={formatPeriodLabel(period, range)}
        atToday={isPeriodAtToday(period, range, today)}
        today={today}
        symbols={symbols}
        tokens={tokens}
        summary={summary}
        reviewedCount={reviewable.filter((trade) => isReviewed(trade, notes[trade.id])).length}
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
        <div className="jrn-review-page">
          {fillRequest !== null ? (
            <FillsNeeded />
          ) : (
            <>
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
              <JournalWhereSection
                periodTrades={periodTrades}
                patternIndex={pattern.index}
                filteredListCount={visibleList.length}
                onScrollTop={showList}
                hitHost={hitHost}
                hits={hits}
                receiving={pendingDays > 0}
              />
              <JournalPatternSection
                periodTrades={periodTrades}
                pattern={pattern}
                filteredListCount={visibleList.length}
                onScrollTop={showList}
              />
            </>
          )}
          {hitHost === "outside" && hits}
        </div>
      )}
    </div>
  );
}
