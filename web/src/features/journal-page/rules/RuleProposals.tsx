import { useState } from "react";
import { CheckIcon, PlusIcon } from "../../../ui/icons";
import { formatWon } from "../journalEngine";
import type { JournalTrade } from "../journalTypes";
import { pnlTone } from "../pnlTone";
import type { SimulationContext } from "./ruleEngine";
import { RuleEvidenceFigure } from "./RuleEvidenceFigure";
import type { FoundRules, RuleFinding } from "./ruleFinder";
import { covers, type FoundKind, type JournalRule, type RuleSpec } from "./ruleModel";
import { RuleSpark, RuleSweep } from "./RuleSweep";
import { effectText, ruleName, type SymbolName } from "./ruleText";

interface Props {
  readonly found: FoundRules | null;
  readonly waiting: string;
  readonly rules: readonly JournalRule[];
  readonly full: boolean;
  readonly trades: readonly JournalTrade[];
  readonly context: SimulationContext;
  readonly symbolName: SymbolName;
  readonly onPlace: (specs: readonly RuleSpec[]) => void;
  readonly onRemove: (spec: RuleSpec) => void;
  readonly onOpen: (trade: JournalTrade) => void;
}

const bestEffect = ({ trials, best }: RuleFinding): number => trials[best]!.difference;

export function RuleProposals({ found, waiting, rules, full, trades, context, symbolName, onPlace, onRemove, onOpen }: Props) {
  const [picks, setPicks] = useState<{ readonly found: FoundRules | null; readonly byKind: Partial<Record<FoundKind, number>> }>({ found: null, byKind: {} });
  const [opened, setOpened] = useState<FoundKind | "first" | null>("first");
  const [unclearShown, setUnclearShown] = useState(false);
  const clear = (found?.findings ?? []).filter((finding) => finding.clear).sort((a, b) => bestEffect(b) - bestEffect(a));
  const unclear = (found?.findings ?? []).filter((finding) => !finding.clear);
  const together = found?.together ?? null;
  const specs = together?.specs ?? [];
  const ruleOf = (spec: RuleSpec) => rules.find((rule) => covers(rule, spec));
  const allPlaced = specs.length > 0 && specs.every((spec) => ruleOf(spec) !== undefined);
  const openKind = opened === "first" ? (clear[0]?.kind ?? null) : opened;

  const row = (finding: RuleFinding) => {
    const { kind, trials, best } = finding;
    const picked = (picks.found === found ? picks.byKind[kind] : undefined) ?? best;
    const trial = trials[picked]!;
    const name = ruleName(trial.spec, symbolName);
    const placed = ruleOf(trial.spec);
    const inert = trials.every(({ changedCount }) => changedCount === 0);
    const open = openKind === kind && !inert;
    return (
      <li key={kind} data-kind={kind} data-testid="journal-rule-finding">
        <button type="button" className="jrn-rule-finding" aria-expanded={inert ? undefined : open} disabled={inert} onClick={() => setOpened(open ? null : kind)}>
          <span>
            <b>{name}</b>
            <small>
              {trial.changedCount === 0
                ? "달라지는 매매 없음"
                : `${trial.changedCount}건이 달라짐 · 앞 절반 ${effectText(trial.firstHalf)}, 뒤 절반 ${effectText(trial.secondHalf)}`}
              {trial.unknownCount > 0 && ` · 분봉이 없는 ${trial.unknownCount}건은 뺌`}
            </small>
          </span>
          <RuleSpark finding={finding} picked={picked} />
          <em className={pnlTone(trial.difference)}>{effectText(trial.difference)}</em>
        </button>
        <button
          type="button"
          className="jrn-rule-place"
          aria-pressed={placed !== undefined}
          aria-label={`${name} ${placed === undefined ? "규칙에 넣기" : "규칙에서 빼기"}`}
          disabled={placed === undefined && full && (kind === "hours" || !rules.some((rule) => rule.kind === kind))}
          onClick={() => (placed === undefined ? onPlace([trial.spec]) : onRemove(trial.spec))}
        >
          {placed === undefined ? <PlusIcon size={14} /> : <CheckIcon size={14} />}
        </button>
        {open && (
          <div className="jrn-rule-inside">
            <RuleSweep
              finding={finding}
              picked={picked}
              symbolName={symbolName}
              onPick={(index) => setPicks({ found, byKind: { ...(picks.found === found ? picks.byKind : {}), [kind]: index } })}
            />
            <RuleEvidenceFigure spec={trial.spec} trades={trades} context={context} onOpen={onOpen} />
          </div>
        )}
      </li>
    );
  };

  return (
    <section className="jrn-rules" aria-labelledby="journal-found-rules" aria-busy={found === null} data-testid="journal-rule-proposals">
      <div className="jrn-rules-said">
        <h2 id="journal-found-rules">나에게 맞는 규칙은</h2>
        <strong className={specs.length > 0 ? "jrn-up" : undefined}>
          {together === null ? "찾는 중" : specs.length > 0 ? `${formatWon(together.difference)}원` : "아직 없습니다"}
        </strong>
        <p role="status">
          {found === null ? waiting : specs.length === 0 ? (
            "매매가 더 쌓이면 제안합니다"
          ) : (
            <>{`매매 ${found.tradeCount}건을 값마다 다시 계산했더니 `}{specs.length > 1 ? <>함께 지킬 때 <b>{specs.length}개</b>가</> : "이 규칙이"} 가장 나았습니다</>
          )}
        </p>
        {specs.length > 0 && (
          <>
            <ul>{specs.map((spec) => <li key={spec.kind}>{ruleName(spec, symbolName)}</li>)}</ul>
            <button type="button" className="btn" data-testid="journal-rule-place-all" disabled={allPlaced} onClick={() => onPlace(specs)}>
              {allPlaced ? "모두 넣음" : specs.length > 1 ? `＋ ${specs.length}개 모두 넣기` : "＋ 규칙에 넣기"}
            </button>
          </>
        )}
      </div>
      <div className="jrn-rules-shown">
        <ul className="jrn-rule-findings">{clear.map(row)}</ul>
        {unclear.length > 0 && (
          <button type="button" className="jrn-rule-more" aria-expanded={unclearShown} onClick={() => setUnclearShown(!unclearShown)}>
            {unclearShown ? "접기" : `뚜렷하지 않은 규칙 ${unclear.length}개 보기`}
          </button>
        )}
        {unclearShown && <ul className="jrn-rule-findings" data-unclear="">{unclear.map(row)}</ul>}
      </div>
    </section>
  );
}
