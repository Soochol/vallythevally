import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, test } from "vitest";
import init, * as script from "../../../wasm/script/script.js";
import { locate, periodIn } from "../codeText";
import { sameBuyPart, withBuyPart } from "../fromScreen/buyPart";
import converted from "../fromScreen/converted.fixture.json";
import { barUnitOf, literalsOf, rowLabel, rowsOf, ruleBoard, setSlot, type ConditionRow, type Part, type RuleBoard } from "./ruleSentence";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const analyzed = (source: string) => {
  const analysis = script.analyze(source);
  if (!analysis.ok) throw new Error(`${analysis.diagnostics[0]?.message}\n${source}`);
  return { analysis, located: locate(source, analysis.source) };
};

const read = (source: string): RuleBoard => {
  const { analysis, located } = analyzed(source);
  return ruleBoard(source, analysis.summary, located, barUnitOf(periodIn(located) ?? "1D", false), false);
};

const marked = (parts: Part[]) => parts.map((part) => (part.kind === "text" ? part.text : part.kind === "choice" ? `{${part.text}}` : part.slot.kind === "param" ? `[${part.text}]` : `<${part.text}>`)).join("");

const said = (row: ConditionRow) => (row.parts ? marked(row.parts) : `{ } ${row.code}`);

const buySaid = (source: string) => rowsOf(read(source).buy.items).map(said);

const PERIODS = [["1W", "주"], ["1M", "달"]] as const;

const bare = (row: ConditionRow) => said(row).replace(/[<>\[\]]/g, "");

describe.each(PERIODS)("%s 진행 중인 봉", (period, unit) => {
  const lead = `그날까지의 이번 ${unit} 봉으로 `;

  test("변환기가 낸 조건은 일봉 문장에서 단위만 바뀐 문장이거나 앞말을 둔 코드 줄이다", () => {
    const suffix = ` ${unit === "주" ? "주봉" : "월봉"}`;
    const inUnit = (daily: string) =>
      daily
        .replace(/(\d)일(?!목)/g, `$1${unit}`)
        .replace(/전일대비/g, unit === "주" ? "전주대비" : "전월대비")
        .replace(/전날 /g, `지난${unit} `)
        .replace(/날 있음/g, `${unit} 있음`)
        .replace(/(주[>\]]?)이 안/g, "$1가 안");
    const formedCases = converted.filter(({ name }) => name.endsWith(suffix));
    let spoken = 0;
    for (const { name, source } of formedCases) {
      const daily = rowsOf(read(converted.find((item) => item.name === name.slice(0, -suffix.length))!.source).buy.items);
      const formed = rowsOf(read(source).buy.items);
      if (formed.every((row) => row.parts)) {
        expect(formed.map(said), name).toEqual(daily.map((row, at) => (formed[at]!.code.startsWith("tf(") ? `${lead}${inUnit(said(row))}` : said(row))));
        expect(formed.some((row) => row.code.startsWith("tf(")), name).toBe(true);
        expect(formed.map((row) => row.mark), name).toEqual(daily.map((row) => row.mark));
        spoken += 1;
      } else {
        expect(daily.some((row) => row.parts === null), name).toBe(true);
        expect(formed.map((row) => [row.parts, row.lead, row.shown]), name).toEqual([[null, lead.trim(), "c1_tf()"]]);
      }
    }
    expect(spoken).toBeGreaterThan(formedCases.length / 2);
  });

  test("숫자를 고치면 tf 안의 그 숫자만 바뀐다", () => {
    const source = `strategy("대조", period="1D")\n\nc1 = tf("${period}", bars_since(rsi(close, 14) <= 45) < 5, current=True)\n\nbuy(when=c1)\ntime_stop(20)\n`;
    const board = read(source);
    const [row] = rowsOf(board.buy.items);
    expect(said(row!)).toBe(`${lead}최근 <5${unit}> 안에 <14${unit}> RSI가 <45> 이하인 ${unit} 있음`);
    const numbers = row!.parts!.filter((part) => part.kind === "number");
    const window = numbers[0]!;
    if (window.slot.kind !== "literal") throw new Error("literal");
    const next = setSlot(analyzed(source).located, window.slot, 8);
    expect(next.source).toBe(source.replace("< 5,", "< 8,"));
    expect([...literalsOf(board).keys()].filter((key) => key.startsWith("buy:")).every((key) => key.startsWith("buy:tf current("))).toBe(true);
  });

  test("한 번만 부르는 함수 속 숫자를 고칠 수 있고 param은 param으로 남는다", () => {
    const source = `strategy("대조", period="1D")\n\nc1_n = param(20, 5, 60, label="n")\ndef c1_tf():\n    c1_ma = sma(close, c1_n)\n    return bars_since(close > c1_ma) < 3\nc1 = tf("${period}", c1_tf(), current=True)\n\nbuy(when=c1)\ntime_stop(20)\n`;
    const [row] = rowsOf(read(source).buy.items);
    expect(said(row!)).toBe(`${lead}최근 <3${unit}> 안에 종가가 [20${unit}선]보다 높은 ${unit} 있음`);
    const window = row!.parts!.find((part) => part.kind === "number" && part.slot.kind === "literal");
    if (window?.kind !== "number" || window.slot.kind !== "literal") throw new Error("literal");
    expect(setSlot(analyzed(source).located, window.slot, 4).source).toBe(source.replace("< 3", "< 4"));
  });

  test("두 번 부르는 함수 속 숫자는 글자다", () => {
    const source = `strategy("대조", period="1D")\n\ndef hot():\n    return volume > 1000\nbuy(when=tf("${period}", hot(), current=True) and hot())\n`;
    expect(buySaid(source)).toEqual([`${lead}거래량 1,000주 넘음`, "거래량 1,000주 넘음"]);
  });

  test("tf 안의 그리고와 부정도 한 줄로 읽는다", () => {
    expect(buySaid(`buy(when=tf("${period}", close > open and volume > 0, current=True))\n`)).toEqual([`${lead}종가가 시가보다 높고 거래량이 0주를 넘음`]);
    expect(buySaid(`buy(when=not tf("${period}", close > open, current=True))\n`)).toEqual([`${lead}종가가 시가보다 높지 않음`]);
  });

  test("다른 조건 안에 든 tf와 current 없는 tf는 코드로 보인다", () => {
    const inside = `bars_since(tf("${period}", close > open, current=True)) < 3`;
    const value = `close > tf("${period}", sma(close, 5), current=True)`;
    const finished = `tf("${period}", close > open)`;
    for (const code of [inside, value, finished]) expect(buySaid(`buy(when=${code})\n`)).toEqual([`{ } ${code}`]);
  });
});

