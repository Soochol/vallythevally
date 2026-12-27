import type { Condition } from "../api/generated/Condition";
import type { IndicatorOutput } from "../api/generated/IndicatorOutput";
import type { IndicatorOutputKind } from "../api/generated/IndicatorOutputKind";
import type { Screen } from "../api/generated/Screen";
import type { ScriptParamSpec } from "../wasm/script/script.js";
import { choiceLabel, conditionOutputs, type CustomCondition, customConditions, findChoice, isCustomCondition, missingOutput, missingParam, needsComparison, notNumber, outputKey, type Shelf, type ShelfEntry } from "./customCondition";
import { customParamKey } from "./customDefinition";

export interface IndicatorRefs {
  readonly indicatorId: string;
  readonly outputs: readonly IndicatorOutput[];
  readonly params: readonly string[];
}

export const refsOf = (condition: CustomCondition): IndicatorRefs => ({ indicatorId: condition.indicatorId, outputs: conditionOutputs(condition), params: Object.keys(condition.params ?? {}) });

interface Remembered {
  readonly signature: string;
  readonly seen: ReadonlySet<string>;
}

export type RenameMemory = Map<string, Remembered>;

export interface Renames {
  readonly outputs: ReadonlyMap<string, IndicatorOutput>;
  readonly params: ReadonlyMap<string, string>;
}

const paramSignature = (spec: ScriptParamSpec) => `${spec.id},${spec.value},${spec.low},${spec.high}`;
const paramShape = (spec: ScriptParamSpec) => `${spec.value},${spec.low},${spec.high}`;
const isPositionalKey = (key: string) => key.startsWith("#");
const PARAM_SLOT = "\nparam:";

export const indicatorOfSlot = (slot: string): string => slot.slice(0, slot.indexOf("\n"));
export const isPositionalSlot = (slot: string): boolean => slot.includes(`${PARAM_SLOT}#`);

export function followRenames(refs: readonly IndicatorRefs[], shelf: Shelf, memory: RenameMemory, waiting: (indicatorId: string) => boolean = () => false): Map<string, Renames> {
  const found = new Map<string, { outputs: Map<string, IndicatorOutput>; params: Map<string, string> }>();
  const renamesOf = (id: string) => {
    const held = found.get(id) ?? { outputs: new Map(), params: new Map() };
    found.set(id, held);
    return held;
  };
  const entryOf = (id: string) => shelf.entries.find((held) => held.id === id);
  const before = new Map(memory);
  for (const slot of before.keys()) {
    const id = indicatorOfSlot(slot);
    const entry = entryOf(id);
    if (isPositionalSlot(slot) && !waiting(id) && entry?.definition && !entry.unsaved) memory.delete(slot);
  }
  for (const ref of refs) {
    const entry = entryOf(ref.indicatorId);
    if (waiting(ref.indicatorId) || !entry?.definition || entry.unsaved) continue;
    const { choices, params } = entry.definition;
    const outputs = new Set(choices.map(outputKey));
    for (const output of ref.outputs) {
      const slot = `${ref.indicatorId}\n${outputKey(output)}`;
      const present = findChoice(choices, output);
      if (present) {
        memory.set(slot, { signature: present.calc, seen: outputs });
        continue;
      }
      const held = memory.get(slot);
      const candidates = held ? choices.filter((choice) => choice.from === output.from && choice.calc === held.signature && !held.seen.has(outputKey(choice))) : [];
      if (candidates.length !== 1) continue;
      const next = { from: candidates[0]!.from, name: candidates[0]!.name };
      renamesOf(ref.indicatorId).outputs.set(outputKey(output), next);
      memory.set(`${ref.indicatorId}\n${outputKey(next)}`, { signature: held!.signature, seen: outputs });
    }
    const keys = new Set(params.map(customParamKey));
    const shaped = (shape: string) => new Set(params.filter((spec) => paramShape(spec) === shape).map(customParamKey));
    for (const key of ref.params) {
      const slot = `${ref.indicatorId}${PARAM_SLOT}${key}`;
      const present = params.find((spec) => customParamKey(spec) === key);
      if (isPositionalKey(key)) {
        const held = before.get(slot);
        const matches = held ? shaped(held.signature) : new Set<string>();
        const [target] = matches;
        const edited = present !== undefined && held !== undefined && held.seen.size > 1;
        if (held && !matches.has(key) && matches.size === 1 && !edited) {
          renamesOf(ref.indicatorId).params.set(key, target!);
          memory.set(`${ref.indicatorId}${PARAM_SLOT}${target}`, { signature: held.signature, seen: matches });
        } else if (present) {
          memory.set(slot, { signature: paramShape(present), seen: shaped(paramShape(present)) });
        } else if (held) {
          memory.set(slot, held);
        }
        continue;
      }
      if (present) {
        memory.set(slot, { signature: paramSignature(present), seen: keys });
        continue;
      }
      const held = memory.get(slot);
      const candidates = held ? [...new Set(params.filter((spec) => paramSignature(spec) === held.signature && !held.seen.has(customParamKey(spec))).map(customParamKey))] : [];
      if (candidates.length !== 1) continue;
      renamesOf(ref.indicatorId).params.set(key, candidates[0]!);
      memory.set(`${ref.indicatorId}${PARAM_SLOT}${candidates[0]!}`, { signature: held!.signature, seen: keys });
    }
  }
  return found;
}

