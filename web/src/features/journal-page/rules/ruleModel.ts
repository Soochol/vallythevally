import type { StoredJournalRule } from "../../../persist/journalRules";

export type RuleSpec =
  | { readonly kind: "time"; readonly minute: number; readonly side: "after" | "before" }
  | { readonly kind: "tag"; readonly tag: string }
  | { readonly kind: "symbol"; readonly code: string }
  | { readonly kind: "slot"; readonly slot: number }
  | { readonly kind: "pattern"; readonly key: string }
  | { readonly kind: "no_add_down" }
  | { readonly kind: "no_add_up" }
  | { readonly kind: "stop"; readonly percent: number }
  | { readonly kind: "take"; readonly percent: number }
  | { readonly kind: "hold"; readonly minutes: number }
  | { readonly kind: "daily_count"; readonly count: number }
  | { readonly kind: "daily_loss"; readonly manwon: number };

export type RuleKind = RuleSpec["kind"];
export type JournalRule = RuleSpec & { readonly id: string; readonly on: boolean };

export const MAX_JOURNAL_RULES = 20;

export interface NumberRange {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

export const RULE_NUMBER_RANGE = {
  stop: { min: 0.1, max: 30, step: 0.1 },
  take: { min: 0.1, max: 100, step: 0.1 },
  hold: { min: 1, max: 100_000, step: 1 },
  daily_count: { min: 1, max: 100, step: 1 },
  daily_loss: { min: 1, max: 100_000, step: 1 },
} satisfies Record<string, NumberRange>;

export const RULE_TIME_CHOICES: readonly number[] = Array.from({ length: 23 }, (_, index) => 8 * 60 + 30 + index * 30);

export const isSellRule = (rule: RuleSpec): boolean => rule.kind === "stop" || rule.kind === "take" || rule.kind === "hold";

export function numberInRange(value: unknown, { min, max, step }: NumberRange): value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) return false;
  return step < 1 || Number.isInteger(value);
}

const text = (value: unknown): value is string => typeof value === "string" && value !== "" && value.length <= 200;

export function readRuleSpec(stored: Readonly<Record<string, unknown>>): RuleSpec | null {
  switch (stored.kind) {
    case "time":
      return numberInRange(stored.minute, { min: 0, max: 24 * 60, step: 1 }) && (stored.side === "after" || stored.side === "before")
        ? { kind: "time", minute: stored.minute, side: stored.side }
        : null;
    case "tag":
      return text(stored.tag) ? { kind: "tag", tag: stored.tag } : null;
    case "symbol":
      return text(stored.code) ? { kind: "symbol", code: stored.code } : null;
    case "slot":
      return numberInRange(stored.slot, { min: 0, max: 7, step: 1 }) ? { kind: "slot", slot: stored.slot } : null;
    case "pattern":
      return text(stored.key) ? { kind: "pattern", key: stored.key } : null;
    case "no_add_down":
      return { kind: "no_add_down" };
    case "no_add_up":
      return { kind: "no_add_up" };
    case "stop":
    case "take":
      return numberInRange(stored.percent, RULE_NUMBER_RANGE[stored.kind]) ? { kind: stored.kind, percent: stored.percent } : null;
    case "hold":
      return numberInRange(stored.minutes, RULE_NUMBER_RANGE.hold) ? { kind: "hold", minutes: stored.minutes } : null;
    case "daily_count":
      return numberInRange(stored.count, RULE_NUMBER_RANGE.daily_count) ? { kind: "daily_count", count: stored.count } : null;
    case "daily_loss":
      return numberInRange(stored.manwon, RULE_NUMBER_RANGE.daily_loss) ? { kind: "daily_loss", manwon: stored.manwon } : null;
    default:
      return null;
  }
}

export function readRules(stored: readonly StoredJournalRule[]): readonly JournalRule[] {
  return stored.flatMap((entry) => {
    const spec = readRuleSpec(entry);
    return spec === null ? [] : [{ ...spec, id: entry.id, on: entry.on }];
  });
}

export const specKey = (spec: RuleSpec): string =>
  JSON.stringify(Object.entries(spec).filter(([key]) => key !== "id" && key !== "on").sort());

export const sameSpec = (a: RuleSpec, b: RuleSpec): boolean => specKey(a) === specKey(b);
