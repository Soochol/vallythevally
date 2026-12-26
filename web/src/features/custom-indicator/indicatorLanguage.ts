import type { ScriptEntry, ScriptIndicatorAnalysis } from "../../wasm/script/script";
import { tokenize } from "./code/lexer";
import { searchDictionary } from "./dictionary/dictionary";
import { EXAMPLE_BARS } from "./dictionary/exampleBars";
import type { RunExample } from "./dictionary/types";

type ScriptModule = Pick<typeof import("../../wasm/script/script.js"), "analyzeIndicator" | "completeIndicator" | "describeIndicator" | "IndicatorRun">;

export interface IndicatorLanguage {
  analyze(source: string): ScriptIndicatorAnalysis;
  accepts(source: string): boolean;
  complete(source: string, prefix: string): ScriptEntry[];
  describe(source: string, name: string): ScriptEntry | null;
  wordStart(source: string, caret: number): number | null;
  runExample: RunExample;
}

const WORD = /(?:[A-Za-z_]\w*|[ㄱ-ㅎㅏ-ㅣ가-힣]+)$/;
const KOREAN = /[ㄱ-ㅎㅏ-ㅣ가-힣]/;
const KOREAN_RESULTS = 8;

function byKoreanName(word: string): ScriptEntry[] {
  return searchDictionary(word)
    .entries.filter((entry) => (entry.kind === "material" || entry.kind === "function") && [entry.ko, ...entry.synonyms].some((text) => text.includes(word)))
    .slice(0, KOREAN_RESULTS)
    .map((entry) => ({ name: entry.name, kind: entry.kind === "material" ? "series" : "function", signature: entry.ko, doc: entry.description }));
}

export function indicatorLanguage(module: ScriptModule): IndicatorLanguage {
  const analyze = (source: string) => module.analyzeIndicator(source);
  return {
    analyze,
    accepts: (source) => analyze(source).ok,
    complete: (source, prefix) => (KOREAN.test(prefix) ? byKoreanName(prefix) : module.completeIndicator(source, prefix)),
    describe: (source, name) => module.describeIndicator(source, name),
    wordStart(source, caret) {
      const inside = tokenize(source).some((token) => (token.kind === "string" || token.kind === "comment") && token.from < caret && caret <= token.to);
      const word = inside ? null : WORD.exec(source.slice(0, caret));
      return word ? word.index : null;
    },
    runExample(source) {
      const analysis = analyze(source);
      if (!analysis.ok) return [];
      const { t, open, high, low, close, volume, materialNames, materials } = EXAMPLE_BARS;
      const run = new module.IndicatorRun(source, [], new Float64Array(), t, open, high, low, close, volume, materialNames, materials);
      const series = analysis.indicator.plots.map((plot, index) => ({ label: plot.label, view: plot.view, values: run.line(index) }));
      run.free();
      return series;
    },
  };
}
