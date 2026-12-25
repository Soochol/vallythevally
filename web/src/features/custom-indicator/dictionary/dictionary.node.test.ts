import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import init, * as script from "../../../wasm/script/script.js";
import { dictionaryNames, ENTRIES, LANGUAGE_ENTRIES } from "./dictionary";
import { UNAVAILABLE } from "./unavailable";

const catalogSource = readFileSync(new URL("../../../../../crates/script/src/catalog.rs", import.meta.url), "utf8");
const catalog = [...catalogSource.matchAll(/entry\("(\w+)", ([SFTK]), "((?:[^"\\]|\\.)*)"/g)].map(([, name, kind, signature]) => ({ name: name!, kind: kind!, signature: signature! }));

const SERVER_ONLY = ["kospi", "kosdaq", "market_cap", "whale_net", "vi_count", "rank_top", "rank_pct", "tf"];
const blocked = catalog.filter((one) => SERVER_ONLY.includes(one.name) || (one.kind === "T" && one.name !== "param" && one.name !== "plot")).map((one) => one.name);
const usable = catalog.map((one) => one.name).filter((name) => !blocked.includes(name));

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

describe("함수 사전과 catalog.rs", () => {
  it("catalog.rs의 모든 항목을 읽는다", () => {
    expect(catalog.length).toBe(catalogSource.match(/\bentry\("/g)!.length);
  });

  it("사전 이름이 지표에서 쓸 수 있는 이름과 정확히 같다", () => {
    expect([...dictionaryNames()].sort()).toEqual([...usable].sort());
  });

  it("쓸 수 없는 이름은 모두 이유가 있다", () => {
    expect(UNAVAILABLE.map((one) => one.name).sort()).toEqual([...blocked].sort());
    expect(UNAVAILABLE.filter((one) => one.ko === "" || one.reason === "")).toEqual([]);
  });

  it("함수의 인수 이름과 안 쓸 때 값이 catalog.rs의 모양과 같다", () => {
    for (const entry of LANGUAGE_ENTRIES.filter((one) => one.kind === "function")) {
      const signature = catalog.find((one) => one.name === entry.name)!.signature;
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

  it("그림용 예시 코드는 모두 컴파일된다", () => {
    for (const entry of ENTRIES) {
      const analysis = script.analyze(`${entry.example}\nbuy(when=close > open)\n`);
      expect([entry.name, analysis.diagnostics]).toEqual([entry.name, []]);
    }
  });
});
