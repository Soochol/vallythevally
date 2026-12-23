import { formatCompactWon, formatMinutes, formatWon } from "../journalEngine";
import { parsePatternFilter, patternFilterLabel } from "../journalPatternConditions";
import { SESSIONS } from "../journalTypes";
import { isSellRule, type RuleSpec } from "./ruleModel";

export const RULE_COPY = {
  noAddDown: "내릴 때 더 사지 않기",
  noAddUp: "오를 때 더 사지 않기",
  noMatch: "해당하는 매매가 없습니다",
  pickRule: "규칙을 하나 켜 보세요",
  unchanged: "손익이 그대로입니다",
  earnedMore: "더 벌었습니다",
  earnedLess: "덜 벌었습니다",
} as const;

export function patternLabel(key: string): string {
  const terms = parsePatternFilter(key);
  return terms === null ? "고른" : patternFilterLabel(terms);
}

export const slotLabel = (slot: number): string => SESSIONS[slot]?.short ?? "";

export function ruleSentence(spec: RuleSpec, symbolName: (code: string) => string): string {
  switch (spec.kind) {
    case "time":
      return `${formatMinutes(spec.minute)} ${spec.side === "after" ? "뒤" : "전"}에는 사지 않기`;
    case "tag":
      return `#${spec.tag} 매매 하지 않기`;
    case "symbol":
      return `${symbolName(spec.code)} 사지 않기`;
    case "slot":
      return `${slotLabel(spec.slot)}에는 사지 않기`;
    case "pattern":
      return `${patternLabel(spec.key)} 자리에서 사지 않기`;
    case "no_add_down":
      return RULE_COPY.noAddDown;
    case "no_add_up":
      return RULE_COPY.noAddUp;
    case "stop":
      return `산 값보다 ${spec.percent}% 내리면 팔기`;
    case "take":
      return `산 값보다 ${spec.percent}% 오르면 팔기`;
    case "hold":
      return `산 지 ${spec.minutes}분이 지나면 팔기`;
    case "daily_count":
      return `하루에 ${spec.count}번까지만 사기`;
    case "daily_loss":
      return `하루에 ${spec.manwon}만원 잃으면 그날은 그만 사기`;
  }
}

export function ruleBasis(spec: RuleSpec, changed: number): string {
  if (changed === 0) return RULE_COPY.noMatch;
  if (isSellRule(spec)) return `${changed}건을 분봉으로 다시 계산합니다`;
  if (spec.kind === "no_add_down" || spec.kind === "no_add_up") return `${changed}건을 처음 산 만큼만 샀다고 계산합니다`;
  if (spec.kind === "tag") return `#${spec.tag} 태그를 붙인 매매 ${changed}건을 뺍니다`;
  return `${changed}건을 뺍니다`;
}

export function effectText(effect: number): string {
  return Math.abs(effect) < 1 ? "0" : formatCompactWon(effect);
}

export function resultHeadline(ruleCount: number, difference: number): { readonly amount: string | null; readonly rest: string } {
  if (ruleCount === 0) return { amount: null, rest: RULE_COPY.pickRule };
  if (Math.abs(difference) < 1) return { amount: null, rest: RULE_COPY.unchanged };
  return { amount: `${formatWon(Math.abs(difference), false)}원`, rest: difference > 0 ? RULE_COPY.earnedMore : RULE_COPY.earnedLess };
}
