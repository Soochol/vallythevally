import type { StoredJournalRule } from "../../../persist/journalRules";

export type AddWhen = "down" | "up" | "all";

export type RuleSpec =
  | { readonly kind: "hours"; readonly from: number; readonly to: number; readonly mode: "only" | "never" }
  | { readonly kind: "chase"; readonly percent: number }
  | { readonly kind: "cool"; readonly minutes: number }
  | { readonly kind: "tags"; readonly tags: readonly string[] }
  | { readonly kind: "symbols"; readonly codes: readonly string[] }
  | { readonly kind: "pattern"; readonly key: string }
  | { readonly kind: "add"; readonly when: AddWhen }
  | { readonly kind: "daily_count"; readonly count: number }
  | { readonly kind: "daily_loss"; readonly manwon: number }
  | { readonly kind: "stop"; readonly percent: number }
  | { readonly kind: "take"; readonly percent: number }
  | { readonly kind: "hold"; readonly minutes: number };

export type RuleKind = RuleSpec["kind"];
export type FoundKind = Exclude<RuleKind, "pattern">;
export type JournalRule = RuleSpec & { readonly id: string; readonly since: number | null };

export const MAX_JOURNAL_RULES = 20;
export const DAY_START = 8 * 60;
export const DAY_END = 20 * 60;

export interface NumberRange {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

export const RULE_NUMBER_RANGE = {
  chase: { min: 0.1, max: 30, step: 0.1 },
  cool: { min: 1, max: 720, step: 1 },
  stop: { min: 0.1, max: 30, step: 0.1 },
  take: { min: 0.1, max: 100, step: 0.1 },
  hold: { min: 1, max: 100_000, step: 1 },
  daily_count: { min: 1, max: 100, step: 1 },
  daily_loss: { min: 1, max: 100_000, step: 1 },
} satisfies Record<string, NumberRange>;

export const RULE_TIME_CHOICES: readonly number[] = [
  DAY_START, 530, 540, 545, 550, 555, 560,
  ...Array.from({ length: 13 }, (_, index) => 570 + index * 30),
  960, 1020, 1080, 1140, DAY_END,
];

export interface RuleGroup {
  readonly label: string;
  readonly kinds: readonly { readonly kind: FoundKind; readonly label: string; readonly start: RuleSpec }[];
}

export const RULE_GROUPS: readonly RuleGroup[] = [
  {
    label: "언제 사나",
    kinds: [
      { kind: "hours", label: "사는 시간", start: { kind: "hours", from: 540, to: 780, mode: "only" } },
      { kind: "chase", label: "급히 오를 때", start: { kind: "chase", percent: 3 } },
      { kind: "cool", label: "잃은 뒤 쉬기", start: { kind: "cool", minutes: 30 } },
    ],
  },
  {
    label: "무엇을 사나",
    kinds: [
      { kind: "tags", label: "이 태그는 사지 않기", start: { kind: "tags", tags: [] } },
      { kind: "symbols", label: "이 종목은 사지 않기", start: { kind: "symbols", codes: [] } },
    ],
  },
  {
    label: "얼마나 사나",
    kinds: [
      { kind: "add", label: "더 사지 않기", start: { kind: "add", when: "down" } },
      { kind: "daily_count", label: "하루에 사는 횟수", start: { kind: "daily_count", count: 2 } },
      { kind: "daily_loss", label: "하루에 잃는 금액", start: { kind: "daily_loss", manwon: 10 } },
    ],
  },
  {
    label: "언제 파나",
    kinds: [
      { kind: "stop", label: "손절", start: { kind: "stop", percent: 2 } },
      { kind: "take", label: "익절", start: { kind: "take", percent: 3 } },
      { kind: "hold", label: "보유 시간", start: { kind: "hold", minutes: 30 } },
    ],
  },
];

export const isSellRule = (rule: RuleSpec): boolean => rule.kind === "stop" || rule.kind === "take" || rule.kind === "hold";
export const isOnlyHours = (rule: RuleSpec): boolean => rule.kind === "hours" && rule.mode === "only";
export const judgedTogether = <Rule extends RuleSpec>(rule: Rule, rules: readonly Rule[]): readonly Rule[] => (isOnlyHours(rule) ? rules.filter(isOnlyHours) : [rule]);
export const usesMinuteBars = (rule: RuleSpec): boolean => rule.kind === "chase" || isSellRule(rule);

export function numberInRange(value: unknown, { min, max, step }: NumberRange): value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) return false;
  return step < 1 || Number.isInteger(value);
}

const text = (value: unknown): value is string => typeof value === "string" && value !== "" && value.length <= 200;
const texts = (value: unknown): value is readonly string[] => Array.isArray(value) && value.length <= 200 && value.every(text);
const minuteOfDay = (value: unknown): value is number => numberInRange(value, { min: 0, max: 24 * 60, step: 1 });

const SLOT_HOURS: readonly (readonly [number, number])[] = [
  [DAY_START, 540], [540, 570], [570, 600], [600, 690], [690, 810], [810, 920], [920, 935], [935, DAY_END],
];

