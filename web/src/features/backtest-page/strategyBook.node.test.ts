import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import init, * as script from "../../wasm/script/script.js";
import { argHelpAt } from "../custom-indicator/argHelp";
import { planInsert } from "../custom-indicator/code/snippet";
import { type StrategyBook, strategyBook, strategyLine } from "./strategyBook";

const SOURCE = 'strategy("가", period="1D")\n신호 = close > open\nbuy(when=신호)';
let book: StrategyBook;
const accepts = (source: string) => script.analyze(source).ok;

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../wasm/script/script_bg.wasm", import.meta.url)) });
  book = strategyBook(script);
});

const all = () => Object.values(book.sections).flatMap((sections) => sections.flatMap((section) => section.entries));

describe("전략 함수 사전", () => {
  it("실린 것은 모두 전략 코드에 한 줄로 넣을 수 있고 설명이 있다", () => {
    const refused = all().filter((entry) => entry.name !== "buy" && !accepts(`${SOURCE}\n${strategyLine(entry)}`));
    expect(refused.map((entry) => entry.name)).toEqual([]);
    expect(all().filter((entry) => entry.description === "").map((entry) => entry.name)).toEqual([]);
  });

  it("매매 함수와 이동평균은 있고 차트에만 그리는 것은 없다", () => {
    const names = all().map((entry) => entry.name);
    expect(names).toEqual(expect.arrayContaining(["buy", "stop_loss", "sma", "rank_top", "market_cap"]));
    expect(names).not.toContain("mark");
  });

  it("함수를 넣으면 변수 한 줄이 되고 코드는 그대로 맞다", () => {
    const plan = planInsert(SOURCE, { from: SOURCE.length, to: SOURCE.length }, book.find("sma")!, accepts, strategyLine);
    expect(plan!.source).toMatch(/\n\S+ = sma\(close, \d+\)$/);
    expect(accepts(plan!.source)).toBe(true);
  });

  it("매매 함수의 괄호 안에서 그 인자를 알려 준다", () => {
    const source = `${SOURCE}\ntake_profit(20, 0.5)`;
    expect(argHelpAt(source, source.length - 1, book.find)?.slots.find((slot) => slot.active)?.label).toBe("파는 몫");
  });

  it("찾기는 전략에서 쓸 수 있는 것만 보인다", () => {
    expect(book.search("손절").entries.map((entry) => entry.name)).toContain("stop_loss");
    expect(book.search("손절")).toMatchObject({ recipes: [], unavailable: [] });
  });
});
