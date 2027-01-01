import { formatCompactWon, formatMinutes, formatWon } from "../journalEngine";
import { tagName } from "../journalTags";
import { parsePatternFilter, patternFilterLabel } from "../journalPatternConditions";
import type { SimulatedTrade } from "./ruleEngine";
import { DAY_END, DAY_START, type RuleSpec } from "./ruleModel";

export type SymbolName = (code: string) => string;

export const ADD_WHEN_LABEL = { down: "내릴 때", up: "오를 때", all: "한 번 산 뒤" } as const;

export function patternLabel(key: string): string {
  const terms = parsePatternFilter(key);
  return terms === null ? "고른" : patternFilterLabel(terms);
}

function hoursText({ from, to, mode }: Extract<RuleSpec, { kind: "hours" }>): string {
  if (mode === "only") return `${formatMinutes(from)} ~ ${formatMinutes(to)}에만 사기`;
  if (from <= DAY_START) return `${formatMinutes(to)} 전에는 사지 않기`;
  if (to >= DAY_END) return `${formatMinutes(from)} 뒤에는 사지 않기`;
  return `${formatMinutes(from)} ~ ${formatMinutes(to)}에는 사지 않기`;
}

export function ruleName(spec: RuleSpec, symbolName: SymbolName): string {
  switch (spec.kind) {
    case "hours":
      return hoursText(spec);
    case "chase":
      return `5분에 ${spec.percent}% 오르면 사지 않기`;
    case "cool":
      return `잃으면 ${spec.minutes}분 쉬기`;
    case "tags":
      return spec.tags.length === 0 ? "태그 사지 않기" : `${spec.tags.map((tag) => `#${tagName(tag)}`).join(", ")} 사지 않기`;
    case "symbols":
      return spec.codes.length === 0 ? "종목 사지 않기" : `${spec.codes.map(symbolName).join(", ")} 사지 않기`;
    case "pattern":
      return `${patternLabel(spec.key)} 자리에서 사지 않기`;
    case "add":
      return spec.when === "all" ? "한 번만 사기" : `${ADD_WHEN_LABEL[spec.when]} 더 사지 않기`;
    case "daily_count":
      return `하루에 ${spec.count}번까지만 사기`;
    case "daily_loss":
      return `하루에 ${spec.manwon}만원 잃으면 그만 사기`;
    case "stop":
      return `${spec.percent}% 내리면 팔기`;
    case "take":
      return `${spec.percent}% 오르면 팔기`;
    case "hold":
      return `산 지 ${spec.minutes}분 지나면 팔기`;
  }
}

export function ruleValue(spec: RuleSpec, symbolName: SymbolName): string {
  switch (spec.kind) {
    case "hours":
      if (spec.mode === "never" && spec.from <= DAY_START) return `${formatMinutes(spec.to)} 전`;
      if (spec.mode === "never" && spec.to >= DAY_END) return `${formatMinutes(spec.from)} 뒤`;
      return `${formatMinutes(spec.from)} ~ ${formatMinutes(spec.to)}`;
    case "chase":
    case "stop":
    case "take":
      return `${spec.percent}%`;
    case "cool":
    case "hold":
      return `${spec.minutes}분`;
    case "tags":
      return spec.tags.map(tagName).join(", ");
    case "symbols":
      return spec.codes.map(symbolName).join(", ");
    case "pattern":
      return patternLabel(spec.key);
    case "add":
      return ADD_WHEN_LABEL[spec.when];
    case "daily_count":
      return `${spec.count}번`;
    case "daily_loss":
      return `${spec.manwon}만원`;
  }
}

const EXIT_NAME = { stop: "손절", take: "익절" } as const;

export function outcomeText({ skipped, reduced, exit }: SimulatedTrade): string {
  if (skipped) return "사지 않음";
  const first = reduced ? "처음 산 만큼" : "";
  if (exit === null) return first;
  const sold = exit.rule === "hold" ? `${exit.value}분 뒤 팔기` : `${EXIT_NAME[exit.rule]} ${exit.value}%`;
  return `${first === "" ? "" : `${first} · `}${sold} · ${formatWon(exit.price, false)}`;
}

export const effectText = (effect: number): string => (Math.abs(effect) < 1 ? "0" : formatCompactWon(effect));
