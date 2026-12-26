import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { highlightLine } from "../../backtest-page/codeText";
import init, * as script from "../../../wasm/script/script.js";
import { indicatorLanguage } from "../indicatorLanguage";
import { dictionaryNames, ENTRIES, LANGUAGE_ENTRIES } from "./dictionary";
import { UNAVAILABLE } from "./unavailable";

let catalog: script.ScriptIndicatorCatalog;

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../wasm/script/script_bg.wasm", import.meta.url)) });
  catalog = script.indicatorCatalog();
});

const names = (entries: readonly { name: string }[]) => entries.map((one) => one.name).sort();
const keywords = LANGUAGE_ENTRIES.flatMap((entry) => (entry.kind === "syntax" ? entry.covers : [])).filter((name) => ["and", "or", "not", "if", "def", "return"].includes(name));

describe("함수 사전과 지표 언어", () => {
  it("사전 이름이 지표에서 쓸 수 있는 이름과 정확히 같다", () => {
    expect([...dictionaryNames()].sort()).toEqual([...names(catalog.available), ...keywords].sort());
    expect(keywords.sort()).toEqual(["and", "def", "if", "not", "or", "return"]);
  });

  it("사전 이름은 편집기에서 모두 색을 입는다", () => {
    expect(dictionaryNames().filter((name) => highlightLine(name)[0]!.kind === "plain")).toEqual([]);
  });

  it("쓸 수 없는 이름은 모두 이유가 있다", () => {
    expect(names(UNAVAILABLE)).toEqual(names(catalog.unavailable));
    expect(UNAVAILABLE.filter((one) => one.ko === "" || one.reason === "")).toEqual([]);
  });

  it("함수의 인수 이름과 안 쓸 때 값이 지표 언어의 모양과 같다", () => {
    for (const entry of LANGUAGE_ENTRIES.filter((one) => one.kind === "function")) {
      const signature = catalog.available.find((one) => one.name === entry.name)!.signature;
      const declared = signature.slice(signature.indexOf("(") + 1, -1).split(", ").filter(Boolean).map((part) => part.split("="));
      expect([entry.name, entry.args.map((arg) => (arg.optional ? [arg.name, arg.initial] : [arg.name]))]).toEqual([entry.name, declared]);
    }
  });
});

describe("함수 사전 항목", () => {
  it("모든 항목에 설명·쓰는 때·넣을 코드·예시·비슷한 말이 있고 인수마다 설명과 처음 값이 있다", () => {
    for (const entry of ENTRIES) {
      const texts = [entry.ko, entry.description, entry.use, entry.insert, entry.example, entry.synonyms.join(""), ...entry.args.flatMap((arg) => [arg.label, arg.help, arg.initial])];
      expect([entry.name, texts.filter((text) => text.trim() === "")]).toEqual([entry.name, []]);
    }
  });

  it("비슷한 것은 사전에 있는 이름을 가리킨다", () => {
    const names = new Set(ENTRIES.map((entry) => entry.name));
    expect(ENTRIES.flatMap((entry) => entry.related.filter((name) => !names.has(name)))).toEqual([]);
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
});
