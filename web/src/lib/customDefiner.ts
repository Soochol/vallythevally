import wasmUrl from "../wasm/script/script_bg.wasm?url";
import type { JudgeCustom } from "./customCondition";
import type { CustomDefinition, DefineCustomIndicator } from "./customDefinition";

let loading: Promise<DefineCustomIndicator> | null = null;
let judgeCustom: JudgeCustom | null = null;

export const judgeCustomNow: JudgeCustom = (...args) => judgeCustom?.(...args) ?? null;

export function loadCustomDefiner(): Promise<DefineCustomIndicator> {
  loading ??= import("../wasm/script/script.js").then(async (script): Promise<DefineCustomIndicator> => {
    await script.default({ module_or_path: wasmUrl });
    judgeCustom = (source, rule, params, recent, retained) => script.indicatorVerdict(source, rule, Object.keys(params), Float64Array.from(Object.values(params)), recent, retained);
    const known = new Map<string, CustomDefinition | null>();
    return (name, source) => {
      const key = JSON.stringify([name, source]);
      let definition = known.get(key);
      if (definition === undefined) {
        const analysis = script.analyzeIndicator(source);
        definition = analysis.ok ? { name, source, ...analysis.indicator } : null;
        known.set(key, definition);
      }
      return definition;
    };
  }).catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}
