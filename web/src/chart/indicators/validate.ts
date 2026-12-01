import { isTechnical, validateNonTechnicalSpec, type IndicatorSpec, type Validate } from "./kinds";
import init, { validateSpec } from "../../wasm/indicators/indicators.js";
import wasmUrl from "../../wasm/indicators/indicators_bg.wasm?url";

export { validateNonTechnicalSpec };

let ready: Promise<Validate> | null = null;

export function loadValidator(): Promise<Validate> {
  ready ??= init({ module_or_path: wasmUrl }).then(
    () => (spec: IndicatorSpec) => (isTechnical(spec) ? validateSpec(JSON.stringify(spec)) : validateNonTechnicalSpec(spec)),
  );
  return ready;
}
