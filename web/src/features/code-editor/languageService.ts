import type { ScriptAnalysis, ScriptEntry, ScriptFormat } from "../../wasm/script/script";
import wasmUrl from "../../wasm/script/script_bg.wasm?url";
import { type Loaded, retryable, useLoaded } from "./useLoaded";

export interface LanguageService {
  analyze(source: string): ScriptAnalysis;
  format(source: string): ScriptFormat;
  complete(source: string, prefix: string): ScriptEntry[];
  describe(source: string, name: string): ScriptEntry | null;
}

export const loadLanguageService = retryable(async (): Promise<LanguageService> => {
  const module = await import("../../wasm/script/script.js");
  await module.default({ module_or_path: wasmUrl });
  return { analyze: module.analyze, format: module.formatSource, complete: module.complete, describe: module.describe };
});

export const useLanguageService = (): Loaded<LanguageService> => useLoaded(loadLanguageService);
