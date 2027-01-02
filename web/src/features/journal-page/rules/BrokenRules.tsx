import { pnlTone } from "../pnlTone";
import type { Judgement } from "./ruleJudgement";
import { effectText, ruleName, type SymbolName } from "./ruleText";
import "./rules.css";

interface Props {
  readonly judgement: Judgement | undefined;
  readonly symbolName: SymbolName;
}

export function BrokenRules({ judgement, symbolName }: Props) {
  if (judgement === undefined) return null;
  const { broken, pending, unknown, kept } = judgement;
  if (broken.length === 0) {
    return (
      <p className="jrn-broken" data-testid="journal-broken-rules">
        {pending ? "규칙 확인 중" : unknown ? "자료가 없어 규칙을 모두 확인하지 못했습니다" : "규칙을 모두 지켰습니다"}
      </p>
    );
  }
  return (
    <p className="jrn-broken" data-testid="journal-broken-rules">
      어긴 규칙 <b>{broken.map((rule) => ruleName(rule, symbolName)).join(", ")}</b>
      {!pending && <> 지켰다면 <b className={pnlTone(kept)}>{effectText(kept)}</b></>}
    </p>
  );
}
