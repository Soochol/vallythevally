import type { Condition } from "../api/generated/Condition";
import type { IndicatorCompare } from "../api/generated/IndicatorCompare";
import type { IndicatorOutput } from "../api/generated/IndicatorOutput";
import type { IndicatorOutputKind } from "../api/generated/IndicatorOutputKind";
import type { Screen } from "../api/generated/Screen";
import type { ScriptChoice, ScriptParamSpec, ScriptRule, ScriptVerdict } from "../wasm/script/script.js";
import { customParamKey } from "./customDefinition";
import { object, particle, subject } from "./josa";

export type CustomCondition = Extract<Condition, { kind: "custom_indicator" }>;

export interface ShelfEntry {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly unsaved?: "saving" | "failed";
  readonly definition: { readonly choices: readonly ScriptChoice[]; readonly params: readonly ScriptParamSpec[]; readonly unscreenable: string | null; readonly dayOnly: string | null } | null;
}

export interface Shelf {
  readonly status: "loading" | "ready" | "error";
  readonly entries: readonly ShelfEntry[];
}

export type JudgeCustom = (source: string, rule: ScriptRule, params: Readonly<Record<string, number>>, recent: number, retained: number | null) => ScriptVerdict | null;

export interface CustomContext {
  readonly shelf: Shelf;
  readonly judge: JudgeCustom;
}

export const COMPARE_LABEL: Record<IndicatorCompare, string> = { cross_up: "위로 돌파한", cross_down: "아래로 돌파한", above: "보다 큰", below: "보다 작은" };
export const OUTPUT_KIND_LABEL: Record<IndicatorOutputKind, string> = { variable: "변수", mark: "표시", plot: "선" };
export const CHOICE_GROUP = { holds: "맞다·아니다", number: "숫자" } as const;

export const outputKey = ({ from, name }: IndicatorOutput): string => `${from}:${name}`;

export const findChoice = (choices: readonly ScriptChoice[], output: IndicatorOutput): ScriptChoice | undefined =>
  choices.find((choice) => choice.from === output.from && choice.name === output.name);

export const pickerChoices = (choices: readonly ScriptChoice[]): ScriptChoice[] => [...choices.filter((choice) => choice.boolean), ...choices.filter((choice) => !choice.boolean)];

export function defaultChoice(choices: readonly ScriptChoice[]): ScriptChoice | undefined {
  const variables = choices.filter((choice) => choice.from === "variable");
  return variables.findLast((choice) => choice.boolean)
    ?? variables.at(-1)
    ?? choices.findLast((choice) => choice.from === "mark")
    ?? choices.findLast((choice) => choice.from === "plot");
}

export function choiceLabel(choice: IndicatorOutput, choices: readonly ScriptChoice[]): string {
  const shared = choices.some((other) => other.name === choice.name && other.from !== choice.from);
  return shared ? `${choice.name} (${OUTPUT_KIND_LABEL[choice.from]})` : choice.name;
}

export const isCustomCondition = (condition: Condition): condition is CustomCondition => condition.kind === "custom_indicator";

export const customConditions = (screen: Pick<Screen, "conditions">): CustomCondition[] => screen.conditions.filter(isCustomCondition);

export const hasCustomConditions = (screen: Pick<Screen, "conditions">): boolean => screen.conditions.some(isCustomCondition);

export const conditionOutputs = (condition: CustomCondition): IndicatorOutput[] =>
  condition.test.kind === "compare" && condition.test.against.kind === "output" ? [condition.output, condition.test.against.output] : [condition.output];

export interface Hold {
  readonly kind: "waiting" | "broken";
  readonly message: string;
  readonly remedy?: { readonly kind: "code"; readonly indicatorId: string } | { readonly kind: "reload" };
}

const waiting = (message: string): Hold => ({ kind: "waiting", message });
const broken = (message: string): Hold => ({ kind: "broken", message });

export const missingOutput = ({ from, name }: IndicatorOutput) => `지표 코드에 ‘${name}’ ${subject(OUTPUT_KIND_LABEL[from])} 없습니다.`;
export const missingParam = (key: string) => `지표 코드에 ‘${key}’ 숫자 설정이 없습니다.`;
export const needsComparison = (name: string) => `‘${name}’${particle(name, "은", "는")} 숫자라 견줄 값을 정해야 합니다.`;
export const notNumber = (name: string) => `‘${name}’${particle(name, "은", "는")} 참거짓 값이라 크기를 견줄 수 없습니다.`;
export const plainReason = (message: string) => message.replaceAll("`", "");

