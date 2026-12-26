import { customOutputs } from "../../chart/indicators/custom";
import type { ScriptEntry, ScriptIndicatorAnalysis } from "../../wasm/script/script";
import { tokenize } from "./code/lexer";
import { searchDictionary } from "./dictionary/dictionary";
import { EXAMPLE_BARS, EXAMPLE_WEEKS } from "./dictionary/exampleBars";
import type { ExampleSeries, RunExample } from "./dictionary/types";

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
      const { indicator } = analysis;
      const { t, open, high, low, close, volume, materialNames, materials } = EXAMPLE_BARS;
      const weekly = indicator.frames.includes("1W");
      const run = new module.IndicatorRun(source, [], new Float64Array(), t, open, high, low, close, volume, new Float64Array(t.length).fill(Number.NaN), materialNames, materials, "D", weekly ? ["1W"] : [], weekly ? Uint32Array.of(EXAMPLE_WEEKS.length) : new Uint32Array(), weekly ? EXAMPLE_WEEKS.flat : new Float64Array());
      const columns = new Map(customOutputs(indicator).map((output) => [output.id, output]));
      const valuesOf = (id: Parameters<typeof columns.get>[0]) => run.line(columns.get(id)!.column);
      const series: ExampleSeries[] = [
        ...indicator.plots.map((plot): ExampleSeries => {
          const { column, color } = columns.get(`plot:${plot.label}`)!;
          return { label: plot.label, view: plot.view, values: run.line(column), ...(color === null ? {} : { tones: run.line(color) }) };
        }),
        ...indicator.marks.map((mark): ExampleSeries => ({ label: mark.label, view: mark.side, values: valuesOf(`mark:${mark.label}`) })),
        ...indicator.fills.map((fill): ExampleSeries => ({ label: fill.label, view: "fill", values: valuesOf(`fill:${fill.label}:a`), other: valuesOf(`fill:${fill.label}:b`) })),
      ];
      run.free();
      return series;
    },
  };
}