const CODE_ONLY = [
  ["나눗셈", ["    c1_gap = close / sma(close, c1_n)", "    return c1_gap > 1.05"]],
  ["if", ["    if c1_n > 3:", "        c1_base = sma(close, c1_n)", "    else:", "        c1_base = ema(close, c1_n)", "    return close > c1_base"]],
  ["for", ["    c1_total = 0", "    for c1_i in range(3):", "        c1_total += sma(close, c1_n + c1_i * 5)", "    return close > c1_total / 3"]],
] as const;

describe.each(PERIODS)("%s 문장으로 못 읽는 조건", (period, unit) => {
  const lead = `그날까지의 이번 ${unit} 봉으로`;

  test.each(CODE_ONLY)("%s: 앞말을 글자로 두고 안쪽 코드를 보이며 param은 일봉처럼 그 밖의 숫자로 고친다", (_, body) => {
    const source = ['strategy("대조", period="1D")', "", 'c1_n = param(20, 5, 60, label="n")', "def c1_tf():", ...body, `c1 = tf("${period}", c1_tf(), current=True)`, "", "buy(when=c1)", "time_stop(20)", ""].join("\n");
    const board = read(source);
    const [row] = rowsOf(board.buy.items);
    expect([row!.parts, row!.lead, row!.shown]).toEqual([null, lead, "c1_tf()"]);
    expect(rowLabel(row!)).toBe(`${lead} c1_tf()`);
    expect(board.unplaced).toEqual([0]);
  });

  test("부정은 코드 앞에 not을 둔다", () => {
    const [row] = rowsOf(read(`buy(when=not tf("${period}", close / open > 1 and close / low > 2, current=True))\n`).buy.items);
    expect([row!.lead, row!.shown]).toEqual([lead, "not (close / open > 1 and close / low > 2)"]);
  });

  test("current 없는 tf의 코드 줄에는 앞말이 없다", () => {
    const [row] = rowsOf(read(`buy(when=tf("${period}", close / open > 1))\n`).buy.items);
    expect([row!.lead, row!.shown]).toEqual([null, row!.code]);
  });
});

test("함수로 감싼 주봉 조건은 살 때 바꾸기가 함수와 param까지 함께 옮긴다", () => {
  const donor = 'strategy("대조", period="1D")\n\nc1_n = param(20, 5, 60, label="n")\ndef c1_tf():\n    c1_ma = sma(close, c1_n)\n    return close > c1_ma\nc1 = tf("1W", c1_tf(), current=True)\n\nbuy(when=c1)\ntime_stop(20)\n';
  const swapped = withBuyPart('strategy("대조", period="1D")\n\nbuy(when=close > open)\ntime_stop(5)\n', donor);
  if (!swapped.ok) throw new Error(swapped.reason);
  analyzed(swapped.source);
  expect(sameBuyPart(swapped.source, donor)).toBe(true);
  expect(sameBuyPart(donor, donor.replace('"1W"', '"1M"'))).toBe(false);
  expect(sameBuyPart(donor, donor.replace(", current=True", ""))).toBe(false);
});

test("주봉·월봉·일봉을 섞은 또는 묶음은 줄마다 제 단위로 읽는다", () => {
  const board = read('buy(when=tf("1W", close > sma(close, 5), current=True) or tf("1M", close > sma(close, 5), current=True) or close > sma(close, 5))\n');
  const [group] = board.buy.items;
  expect(group!.kind === "any" && group!.rows.map(bare)).toEqual(["그날까지의 이번 주 봉으로 5주선 위", "그날까지의 이번 달 봉으로 5달선 위", "5일선 위"]);
  expect(new Set(rowsOf(board.buy.items).map((row) => row.key)).size).toBe(3);
});
