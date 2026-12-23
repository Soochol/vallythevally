import { tradePnl } from "../journalEngine";
import type { JournalTrade } from "../journalTypes";
import type { RuleSpec } from "./ruleModel";

function worst<K>(entries: readonly (readonly [K, number])[]): K | null {
  const totals = new Map<K, number>();
  for (const [key, value] of entries) totals.set(key, (totals.get(key) ?? 0) + value);
  let found: K | null = null;
  let lowest = Number.POSITIVE_INFINITY;
  for (const [key, total] of totals) {
    if (total < lowest) {
      found = key;
      lowest = total;
    }
  }
  return found;
}

export interface RuleSuggestionGroup {
  readonly label: string;
  readonly specs: readonly RuleSpec[];
}

export function suggestRules(
  trades: readonly JournalTrade[],
  tagsOf: (trade: JournalTrade) => readonly string[],
  afterCost: boolean,
): readonly RuleSuggestionGroup[] {
  const tag = worst(trades.flatMap((trade) => tagsOf(trade).map((name) => [name, tradePnl(trade, afterCost)] as const))) ?? "추격매수";
  const code = worst(trades.map((trade) => [trade.code, tradePnl(trade, afterCost)] as const));
  return [
    {
      label: "사지 않기",
      specs: [
        { kind: "time", minute: 13 * 60 + 30, side: "after" },
        { kind: "tag", tag },
        ...(code === null ? [] : [{ kind: "symbol", code } as const]),
        { kind: "no_add_down" },
      ],
    },
    { label: "팔기", specs: [{ kind: "stop", percent: 1 }, { kind: "take", percent: 3 }, { kind: "hold", minutes: 30 }] },
    { label: "하루 한도", specs: [{ kind: "daily_count", count: 2 }, { kind: "daily_loss", manwon: 10 }] },
  ];
}
