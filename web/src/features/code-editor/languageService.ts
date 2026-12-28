import { useEffect, useState } from "react";
import type { ScriptAnalysis, ScriptEntry, ScriptFormat } from "../../wasm/script/script";
import wasmUrl from "../../wasm/script/script_bg.wasm?url";

export interface LanguageService {
  analyze(source: string): ScriptAnalysis;
  format(source: string): ScriptFormat;
  complete(source: string, prefix: string): ScriptEntry[];
  describe(source: string, name: string): ScriptEntry | null;
}

let loading: Promise<LanguageService> | null = null;

export function loadLanguageService(): Promise<LanguageService> {
  loading ??= (async () => {
    const module = await import("../../wasm/script/script.js");
    await module.default({ module_or_path: wasmUrl });
    return { analyze: module.analyze, format: module.formatSource, complete: module.complete, describe: module.describe };
  })();
  return loading;
}

export function useLanguageService(): LanguageService | null {
  const [service, setService] = useState<LanguageService | null>(null);
  useEffect(() => {
    let alive = true;
    loadLanguageService().then(
      (loaded) => alive && setService(loaded),
      () => alive && setService(null),
    );
    return () => {
      alive = false;
    };
  }, []);
  return service;
}
