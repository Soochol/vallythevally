import { useEffect, useMemo, useRef, useState } from "react";
import { usePersistStore } from "../../../stores/persist";
import { retryFailedSaves } from "../../../persist/autosave";
import { Switch } from "../../ui/Switch";
import { toneClass, tradePnl } from "../journalEngine";
import type { PatternIndex } from "../journalPatternConditions";
import { DEFAULT_TAGS, type JournalNote, type JournalTrade } from "../journalTypes";
import { RuleAddMenu } from "./RuleAddMenu";
import { RuleCurve, type CurvePoint } from "./RuleCurve";
import { isSellRule, MAX_JOURNAL_RULES, type JournalRule, type RuleSpec } from "./ruleModel";
import { RuleSentence, type RuleChoices } from "./RuleSentence";
import { suggestRules } from "./ruleSuggestions";
import { effectText, resultHeadline, ruleBasis, ruleSentence } from "./ruleText";
import { useJournalRules, type RemovedRule } from "./useJournalRules";
import { useRuleMinuteBars } from "./useRuleMinuteBars";
import { useRuleSimulation, type RuleRun } from "./useRuleSimulation";
import "./rules.css";

export const RULES_SECTION_ID = "journal-rules";

interface Props {
  readonly trades: readonly JournalTrade[];
  readonly periodTradeCount: number;
  readonly notes: Readonly<Record<string, JournalNote>>;
  readonly patterns: PatternIndex;
  readonly afterCost: boolean;
  readonly demo: boolean;
  readonly today: string;
  readonly onClearFilters: () => void;
}

function RuleRow({ rule, result, choices, onChange, onToggle, onRemove }: {
  rule: JournalRule;
  result: RuleRun;
  choices: RuleChoices;
  onChange(spec: RuleSpec): void;
  onToggle(on: boolean): void;
  onRemove(): void;
}) {
  const sellUnloaded = result.pendingCount > 0;
  const name = ruleSentence(rule, (code) => choices.symbols.find(([symbol]) => symbol === code)?.[1] ?? code);
  return (
    <li className="jrn-rule" data-rule-id={rule.id} data-testid="journal-rule">
      <Switch checked={rule.on} onChange={onToggle} ariaLabel={`${name} 규칙`} />
      <div className="jrn-rule-body">
        <div className="jrn-rule-sentence"><RuleSentence spec={rule} choices={choices} onChange={onChange} /></div>
        <p className="jrn-rule-basis">
          {!sellUnloaded ? ruleBasis(rule, result.changedCount) : rule.on ? "분봉을 받아 계산하고 있습니다" : "켜면 분봉을 받아 계산합니다"}
        </p>
      </div>
      <b className={`jrn-rule-effect${sellUnloaded || toneClass(result.difference) === "" ? "" : ` jrn-${toneClass(result.difference)}`}`} data-testid="journal-rule-effect">
        {sellUnloaded ? "—" : result.changedCount > 0 ? effectText(result.difference) : ""}
      </b>
      <button type="button" className="btn btn-ghost btn-sm jrn-rule-remove" aria-label={`${name} 규칙 지우기`} onClick={onRemove}>✕</button>
    </li>
  );
}

