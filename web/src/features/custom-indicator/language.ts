import { useEffect, useState } from "react";
import wasmUrl from "../../wasm/script/script_bg.wasm?url";
import { indicatorLanguage, type IndicatorLanguage } from "./indicatorLanguage";

let loading: Promise<IndicatorLanguage> | null = null;

export function loadIndicatorLanguage(): Promise<IndicatorLanguage> {
  loading ??= (async () => {
    const module = await import("../../wasm/script/script.js");
    await module.default({ module_or_path: wasmUrl });
    return indicatorLanguage(module);
  })();
  return loading;
}

export function useIndicatorLanguage(): IndicatorLanguage | null {
  const [language, setLanguage] = useState<IndicatorLanguage | null>(null);
  useEffect(() => {
    let alive = true;
    loadIndicatorLanguage().then(
      (loaded) => alive && setLanguage(loaded),
      () => alive && setLanguage(null),
    );
    return () => {
      alive = false;
    };
  }, []);
  return language;
}