export const CUSTOM_MINUTE_NOTE = "분봉은 차트와 신호가 조금 다를 수 있습니다";
export const DELETED_INDICATOR = "지운 내 지표라 찾지 않습니다. 지표를 되살리거나 다른 지표를 고르세요.";

function codeHold(condition: CustomCondition, shelf: Shelf): Hold | null {
  const entry = shelf.entries.find((held) => held.id === condition.indicatorId);
  if (!entry) {
    if (shelf.status === "loading") return waiting("내 지표를 불러오는 중입니다.");
    return shelf.status === "error" ? { ...waiting("내 지표를 불러오지 못해 찾지 않습니다."), remedy: { kind: "reload" } } : broken(DELETED_INDICATOR);
  }
  if (entry.unsaved === "saving") return waiting("지표 코드를 저장하는 중입니다.");
  if (entry.unsaved === "failed") return broken("지표 코드를 저장하지 못해 찾지 않습니다.");
  const { definition } = entry;
  if (!definition) return broken("지표 코드에 오류가 있어 찾지 않습니다.");
  if (definition.unscreenable !== null) return broken(plainReason(definition.unscreenable));
  if (condition.period !== "D" && definition.dayOnly) return broken(plainReason(definition.dayOnly));
  const output = findChoice(definition.choices, condition.output);
  if (!output) return broken(missingOutput(condition.output));
  if (condition.test.kind === "holds") {
    if (!output.boolean) return broken(needsComparison(output.name));
  } else {
    if (output.boolean) return broken(notNumber(output.name));
    const { against } = condition.test;
    if (against.kind === "output") {
      const other = findChoice(definition.choices, against.output);
      if (!other) return broken(missingOutput(against.output));
      if (other.boolean) return broken(notNumber(other.name));
    }
  }
  for (const [key, value] of Object.entries(condition.params ?? {})) {
    const specs = definition.params.filter((spec) => customParamKey(spec) === key);
    if (specs.length === 0) return broken(missingParam(key));
    const outside = specs.find((spec) => value! < spec.low || value! > spec.high);
    if (outside) return broken(`‘${key}’의 값 ${value}${particle(String(value), "은", "는")} ${outside.low}부터 ${outside.high}까지여야 합니다.`);
  }
  return null;
}

export function conditionHold(condition: CustomCondition, shelf: Shelf): Hold | null {
  const hold = codeHold(condition, shelf);
  const { indicatorId } = condition;
  return hold?.kind === "broken" && shelf.entries.some((entry) => entry.id === indicatorId) ? { ...hold, remedy: { kind: "code", indicatorId } } : hold;
}

export function screenHold(screen: Pick<Screen, "conditions">, shelf: Shelf): Hold | null {
  const holds = screen.conditions.flatMap((condition, index) => {
    if (!isCustomCondition(condition)) return [];
    const hold = conditionHold(condition, shelf);
    return hold ? [{ ...hold, message: `조건 ${index + 1}: ${hold.message}` }] : [];
  });
  return holds.find((hold) => hold.kind === "broken") ?? holds[0] ?? null;
}

export function codeStamp(screen: Pick<Screen, "conditions">, shelf: Shelf): string {
  const ids = [...new Set(customConditions(screen).map((condition) => condition.indicatorId))];
  return ids.length === 0 ? "" : JSON.stringify(ids.map((id) => shelf.entries.find((held) => held.id === id)?.source ?? null));
}

export function customClaim({ output, test }: Pick<CustomCondition, "output" | "test">): string {
  if (test.kind === "holds") return `${output.name} 맞은`;
  const against = test.against.kind === "value" ? test.against.value.toLocaleString("ko-KR", { maximumFractionDigits: 8 }) : test.against.output.name;
  const compared = test.op === "above" || test.op === "below" ? `${against}${COMPARE_LABEL[test.op]}` : `${object(against)} ${COMPARE_LABEL[test.op]}`;
  return `${output.name} 값이 ${compared}`;
}