export function renamedParams<V>(params: Readonly<Record<string, V>>, renames: ReadonlyMap<string, string>): Record<string, V> {
  const entries = Object.entries(params);
  const kept = entries.filter(([key]) => !renames.has(key));
  const moved = entries.flatMap(([key, value]) => (renames.has(key) ? [[renames.get(key)!, value] as const] : []));
  return Object.fromEntries([...kept, ...moved]);
}

export function renamedCondition(condition: Condition, renames: ReadonlyMap<string, Renames>): Condition {
  if (!isCustomCondition(condition)) return condition;
  const held = renames.get(condition.indicatorId);
  if (!held) return condition;
  const output = (current: IndicatorOutput) => held.outputs.get(outputKey(current)) ?? current;
  const { test, params } = condition;
  return {
    ...condition,
    output: output(condition.output),
    test: test.kind === "compare" && test.against.kind === "output" ? { ...test, against: { kind: "output", output: output(test.against.output) } } : test,
    ...(params ? { params: renamedParams(params, held.params) } : {}),
  };
}

export function renamedScreen(screen: Screen, renames: ReadonlyMap<string, Renames>): Screen {
  const conditions = screen.conditions.map((condition) => renamedCondition(condition, renames));
  return JSON.stringify(conditions) === JSON.stringify(screen.conditions) ? screen : { ...screen, conditions };
}

export type BrokenSlot = { readonly kind: "output" } | { readonly kind: "against" } | { readonly kind: "param"; readonly key: string };

export interface BrokenUse {
  readonly screen: Screen;
  readonly index: number;
  readonly condition: CustomCondition;
  readonly slot: BrokenSlot;
  readonly message: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

export const DROP_PARAM = "";

export function brokenUses(screens: readonly Screen[], entry: ShelfEntry): BrokenUse[] {
  const { definition } = entry;
  if (!definition || entry.unsaved || definition.unscreenable !== null) return [];
  const { choices, params } = definition;
  const outputOptions = (holds: boolean) => choices.filter((choice) => choice.boolean === holds).map((choice) => ({ value: outputKey(choice), label: choiceLabel(choice, choices) }));
  return screens.flatMap((screen) => screen.conditions.flatMap((condition, index): BrokenUse[] => {
    if (!isCustomCondition(condition) || condition.indicatorId !== entry.id) return [];
    const at = { screen, index, condition };
    const found: BrokenUse[] = [];
    const holds = condition.test.kind === "holds";
    const output = findChoice(choices, condition.output);
    if (!output || output.boolean !== holds) {
      const message = !output ? missingOutput(condition.output) : holds ? needsComparison(output.name) : notNumber(output.name);
      found.push({ ...at, slot: { kind: "output" }, message, options: outputOptions(holds) });
    }
    if (condition.test.kind === "compare" && condition.test.against.kind === "output") {
      const other = findChoice(choices, condition.test.against.output);
      if (!other || other.boolean) {
        found.push({ ...at, slot: { kind: "against" }, message: other ? notNumber(other.name) : missingOutput(condition.test.against.output), options: outputOptions(false) });
      }
    }
    const keys = [...new Set(params.map(customParamKey))];
    for (const key of Object.keys(condition.params ?? {})) {
      if (keys.includes(key)) continue;
      const free = keys.filter((other) => !Object.hasOwn(condition.params ?? {}, other));
      found.push({ ...at, slot: { kind: "param", key }, message: missingParam(key), options: [...free.map((other) => ({ value: other, label: other })), { value: DROP_PARAM, label: "코드의 기본값 쓰기" }] });
    }
    return found;
  }));
}

const parsedOutput = (key: string): IndicatorOutput => {
  const at = key.indexOf(":");
  return { from: key.slice(0, at) as IndicatorOutputKind, name: key.slice(at + 1) };
};

export function replacedCondition(condition: CustomCondition, slot: BrokenSlot, value: string): CustomCondition {
  if (slot.kind === "output") return { ...condition, output: parsedOutput(value) };
  if (slot.kind === "against") return condition.test.kind === "compare" ? { ...condition, test: { ...condition.test, against: { kind: "output", output: parsedOutput(value) } } } : condition;
  const { params = {}, ...rest } = condition;
  const next = Object.fromEntries(Object.entries(params).flatMap(([key, held]) => (key !== slot.key ? [[key, held]] : value === DROP_PARAM ? [] : [[value, held]])));
  return Object.keys(next).length === 0 ? rest : { ...rest, params: next };
}

export function conditionsUsing(screens: readonly Pick<Screen, "conditions">[], indicatorId: string): number {
  return screens.flatMap(customConditions).filter((condition) => condition.indicatorId === indicatorId).length;
}

export function usedOutputs(screens: readonly Pick<Screen, "conditions">[], indicatorId: string): ReadonlySet<string> {
  return new Set(screens.flatMap((screen) => customConditions(screen).filter((condition) => condition.indicatorId === indicatorId).flatMap(conditionOutputs).map(outputKey)));
}
