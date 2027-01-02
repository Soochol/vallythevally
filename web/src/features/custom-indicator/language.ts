import wasmUrl from "../../wasm/script/script_bg.wasm?url";
import { retryable, useLoaded } from "../code-editor/useLoaded";
import { indicatorLanguage, type IndicatorLanguage } from "./indicatorLanguage";

export const loadIndicatorLanguage = retryable(async (): Promise<IndicatorLanguage> => {
  const module = await import("../../wasm/script/script.js");
  await module.default({ module_or_path: wasmUrl });
  return indicatorLanguage(module);
});

export const useIndicatorLanguage = (): IndicatorLanguage | null => useLoaded(loadIndicatorLanguage).value;
