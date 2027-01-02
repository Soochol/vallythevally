import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { DayRange } from "../../../journal/realizedSales";
import { retryFailedSaves } from "../../../persist/autosave";
import { usePersistStore } from "../../../stores/persist";
import { JOURNAL_PATH } from "../../page-rail/pages";
import { PageFloat } from "../../pages/PageDrop";
import { FillsNeeded } from "../AllFillsRequest";
import { HistoryGapState, type HistoryGap } from "../HistoryGapState";
import { HistoryStatus, type HistoryStatusProps } from "../HistoryStatus";
import { cutText, pickedRangeText, steppedRange } from "../income/incomeModel";
import { PeriodStep } from "../income/PeriodStep";
import { compactWonAmount, formatWon } from "../journalEngine";
import type { PatternIndex } from "../journalPatternConditions";
import { useJournalStore } from "../journalStore";
import { useJournalTags } from "../journalTags";
import type { JournalNote, JournalTrade } from "../journalTypes";
import { pnlTone } from "../pnlTone";
import { ChangedTrades } from "./ChangedTrades";
import { RuleAddMenu } from "./RuleAddMenu";
import { RuleChart } from "./RuleChart";
import { MAX_JOURNAL_RULES, usesMinuteBars, type JournalRule, type RuleSpec } from "./ruleModel";
import { RuleProposals } from "./RuleProposals";
import { RuleSentence, type RuleChoices } from "./RuleSentence";
import { effectText, ruleName } from "./ruleText";
import { useJournalRules, type RemovedRule } from "./useJournalRules";
import { useRuleFinder } from "./useRuleFinder";
import { useRuleMinuteBars } from "./useRuleMinuteBars";
import { useRuleSimulation, type RuleRun } from "./useRuleSimulation";
import "./rules.css";

interface Props extends HistoryStatusProps {
  readonly allTrades: readonly JournalTrade[];
  readonly held: readonly JournalTrade[];
  readonly trades: readonly JournalTrade[];
  readonly notes: Readonly<Record<string, JournalNote>>;
  readonly patterns: PatternIndex;
  readonly range: DayRange;
  readonly first: string;
  readonly cutFrom: string | null;
  readonly today: string;
  readonly gap: HistoryGap | null;
  readonly gapText: string;
}

function RuleRow({ rule, name, combined, rest, choices, onChange, onRemove }: {
  rule: JournalRule;
  name: string;
  combined: RuleRun;
  rest: RuleRun;
  choices: RuleChoices;
  onChange(spec: RuleSpec): void;
  onRemove(): void;
}) {
  const known = combined.pendingCount === 0 && rest.pendingCount === 0;
  const added = combined.difference - rest.difference;
  const changes = combined.trades.some(({ pnl }, index) => pnl !== rest.trades[index]?.pnl);
  const meaning = known && Math.abs(added) >= 1 ? `이 규칙을 빼면 합계가 ${compactWonAmount(Math.abs(added))} ${added > 0 ? "줄어듭니다" : "늘어납니다"}` : undefined;
  return (
    <li data-rule-id={rule.id} data-testid="journal-rule">
      <div className="jrn-rule-sentence"><RuleSentence spec={rule} choices={choices} onChange={onChange} /></div>
      <b className={known ? pnlTone(added) : undefined} title={meaning} data-hover-tooltip={meaning && ""} data-testid="journal-rule-effect">
        {!known ? "—" : changes ? effectText(added) : "없음"}
      </b>
      <button type="button" className="jrn-icon-btn" aria-label={`${name} 규칙 지우기`} onClick={onRemove}>✕</button>
    </li>
  );
}

