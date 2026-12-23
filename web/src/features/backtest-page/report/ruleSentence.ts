import type { ScriptAnalysis, ScriptSummaryLine } from "../../../wasm/script/script";
import { setParamValue, type Located, type LocatedParam } from "../codeText";

export type RulePart = { kind: "text"; text: string } | { kind: "param"; id: number; text: string };

export interface Rule {
  line: number;
  head: string | null;
  parts: RulePart[];
  aside: boolean;
}

export interface RuleSentence {
  rules: Rule[];
  unplaced: number[];
}

const NUMBER = /(\d+(?:\.\d+)?)/;
const ASIDE_HEADS = new Set(["비용", "대상", "체결 제약", "표시"]);

const tokensOf = (text: string) => text.split(NUMBER);

const probesOf = (param: LocatedParam) => {
  const middle = param.step === null ? (param.low + param.high) / 2 : param.low + Math.round((param.high - param.low) / 2 / param.step) * param.step;
  return [param.high, param.low, Number(middle.toFixed(6))].filter((probe) => probe !== param.value);
};

function placesOf(param: LocatedParam, located: Located, shown: string[][], analyze: (source: string) => ScriptAnalysis): string[] {
  for (const probe of probesOf(param)) {
    const probed = analyze(setParamValue(located, param.id, probe).source);
    if (!probed.ok || probed.summary.length !== shown.length) continue;
    const places = probed.summary.flatMap((line, at) => {
      const tokens = tokensOf(line.text);
      const before = shown[at]!;
      if (tokens.length !== before.length) return [];
      return tokens.flatMap((token, index) => (token !== before[index] && Number(token) === probe && Number(before[index]) === param.value ? [`${at}:${index}`] : []));
    });
    if (places.length > 0) return places;
  }
  return [];
}

export function ruleSentence(summary: ReadonlyArray<ScriptSummaryLine>, located: Located | null, analyze: (source: string) => ScriptAnalysis): RuleSentence {
  const lines = summary.filter((line) => !line.text.startsWith("「"));
  const offset = summary.length - lines.length;
  const shown = summary.map((line) => tokensOf(line.text));
  const owner = new Map<string, number>();
  const unplaced: number[] = [];
  for (const param of located?.params ?? []) {
    const places = placesOf(param, located!, shown, analyze);
    if (places.length === 0) unplaced.push(param.id);
    for (const place of places) owner.set(place, param.id);
  }
  const rules = lines.map((line, position): Rule => {
    const at = position + offset;
    const colon = line.text.indexOf(": ");
    const head = colon < 0 ? null : line.text.slice(0, colon);
    const skipped = colon < 0 ? 0 : colon + 2;
    let consumed = 0;
    const parts: RulePart[] = [];
    const push = (text: string) => {
      const last = parts.at(-1);
      if (last?.kind === "text") last.text += text;
      else if (text !== "") parts.push({ kind: "text", text });
    };
    shown[at]!.forEach((token, index) => {
      const start = consumed;
      consumed += token.length;
      const id = owner.get(`${at}:${index}`);
      if (id !== undefined) parts.push({ kind: "param", id, text: token });
      else push(token.slice(Math.max(0, skipped - start)));
    });
    return { line: line.line, head, parts, aside: head !== null && ASIDE_HEADS.has(head) };
  });
  return { rules, unplaced };
}
