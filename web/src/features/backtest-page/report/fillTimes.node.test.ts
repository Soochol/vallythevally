import { readFile } from "node:fs/promises";
import { beforeAll, expect, test } from "vitest";
import init, * as script from "../../../wasm/script/script.js";
import { locate } from "../codeText";
import { fillTimesOf, retimed, takeProfitsOf, withTakeProfit, type FillAt } from "./fillTimes";

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL("../../../wasm/script/script_bg.wasm", import.meta.url)) });
});

const locatedOf = (source: string) => {
  const analysis = script.analyze(source);
  if (!analysis.ok) throw new Error(analysis.diagnostics[0]?.message);
  return locate(source, analysis.source);
};

const times = (buyAt: FillAt, bars: number, at: FillAt) => ({ buyAt, hold: { bars, at } });

const retime = (source: string, want: ReturnType<typeof times>) => retimed(locatedOf(source), want, script.analyze)?.source ?? null;

const base = (buy: string, stop: string) => `buy(when=close > open${buy})\ntime_stop(${stop})\n`;

test.each([
  ["at 넣기", base("", "3"), times("close", 3, "close"), base(', at="close"', '3, at="close"')],
  ["at 빼기", base(', at="close"', '3, at="close"'), times("open", 3, "open"), base("", "3")],
  ["at 바꾸기", base(', at="open"', '3, at="open"'), times("close", 3, "close"), base(', at="close"', '3, at="close"')],
  ["최솟값 올림", base("", '0, at="close"'), times("close", 1, "close"), base(', at="close"', '1, at="close"')],
  ["그날 종가", base("", "3"), times("open", 0, "close"), base("", '0, at="close"')],
  ["bars 이름 인수", base("", 'bars=3, at="close"'), times("open", 5, "open"), base("", "bars=5")],
  ["at이 먼저 쓰인 호출", base("", 'at="close", bars=3'), times("open", 5, "close"), base("", 'at="close", bars=5')],
])("%s", (_, before, want, after) => {
  expect(retime(before, want)).toBe(after);
});

test("여러 줄로 쓴 호출과 끝 쉼표, 주석이 붙은 줄을 지킨다", () => {
  const before = '# buy(x)\nbuy(\n    when=close > open,  # 살 조건 time_stop(9)\n)\ntime_stop(3)  # 닷새\n';
  const after = '# buy(x)\nbuy(\n    when=close > open,  # 살 조건 time_stop(9)\n    at="close",\n)\ntime_stop(3, at="close")  # 닷새\n';
  expect(retime(before, times("close", 3, "close"))).toBe(after);
  expect(retime(after, times("open", 3, "open"))).toBe(before);
});

test.each([
  ["param을 직접 쓴 경우는 기본값을 고친다", base("", "param(3, 1, 9)"), 5, base("", "param(5, 1, 9)")],
  ["param 변수는 기본값을 고친다", `n = param(3, 1, 9)\n${base("", "n")}`, 5, `n = param(5, 1, 9)\n${base("", "n")}`],
  ["범위 밖이면 인수를 숫자로 바꾼다", `n = param(3, 1, 9)\n${base("", "n")}`, 20, `n = param(3, 1, 9)\n${base("", "20")}`],
])("%s", (_, before, bars, after) => {
  expect(retime(before, times("open", bars, "open"))).toBe(after);
});

test("param 아래 끝이 새 조합의 최솟값보다 작으면 숫자로 바꾼다", () => {
  const before = `n = param(0, 0, 9)\n${base("", 'n, at="close"')}`;
  expect(retime(before, times("close", 1, "close"))).toBe(`n = param(0, 0, 9)\n${base(', at="close"', '1, at="close"')}`);
});