export function RulesView({ allTrades, held, trades, notes, patterns, range, first, cutFrom, today, gap, gapText, ...status }: Props) {
  const navigate = useNavigate();
  const afterCost = useJournalStore((s) => s.afterCost);
  const demo = useJournalStore((s) => s.demoMode);
  const setRulesRange = useJournalStore((s) => s.setRulesRange);
  const setPeriod = useJournalStore((s) => s.setPeriod);
  const clearFilter = useJournalStore((s) => s.clearFilter);
  const selectTrade = useJournalStore((s) => s.selectTrade);
  const { rules, full, add, change, place, withdraw, remove, restore } = useJournalRules(demo);
  const [removed, setRemoved] = useState<RemovedRule | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const view = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const ready = gap === null && status.fillRequest === null;
  const bars = useRuleMinuteBars(trades, ready, demo, today);
  const { run, tagsOf, actual, context } = useRuleSimulation({ trades, notes, patterns, afterCost, barsOf: bars.barsOf, held });
  const found = useRuleFinder(trades, context, ready && !bars.loading);
  const saveFailed = usePersistStore((s) => s.saves.ui.kind === "failed") && !demo;
  const names = useMemo(() => new Map(allTrades.map((trade) => [trade.code, trade.name])), [allTrades]);
  const symbolName = useCallback((code: string) => names.get(code) ?? code, [names]);
  const { shownKeys } = useJournalTags();
  const choices = useMemo<RuleChoices>(
    () => ({
      tags: [...new Set([...shownKeys, ...trades.flatMap((trade) => tagsOf(trade))])],
      symbols: [...names].sort((a, b) => a[1].localeCompare(b[1], "ko")),
    }),
    [shownKeys, trades, tagsOf, names],
  );
  const combined = useMemo(() => run(rules), [run, rules]);
  const results = useMemo(() => [...combined.trades].sort((a, b) => a.trade.exitOrd - b.trade.exitOrd), [combined]);
  const computing = combined.pendingCount > 0;
  const withRules = rules.length > 0 && !computing;
  const needsBars = rules.some(usesMinuteBars);

  useEffect(() => {
    if (added === null) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-rule-id="${added}"]`);
    if (row === null || row === undefined) return;
    row.querySelector<HTMLElement>("input, button")?.focus();
    setAdded(null);
  }, [added, rules]);

  const showTop = () => view.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  const removeRule = (id: string) => setRemoved(remove(id));
  const placeRules = (specs: readonly RuleSpec[]) => {
    setRemoved(null);
    specs.forEach(place);
    if (specs.length > 1) showTop();
  };
  const openTrade = (trade: JournalTrade) => {
    clearFilter("*");
    setPeriod({ type: "week", anchor: trade.exitDay });
    selectTrade(trade.id);
    void navigate(JOURNAL_PATH);
  };
  const step = (dir: -1 | 1) => steppedRange(range, dir, first, today);
  const pointed = { hoveredId, onHover: setHoveredId, onOpen: openTrade };
  const headline = rules.length === 0 ? "규칙을 정해 보세요" : computing ? "계산 중" : Math.round(combined.difference) === 0 ? "그대로" : `${formatWon(combined.difference)}원`;

  return (
    <div ref={view} className="jrn-shell jrn-rules-view" data-testid="journal-review">
      <PageFloat>
        <div className="jrn-top-inner" data-private="">
          <PeriodStep
            text={pickedRangeText(range, first, today)}
            picked={range}
            shown={range}
            first={first}
            today={today}
            hasPrevious={step(-1) !== null}
            hasNext={step(1) !== null}
            testId="rules-period"
            onStep={(dir) => setRulesRange(step(dir) ?? range)}
            onPick={setRulesRange}
          />
          {ready && withRules && (
            <button type="button" className="btn jrn-rules-pill" aria-label={`규칙 ${rules.length}개 ${effectText(combined.difference)}, 위로 가기`} onClick={showTop}>
              {`규칙 ${rules.length}`}
              <b className={pnlTone(combined.difference)}>{effectText(combined.difference)}</b>
            </button>
          )}
          <span className="jrn-grow" />
          <HistoryStatus {...status} />
        </div>
      </PageFloat>
      {gap !== null ? (
        <div className="jrn-state-wrap">
          <HistoryGapState gap={gap} errorText={gapText} onRetry={status.onRetryHistory} />
        </div>
      ) : status.fillRequest !== null ? (
        <FillsNeeded />
      ) : (
        <>
          <section className="jrn-rules" aria-labelledby="journal-kept-rules" data-testid="journal-rules">
            <div className="jrn-rules-said">
              <h2 id="journal-kept-rules">규칙을 지켰다면</h2>
              <strong className={withRules ? pnlTone(combined.difference) : undefined} aria-live="polite" data-testid="journal-rule-result">{headline}</strong>
              <p>
                {withRules ? (
                  <>
                    실제 <b className={pnlTone(actual)}>{`${formatWon(actual)}원`}</b> → 규칙대로 <b className={pnlTone(combined.total)}>{`${formatWon(combined.total)}원`}</b>
                  </>
                ) : "지난 매매를 그 규칙대로 다시 계산합니다"}
              </p>
              {cutFrom !== null && <p className="jrn-rule-note">{cutText(cutFrom, today)}</p>}
              {rules.length > 0 && (
                <ul ref={list} className="jrn-rule-list">
                  {rules.map((rule) => (
                    <RuleRow
                      key={rule.id}
                      rule={rule}
                      name={ruleName(rule, symbolName)}
                      combined={combined}
                      rest={run(rules.filter(({ id }) => id !== rule.id))}
                      choices={choices}
                      onChange={(spec) => change(rule.id, spec)}
                      onRemove={() => {
                        removeRule(rule.id);
                        view.current?.querySelector<HTMLElement>("[data-testid=journal-rule-add]")?.focus({ preventScroll: true });
                      }}
                    />
                  ))}
                </ul>
              )}
              <RuleAddMenu
                rules={rules}
                found={found}
                symbolName={symbolName}
                disabled={full}
                onAdd={(spec) => {
                  setRemoved(null);
                  setAdded(add(spec));
                }}
              />
              {removed !== null && (
                <p className="jrn-rule-note" role="status">
                  규칙을 지웠습니다.{" "}
                  <button type="button" className="jrn-rule-link" onClick={() => { restore(removed); setRemoved(null); }}>되돌리기</button>
                </p>
              )}
              {full && <p className="jrn-rule-note">규칙은 {MAX_JOURNAL_RULES}개까지 만들 수 있습니다.</p>}
              {bars.failed && (
                <p className="jrn-rule-note" role="alert">
                  {combined.failedCount > 0 ? `분봉을 받지 못한 ${combined.failedCount}건은 실제 손익 그대로 넣었습니다.` : "분봉을 받지 못했습니다."}{" "}
                  <button type="button" className="jrn-rule-link" onClick={bars.retry}>다시 시도</button>
                </p>
              )}
              {needsBars && !computing && combined.missingCount > 0 && (
                <p className="jrn-rule-note" data-testid="journal-rule-missing">
                  분봉이 없거나 체결가와 맞지 않는 {combined.missingCount}건은 실제 손익 그대로 넣었습니다.
                </p>
              )}
              {combined.unmeasuredCount > 0 && (
                <p className="jrn-rule-note">산 자리를 모르는 {combined.unmeasuredCount}건은 실제 손익 그대로 넣었습니다.</p>
              )}
              {needsBars && !computing && combined.cappedCount > 0 && (
                <p className="jrn-rule-note" data-testid="journal-rule-capped">
                  분봉은 최근 종목·날짜 120개까지만 받습니다. 그보다 앞선 {combined.cappedCount}건은 실제 손익 그대로 넣었습니다.
                </p>
              )}
              {saveFailed && (
                <p className="jrn-rule-note" role="alert">
                  규칙을 저장하지 못했습니다.{" "}
                  <button type="button" className="jrn-rule-link" onClick={() => retryFailedSaves()}>다시 시도</button>
                </p>
              )}
              {demo && <p className="jrn-rule-note">예시에서 만든 규칙은 저장하지 않습니다.</p>}
            </div>
            <div className="jrn-rules-shown">
              <RuleChart {...pointed} results={results} afterCost={afterCost} withRules={withRules} drawKey={`${range.join()}|${withRules}`} />
              {withRules && results.length > 0 && <ChangedTrades {...pointed} results={results} afterCost={afterCost} />}
            </div>
          </section>
          <RuleProposals
            found={found}
            waiting={bars.loading ? `분봉 받는 중 ${bars.done}/${bars.total}` : `매매 ${trades.length}건을 값마다 다시 계산하고 있습니다`}
            rules={rules}
            full={full}
            trades={trades}
            context={context}
            symbolName={symbolName}
            onPlace={placeRules}
            onRemove={(spec) => setRemoved(withdraw(spec))}
            onOpen={openTrade}
          />
        </>
      )}
    </div>
  );
}