export function JournalRulesSection({ trades, periodTradeCount, notes, patterns, afterCost, demo, today, onClearFilters }: Props) {
  const { rules, full, add, change, setOn, remove, restore } = useJournalRules(demo);
  const [menuOpen, setMenuOpen] = useState(false);
  const [removed, setRemoved] = useState<RemovedRule | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const active = useMemo(() => rules.filter((rule) => rule.on), [rules]);
  const wantsBars = menuOpen || active.some(isSellRule);
  const bars = useRuleMinuteBars(trades, wantsBars, demo, today);
  const { run, tagsOf } = useRuleSimulation({ trades, notes, patterns, afterCost, barsOf: bars.barsOf });
  const saveFailed = usePersistStore((s) => s.saves.ui.kind === "failed") && !demo;
  const choices = useMemo<RuleChoices>(
    () => ({
      tags: [...new Set([...DEFAULT_TAGS, ...trades.flatMap((trade) => tagsOf(trade))])],
      symbols: [...new Map(trades.map((trade) => [trade.code, trade.name]))].sort((a, b) => a[1].localeCompare(b[1], "ko")),
    }),
    [trades, tagsOf],
  );
  const symbolName = (code: string) => choices.symbols.find(([symbol]) => symbol === code)?.[1] ?? code;
  const combined = useMemo(() => run(active), [run, active]);
  const singles = useMemo(() => new Map(rules.map((rule) => [rule.id, run([rule])])), [rules, run]);
  const suggestions = useMemo(() => (menuOpen ? suggestRules(trades, tagsOf, afterCost) : []), [menuOpen, trades, tagsOf, afterCost]);
  const computing = combined.pendingCount > 0;
  const headline = resultHeadline(active.length, combined.difference);
  const points = useMemo<readonly CurvePoint[]>(
    () => [...combined.trades]
      .sort((a, b) => a.trade.exitOrd - b.trade.exitOrd)
      .map((result) => ({ day: result.trade.exitDay, actual: tradePnl(result.trade, afterCost), simulated: result.pnl })),
    [combined, afterCost],
  );
  const sellRuleActive = active.some(isSellRule);

  useEffect(() => {
    if (added === null) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-rule-id="${added}"]`);
    if (row === null || row === undefined) return;
    row.scrollIntoView?.({ block: "nearest" });
    (row.querySelector<HTMLElement>("input, [role=combobox]") ?? row.querySelector<HTMLElement>("[role=switch]"))?.focus({ preventScroll: true });
    setAdded(null);
  }, [added, rules]);

  return (
    <section ref={sectionRef} id={RULES_SECTION_ID} className="jrn-rules" aria-label="이렇게 했다면" data-testid="journal-rules">
      <h2 className="jrn-band-title page-section-title">이렇게 했다면</h2>
      <p className="jrn-rule-lead">규칙을 켜면 이 기간의 매매 전체를 그 규칙대로 다시 계산합니다. 지난 매매로 계산한 값이라 앞으로도 같다는 뜻은 아닙니다.</p>
      {trades.length < periodTradeCount && (
        <p className="jrn-rule-note">
          지금은 걸러 둔 매매 {trades.length}건만 계산합니다.{" "}
          <button type="button" className="jrn-rule-link" onClick={onClearFilters}>조건 지우고 모두 계산</button>
        </p>
      )}
      <div className="jrn-rule-grid-layout">
        <div>
          <p className="jrn-rule-result" aria-live="polite" data-testid="journal-rule-result">
            {computing ? (
              <span>계산 중입니다</span>
            ) : (
              <>
                {headline.amount !== null && <b className={`jrn-${toneClass(combined.difference) || "flat"}`}>{headline.amount}</b>}
                <span>{headline.rest}</span>
              </>
            )}
          </p>
          {active.length > 1 && (
            <p className="jrn-rule-note">규칙 {active.length}개를 함께 지켰을 때입니다. 같은 매매에 겹치는 규칙이 있어 하나씩 더한 값과 다를 수 있습니다.</p>
          )}
          {bars.loading && wantsBars && (
            <p className="jrn-rule-note" role="status">분봉 받는 중 {bars.done}/{bars.total}</p>
          )}
          {bars.failed && (
            <p className="jrn-rule-note" role="alert">
              분봉을 받지 못했습니다.
              {combined.failedCount > 0 && ` ${combined.failedCount}건은 실제 손익 그대로 넣었습니다.`}{" "}
              <button type="button" className="jrn-rule-link" onClick={bars.retry}>다시 시도</button>
            </p>
          )}
          {sellRuleActive && !computing && combined.missingCount > 0 && (
            <p className="jrn-rule-note" data-testid="journal-rule-missing">
              분봉이 없거나 체결가와 맞지 않는 {combined.missingCount}건은 팔기 규칙에서 빼고 실제 손익 그대로 넣었습니다.
            </p>
          )}
          {sellRuleActive && !computing && combined.cappedCount > 0 && (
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
          {rules.length === 0 ? (
            <p className="jrn-rule-empty">규칙이 없습니다. 아래에서 하나 추가해 보세요.</p>
          ) : (
            <ul ref={listRef} className="jrn-rule-list">
              {rules.map((rule) => (
                <RuleRow
                  key={rule.id}
                  rule={rule}
                  result={singles.get(rule.id)!}
                  choices={choices}
                  onChange={(spec) => change(rule.id, spec)}
                  onToggle={(on) => setOn(rule.id, on)}
                  onRemove={() => {
                    setRemoved(remove(rule.id));
                    sectionRef.current?.querySelector<HTMLElement>("[data-testid=journal-rule-add]")?.focus({ preventScroll: true });
                  }}
                />
              ))}
            </ul>
          )}
          {removed !== null && (
            <p className="jrn-rule-note" role="status">
              규칙을 지웠습니다.{" "}
              <button type="button" className="jrn-rule-link" onClick={() => { restore(removed); setRemoved(null); }}>되돌리기</button>
            </p>
          )}
          <RuleAddMenu
            groups={suggestions}
            run={run}
            symbolName={symbolName}
            open={menuOpen}
            disabled={full}
            onOpenChange={setMenuOpen}
            onAdd={(spec) => {
              setRemoved(null);
              setAdded(add(spec));
            }}
          />
          {full && <p className="jrn-rule-note">규칙은 {MAX_JOURNAL_RULES}개까지 만들 수 있습니다.</p>}
        </div>
        <RuleCurve points={points} showSimulated={active.length > 0 && !computing} />
      </div>
    </section>
  );
}
