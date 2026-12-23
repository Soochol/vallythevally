import { scrollBehavior } from "../../lib/motion";
import { useMemo } from "react";
import { hitHostOf } from "./hitHost";
import { dayShortLabel, formatWon, matchTradeFilter, toneClass, tradePnl } from "./journalEngine";
import type { PatternIndex } from "./journalPatternConditions";
import { useJournalStore } from "./journalStore";
import type { JournalFilterKey, JournalFilters, JournalNote, JournalTrade } from "./journalTypes";
import { RULES_SECTION_ID } from "./rules/JournalRulesSection";
import { sameSpec, type RuleSpec } from "./rules/ruleModel";
import { effectText } from "./rules/ruleText";
import { useJournalRules } from "./rules/useJournalRules";
import { useRuleSimulation } from "./rules/useRuleSimulation";

const SHOWN_TRADES = 12;

interface OfferedRule {
  readonly key: JournalFilterKey;
  readonly spec: RuleSpec;
  readonly lead: string;
}

function offeredRule(filters: JournalFilters): OfferedRule | null {
  const skip = "이 매매를 하지 않았다면";
  if (filters.pattern !== null) return { key: "pattern", spec: { kind: "pattern", key: filters.pattern }, lead: skip };
  if (filters.slot !== null) return { key: "slot", spec: { kind: "slot", slot: filters.slot }, lead: "이 시간대에 사지 않았다면" };
  if (filters.tag !== null) return { key: "tag", spec: { kind: "tag", tag: filters.tag }, lead: skip };
  if (filters.style === 2) return { key: "style", spec: { kind: "no_add_down" }, lead: "내릴 때 더 사지 않았다면" };
  if (filters.style === 1) return { key: "style", spec: { kind: "no_add_up" }, lead: "오를 때 더 사지 않았다면" };
  return null;
}

const noBars = () => ({ kind: "missing" as const });

interface Props {
  readonly periodTrades: readonly JournalTrade[];
  readonly filteredTrades: readonly JournalTrade[];
  readonly notes: Readonly<Record<string, JournalNote>>;
  readonly patterns: PatternIndex;
  readonly afterCost: boolean;
  readonly demo: boolean;
  readonly onPick: (trade: JournalTrade) => void;
  readonly onShowList: () => void;
}

export function FilteredResults({ periodTrades, filteredTrades, notes, patterns, afterCost, demo, onPick, onShowList }: Props) {
  const filters = useJournalStore((s) => s.filters);
  const clearFilter = useJournalStore((s) => s.clearFilter);
  const { rules, add } = useJournalRules(demo);
  const offered = offeredRule(filters);
  const offeredKey = offered?.key;
  const tradesAfterOffer = useMemo(
    () => (offeredKey === undefined ? [] : periodTrades.filter((trade) => matchTradeFilter(trade, { ...filters, [offeredKey]: null }, notes, afterCost, patterns))),
    [periodTrades, filters, offeredKey, notes, afterCost, patterns],
  );
  const { run } = useRuleSimulation({ trades: tradesAfterOffer, notes, patterns, afterCost, barsOf: noBars });
  const difference = useMemo(() => (offered === null ? 0 : run([offered.spec]).difference), [run, filters]);
  if (hitHostOf(filters) === null) return null;
  const total = filteredTrades.reduce((sum, trade) => sum + tradePnl(trade, afterCost), 0);
  const existing = offered === null ? undefined : rules.find((rule) => sameSpec(rule, offered.spec));
  const showRules = () => document.getElementById(RULES_SECTION_ID)?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  return (
    <aside className="jrn-hit" aria-label="고른 매매" data-testid="journal-filtered-results">
      <div className="jrn-hit-head">
        <b>{`고른 매매 ${filteredTrades.length}건`}</b>
        <b className={toneClass(total) ? `jrn-${toneClass(total)}` : ""}>{`${formatWon(total)}원`}</b>
        {offered !== null && difference > 0 && (
          <span className="jrn-hit-rule" data-testid="journal-rule-offer">
            <span>
              {offered.lead} <b className="jrn-up">{effectText(difference)}</b>
            </span>
            <button
              type="button"
              className="jrn-txt-btn"
              onClick={() => {
                if (existing === undefined || !existing.on) add(offered.spec);
                clearFilter(offered.key);
                requestAnimationFrame(showRules);
              }}
            >
              {existing?.on ? "규칙 보기" : "규칙으로 만들기"}
            </button>
          </span>
        )}
        <span className="jrn-grow" />
        <span className="jrn-hit-actions">
          <button type="button" className="jrn-txt-btn" onClick={onShowList}>목록에서 보기</button>
          <button type="button" className="jrn-txt-btn" onClick={() => clearFilter("*")}>조건 지우기</button>
        </span>
      </div>
      <div className="jrn-hit-trades">
        {filteredTrades.slice(0, SHOWN_TRADES).map((trade) => {
          const pnl = tradePnl(trade, afterCost);
          return (
            <button key={trade.id} type="button" onClick={() => onPick(trade)}>
              {trade.name} <span className="jrn-mute">{dayShortLabel(trade.exitDay)}</span>{" "}
              <span className={toneClass(pnl) ? `jrn-${toneClass(pnl)}` : ""}>{formatWon(pnl)}</span>
            </button>
          );
        })}
        {filteredTrades.length > SHOWN_TRADES && <span className="jrn-mute">{`외 ${filteredTrades.length - SHOWN_TRADES}건`}</span>}
      </div>
    </aside>
  );
}
