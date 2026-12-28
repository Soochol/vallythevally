import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { highlightLine } from "../../code-editor/codeTokens";
import init, * as script from "../../../wasm/script/script.js";
import { definedNames } from "../code/lexer";
import { codeNumbers } from "../code/plots";
import { indicatorLanguage } from "../indicatorLanguage";
import { dictionaryNames, ENTRIES, LANGUAGE_ENTRIES } from "./dictionary";
import { UNAVAILABLE } from "./unavailable";

let catalog: script.ScriptIndicatorCatalog;

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../wasm/script/script_bg.wasm", import.meta.url)) });
  catalog = script.indicatorCatalog();
});

const names = (entries: readonly { name: string }[]) => entries.map((one) => one.name).sort();
const keywords = LANGUAGE_ENTRIES.flatMap((entry) => (entry.kind === "syntax" ? entry.covers : [])).filter((name) => ["and", "or", "not", "if", "def", "return", "na", "for"].includes(name));

describe("함수 사전과 지표 언어", () => {
  it("사전 이름이 지표에서 쓸 수 있는 이름과 정확히 같다", () => {
    expect([...dictionaryNames()].sort()).toEqual([...names(catalog.available), ...keywords].sort());
    expect(keywords.sort()).toEqual(["and", "def", "for", "if", "na", "not", "or", "return"]);
  });

  it("사전 이름은 편집기에서 모두 색을 입는다", () => {
    expect(dictionaryNames().filter((name) => highlightLine(name)[0]!.kind === "plain")).toEqual([]);
  });

  it("사용자가 가린 이름은 내장 색을 입히지 않는다", () => {
    const own = definedNames("bb = close\nplot(bb)");
    expect(highlightLine("plot(bb)", own).filter((token) => token.kind !== "plain").map((token) => token.text)).toEqual(["plot"]);
    expect(highlightLine("plot(bb)").filter((token) => token.kind !== "plain").map((token) => token.text)).toEqual(["plot", "bb"]);
  });

  it("새 함수의 숫자를 끌 수 있고 소수 인수는 제 간격을 갖는다", () => {
    expect(codeNumbers("위, 가운데, 아래 = bb(close, 20, 2)").map((number) => [number.value, number.variable, number.field.type])).toEqual([[20, null, "int"], [2, null, "float"]]);
    expect(codeNumbers("plot(supertrend(10, 3))").map((number) => [number.field.type, number.field.step])).toEqual([["int", undefined], ["float", 0.1]]);
    expect(codeNumbers("plot(psar(0.02, 0.02, 0.2))").map((number) => number.field.step)).toEqual([0.01, 0.01, 0.01]);
  });

  it("쓸 수 없는 이름은 모두 이유가 있다", () => {
    expect(names(UNAVAILABLE)).toEqual(names(catalog.unavailable));
    expect(UNAVAILABLE.filter((one) => one.ko === "" || one.reason === "")).toEqual([]);
  });

  it("함수의 인수 이름과 안 쓸 때 값이 지표 언어의 모양과 같다", () => {
    for (const entry of LANGUAGE_ENTRIES.filter((one) => one.kind === "function")) {
      const signature = catalog.available.find((one) => one.name === entry.name)!.signature;
      const declared = signature.slice(signature.indexOf("(") + 1, -1).split(", ").filter(Boolean).map((part) => part.split("="));
      const written = entry.args.map((arg) => (arg.optional ? [arg.name, arg.initial] : [arg.name]));
      expect([entry.name, [...written, ...(entry.variadic ? [["…"]] : [])]]).toEqual([entry.name, declared]);
    }
  });
});

describe("함수 사전 항목", () => {
  it("모든 항목에 설명·넣을 코드·예시·비슷한 말이 있고 인수마다 설명과 처음 값이 있다", () => {
    for (const entry of ENTRIES) {
      const texts = [entry.ko, entry.description, entry.insert, entry.example, entry.synonyms.join(""), ...entry.args.flatMap((arg) => [arg.label, arg.help, arg.initial])];
      expect([entry.name, texts.filter((text) => text.trim() === "")]).toEqual([entry.name, []]);
    }
  });

  it("예시와 넣을 코드는 지표로 컴파일되고 값을 하나 이상 그린다", () => {
    const { runExample } = indicatorLanguage(script);
    const programs = ENTRIES.flatMap((entry) => (entry.kind === "recipe" || entry.name === "plot" ? [entry.insert, entry.example] : [entry.example]).map((source) => [entry.name, source] as const));
    for (const [name, source] of programs) {
      expect([name, script.analyzeIndicator(source).diagnostics]).toEqual([name, []]);
      const series = runExample(source);
      expect([name, series.length > 0 && series.every((line) => Array.from(line.values).some(Number.isFinite))]).toEqual([name, true]);
    }
  });

  it("슈퍼트렌드 예시는 내장 supertrend와 같은 선을 그린다", () => {
    const { runExample } = indicatorLanguage(script);
    const written = runExample(ENTRIES.find((entry) => entry.name === "supertrend-code")!.example);
    const builtin = runExample('plot(supertrend(), "a")');
    expect(Array.from(written[0]!.values)).toEqual(Array.from(builtin[0]!.values));
  });
});
