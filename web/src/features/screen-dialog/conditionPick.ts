import type { ScreenPeriod } from "../../api/generated/ScreenPeriod";
import { clausesOf, replacedLine, withClauses } from "./clauses";
import { CHOICE_HINT, CHOICE_LABEL } from "./ConditionFields";
import {
  addCondition,
  changeKind,
  chooseIndicator,
  type ChosenIndicator,
  type ConditionDraft,
  KIND_GROUPS,
  type KindChoice,
  MAX_CONDITIONS,
  normalizeMinuteBars,
  PRICE_COMPARE_START,
  type PriceCompareFields,
  priceCompareFields,
  type ScreenDraft,
} from "./screenForm";

export const FULL_CONDITIONS = `조건은 ${MAX_CONDITIONS}개까지 넣을 수 있습니다.`;

export type ShortcutId =
  | "bull"
  | "bear"
  | "long_bull"
  | "doji"
  | "gap_up"
  | "gap_down"
  | "previous_high_breakout"
  | "previous_low_breakdown"
  | "shaved_bull"
  | "gap_up_bear";

interface Shortcut {
  readonly id: ShortcutId;
  readonly label: string;
  readonly hint: string;
  readonly listed: boolean;
  readonly lines: readonly [PriceCompareFields, ...PriceCompareFields[]];
}

const bull = priceCompareFields({ left: "close", bar: "same", right: "open", test: "above" });
const bear = priceCompareFields({ left: "close", bar: "same", right: "open", test: "below" });
const gapUp = priceCompareFields({ left: "open", bar: "previous", right: "close", test: "above_by", pct: "3" });

export const CONDITION_SHORTCUTS: readonly Shortcut[] = [
  { id: "bull", label: "양봉", hint: "종가가 시가보다 높음", listed: true, lines: [bull] },
  { id: "bear", label: "음봉", hint: "종가가 시가보다 낮음", listed: true, lines: [bear] },
  { id: "long_bull", label: "장대양봉", hint: "시가보다 5% 이상 오름", listed: false, lines: [priceCompareFields({ left: "close", right: "open", test: "above_by", pct: "5" })] },
  { id: "doji", label: "도지", hint: "종가와 시가가 같음", listed: false, lines: [priceCompareFields({ left: "close", right: "open", test: "equal" })] },
  { id: "gap_up", label: "갭상승", hint: "직전 종가보다 3% 이상 높게 시작", listed: false, lines: [gapUp] },
  { id: "gap_down", label: "갭하락", hint: "직전 종가보다 3% 이상 낮게 시작", listed: false, lines: [priceCompareFields({ left: "open", bar: "previous", right: "close", test: "below_by", pct: "3" })] },
  { id: "previous_high_breakout", label: "전일 고가 돌파", hint: "직전 고가보다 높은 종가", listed: false, lines: [priceCompareFields({ left: "close", bar: "previous", right: "high", test: "above" })] },
  { id: "previous_low_breakdown", label: "전일 저가 이탈", hint: "직전 저가보다 낮은 종가", listed: false, lines: [priceCompareFields({ left: "close", bar: "previous", right: "low", test: "below" })] },
  { id: "shaved_bull", label: "윗꼬리 없는 양봉", hint: "종가가 고가인 양봉", listed: false, lines: [priceCompareFields({ left: "close", right: "high", test: "equal" }), bull] },
  { id: "gap_up_bear", label: "갭상승 뒤 음봉", hint: "높게 시작해 내림", listed: false, lines: [gapUp, bear] },
];

export type ConditionChoice = { readonly kind: KindChoice } | { readonly shortcut: ShortcutId };
export type ConditionPick = ConditionChoice | { readonly entry: ChosenIndicator };
export type PickTarget = { readonly add: ScreenPeriod } | { readonly replace: number };
export type Picked = { readonly ok: true; readonly draft: ScreenDraft; readonly key: number } | { readonly ok: false };

function putShortcut(draft: ScreenDraft, target: PickTarget, { lines }: Shortcut): Picked {
  const fresh = Math.max(-1, ...draft.conditions.map((line) => line.key)) + 1;
  const key = "replace" in target ? target.replace : fresh;
  if ("replace" in target && !draft.conditions.some((line) => line.key === target.replace)) return { ok: true, draft, key };
  const lineAt = (fields: PriceCompareFields, i: number): ConditionDraft => ({ key: i === 0 ? key : fresh + i, ...PRICE_COMPARE_START, ...fields });
  const [first, ...others] = lines;
  const added: [ConditionDraft, ...ConditionDraft[]] = [lineAt(first, 0), ...others.map((fields, i) => lineAt(fields, i + 1))];
  const clauses = clausesOf(draft);
  const next = "replace" in target ? replacedLine(clauses, key, added) : [...clauses, ...added.map((line) => [line])];
  const grouped = withClauses(draft, next);
  if (grouped.conditions.length > MAX_CONDITIONS) return { ok: false };
  return { ok: true, draft: normalizeMinuteBars(grouped), key };
}

export function pickCondition(draft: ScreenDraft, target: PickTarget, pick: ConditionPick): Picked {
  if ("shortcut" in pick) {
    const shortcut = CONDITION_SHORTCUTS.find((held) => held.id === pick.shortcut)!;
    return putShortcut(draft, target, shortcut);
  }
  const base = "add" in target ? addCondition(draft, target.add) : draft;
  if ("add" in target && base === draft) return { ok: false };
  const key = "add" in target ? base.conditions.at(-1)!.key : target.replace;
  return { ok: true, key, draft: "kind" in pick ? changeKind(base, key, pick.kind) : chooseIndicator(base, key, pick.entry) };
}

export interface ChoiceRow {
  readonly kind: KindChoice | ShortcutId;
  readonly group: string;
  readonly label: string;
  readonly hint: string;
  readonly pick: ConditionChoice;
}

export const NAMED_GROUP_CATEGORY = "가격";
export const NAMED_GROUP = "주가 비교 바로가기";
const squeezed = (text: string) => text.replace(/\s+/g, "").toLowerCase();

export function searchConditionChoices(query: string, { hints = false }: { hints?: boolean } = {}): ChoiceRow[] {
  const wanted = squeezed(query);
  const found = (row: ChoiceRow) => squeezed(`${row.group} ${row.label} ${hints ? row.hint : ""} ${row.kind}`).includes(wanted);
  const shortcutRows = (listed: boolean) => CONDITION_SHORTCUTS.filter((shortcut) => shortcut.listed === listed).map(({ id, label, hint }): ChoiceRow => ({ kind: id, group: listed ? NAMED_GROUP_CATEGORY : NAMED_GROUP, label, hint, pick: { shortcut: id } }));
  const listed = KIND_GROUPS.flatMap(({ label: group, kinds }) => [
    ...kinds.map((kind): ChoiceRow => ({ kind, group, label: CHOICE_LABEL[kind], hint: CHOICE_HINT[kind], pick: { kind } })),
    ...(group === NAMED_GROUP_CATEGORY ? shortcutRows(true) : []),
  ]);
  const named = wanted === "" ? [] : shortcutRows(false).filter((row) => squeezed(row.label).includes(wanted));
  return [...listed.filter(found), ...named];
}

export function groupChoices(rows: readonly ChoiceRow[]): { label: string; rows: ChoiceRow[] }[] {
  return [...new Set(rows.map((row) => row.group))].map((label) => ({ label, rows: rows.filter((row) => row.group === label) }));
}