test("for가 있어 문장으로 못 읽는 코드도 고친다", () => {
  const before = `x = False\nfor k in range(1, 3):\n    x = x or close > shift(close, k)\nbuy(when=x)\ntime_stop(2)\n`;
  expect(retime(before, times("close", 1, "close"))).toBe(before.replace("buy(when=x)", 'buy(when=x, at="close")').replace("time_stop(2)", 'time_stop(1, at="close")'));
});

test("지금 조합을 요약 줄에서 읽는다", () => {
  const read = (source: string) => {
    const analysis = script.analyze(source);
    return analysis.ok ? fillTimesOf(analysis.summary) : null;
  };
  expect(read(base("", "7"))).toEqual(times("open", 7, "open"));
  expect(read(base(', at="close"', '2, at="close"'))).toEqual(times("close", 2, "close"));
  expect(read(base("", '0, at="close"'))).toEqual(times("open", 0, "close"));
  expect(read("buy(when=close > open)\n")).toEqual({ buyAt: "open", hold: null });
});

const profit = (source: string, pct: number) => withTakeProfit(locatedOf(source), pct, script.analyze)?.source ?? null;

test.each([
  ["없으면 넣는다", "buy(when=close > open)\n", "buy(when=close > open)\ntake_profit(3)\n"],
  ["하나면 값을 바꾼다", "buy(when=close > open)\ntake_profit(20)\n", "buy(when=close > open)\ntake_profit(3)\n"],
  ["나눠 파는 몫은 지킨다", "buy(when=close > open)\ntake_profit(pct=20, portion=0.5)\n", "buy(when=close > open)\ntake_profit(pct=3, portion=0.5)\n"],
  ["param 범위 안이면 기본값을 바꾼다", "p = param(20, 1, 50)\nbuy(when=close > open)\ntake_profit(p)\n", "p = param(3, 1, 50)\nbuy(when=close > open)\ntake_profit(p)\n"],
  ["param 범위 밖이면 숫자로 바꾼다", "p = param(20, 5, 50)\nbuy(when=close > open)\ntake_profit(p)\n", "p = param(20, 5, 50)\nbuy(when=close > open)\ntake_profit(3)\n"],
])("익절이 %s", (_, before, after) => {
  expect(profit(before, 3)).toBe(after);
});

test("나눠 익절하면 바꾸지 않는다", () => {
  const source = "buy(when=close > open)\ntake_profit(3, portion=0.5)\ntake_profit(5)\n";
  expect(profit(source, 10)).toBeNull();
  expect(takeProfitsOf(source, [])).toEqual({ count: 2, pct: null });
});

test.each([
  ["매수 조건", "n = param(5, 1, 60)\nbuy(when=close > sma(close, n))\ntime_stop(n)\n", "n = param(5, 1, 60)\nbuy(when=close > sma(close, n))\ntime_stop(1)\n"],
  ["다른 변수", "n = param(5, 1, 60)\nm = n * 2\nbuy(when=close > sma(close, m))\ntime_stop(n)\n", "n = param(5, 1, 60)\nm = n * 2\nbuy(when=close > sma(close, m))\ntime_stop(1)\n"],
])("%s에도 쓰는 param은 두고 time_stop의 숫자만 바꾼다", (_, before, after) => {
  expect(retime(before, times("open", 1, "open"))).toBe(after);
});

test("손절에도 쓰는 param은 두고 익절의 숫자만 바꾼다", () => {
  const before = "p = param(8, 1, 30)\nbuy(when=close > open)\nstop_loss(p)\ntake_profit(p)\n";
  expect(withTakeProfit(locatedOf(before), 3, script.analyze)?.source).toBe("p = param(8, 1, 30)\nbuy(when=close > open)\nstop_loss(p)\ntake_profit(3)\n");
});

test("NFD로 쓴 param 이름도 같은 이름으로 보고 기본값을 고친다", () => {
  const name = "보유".normalize("NFD");
  const source = (start: number) => `${name} = param(${start}, 1, 9)\n${base("", name)}`;
  expect(retime(source(3), times("open", 5, "open"))).toBe(source(5));
});
