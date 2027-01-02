import type { JournalTrade } from "../journalTypes";
import type { Judgements } from "./ruleJudgement";
import { effectText, ruleName, type SymbolName } from "./ruleText";
import "./rules.css";

interface Props {
  readonly trades: readonly JournalTrade[];
  readonly judged: Judgements;
  readonly symbolName: SymbolName;
}

export function BrokenDot({ trades, judged, symbolName }: Props) {
  const found = trades.flatMap(({ id }) => {
    const judgement = judged.get(id);
    return judgement === undefined || judgement.broken.length === 0 ? [] : [judgement];
  });
  if (found.length === 0) return null;
  const names = [...new Set(found.flatMap(({ broken }) => broken.map((rule) => ruleName(rule, symbolName))))].join(", ");
  const kept = found.some(({ pending }) => pending) ? "" : ` · 지켰다면 ${effectText(found.reduce((sum, judgement) => sum + judgement.kept, 0))}`;
  const text = `어긴 규칙 ${names}${kept}`;
  return <span className="jrn-broken-dot" role="img" aria-label={text} title={text} data-hover-tooltip="" data-testid="journal-broken-dot" />;
}