function never(from: number, to: number): RuleSpec | null {
  return from < to ? { kind: "hours", from, to, mode: "never" } : null;
}

export function readRuleSpec(stored: Readonly<Record<string, unknown>>): RuleSpec | null {
  switch (stored.kind) {
    case "hours":
      return minuteOfDay(stored.from) && minuteOfDay(stored.to) && stored.from < stored.to && (stored.mode === "only" || stored.mode === "never")
        ? { kind: "hours", from: stored.from, to: stored.to, mode: stored.mode }
        : null;
    case "time":
      if (!minuteOfDay(stored.minute)) return null;
      if (stored.side === "after") return never(stored.minute, DAY_END);
      return stored.side === "before" ? never(DAY_START, stored.minute) : null;
    case "slot": {
      const hours = typeof stored.slot === "number" ? SLOT_HOURS[stored.slot] : undefined;
      return hours === undefined ? null : never(...hours);
    }
    case "tags":
      return texts(stored.tags) ? { kind: "tags", tags: stored.tags } : null;
    case "tag":
      return text(stored.tag) ? { kind: "tags", tags: [stored.tag] } : null;
    case "symbols":
      return texts(stored.codes) ? { kind: "symbols", codes: stored.codes } : null;
    case "symbol":
      return text(stored.code) ? { kind: "symbols", codes: [stored.code] } : null;
    case "pattern":
      return text(stored.key) ? { kind: "pattern", key: stored.key } : null;
    case "add":
      return stored.when === "down" || stored.when === "up" || stored.when === "all" ? { kind: "add", when: stored.when } : null;
    case "no_add_down":
      return { kind: "add", when: "down" };
    case "no_add_up":
      return { kind: "add", when: "up" };
    case "chase":
    case "stop":
    case "take":
      return numberInRange(stored.percent, RULE_NUMBER_RANGE[stored.kind]) ? { kind: stored.kind, percent: stored.percent } : null;
    case "cool":
    case "hold":
      return numberInRange(stored.minutes, RULE_NUMBER_RANGE[stored.kind]) ? { kind: stored.kind, minutes: stored.minutes } : null;
    case "daily_count":
      return numberInRange(stored.count, RULE_NUMBER_RANGE.daily_count) ? { kind: "daily_count", count: stored.count } : null;
    case "daily_loss":
      return numberInRange(stored.manwon, RULE_NUMBER_RANGE.daily_loss) ? { kind: "daily_loss", manwon: stored.manwon } : null;
    default:
      return null;
  }
}

const RULE_ID_TIME = /^r([0-9a-z]{8})/;
const FIRST_RULE_TIME = Date.UTC(2025, 0, 1);

export function ruleSince({ id, since }: StoredJournalRule): number | null {
  if (typeof since === "number") return since;
  const made = parseInt(RULE_ID_TIME.exec(id)?.[1] ?? "", 36);
  return made >= FIRST_RULE_TIME && made <= Date.now() ? made : null;
}

export function readRules(stored: readonly StoredJournalRule[]): readonly JournalRule[] {
  return stored.flatMap((entry) => {
    const spec = entry.on ? readRuleSpec(entry) : null;
    return spec === null ? [] : [{ ...spec, id: entry.id, since: ruleSince(entry) }];
  });
}

export const specKey = (spec: RuleSpec): string =>
  JSON.stringify(Object.entries(spec).filter(([key]) => key !== "id" && key !== "since").sort());

export const sameSpec = (a: RuleSpec, b: RuleSpec): boolean => specKey(a) === specKey(b);

const includesAll = (held: readonly string[], wanted: readonly string[]): boolean => wanted.length > 0 && wanted.every((each) => held.includes(each));

export function covers(rule: RuleSpec, spec: RuleSpec): boolean {
  if (rule.kind === "tags" && spec.kind === "tags") return includesAll(rule.tags, spec.tags);
  if (rule.kind === "symbols" && spec.kind === "symbols") return includesAll(rule.codes, spec.codes);
  return sameSpec(rule, spec);
}

export function merged(rule: RuleSpec, spec: RuleSpec): RuleSpec {
  if (rule.kind === "tags" && spec.kind === "tags") return { kind: "tags", tags: [...new Set([...rule.tags, ...spec.tags])] };
  if (rule.kind === "symbols" && spec.kind === "symbols") return { kind: "symbols", codes: [...new Set([...rule.codes, ...spec.codes])] };
  return spec;
}

export function without(rule: RuleSpec, spec: RuleSpec): RuleSpec | null {
  if (rule.kind === "tags" && spec.kind === "tags") {
    const tags = rule.tags.filter((tag) => !spec.tags.includes(tag));
    return tags.length === 0 ? null : { kind: "tags", tags };
  }
  if (rule.kind === "symbols" && spec.kind === "symbols") {
    const codes = rule.codes.filter((code) => !spec.codes.includes(code));
    return codes.length === 0 ? null : { kind: "symbols", codes };
  }
  return null;
}
