import { expect, test } from "vitest";
import { type InfoKey, type InfoLine, quoteInfoItems, toggleInfoKey } from "./quoteInfo";

const known = {
  price: 70_300,
  previousClose: 70_000,
  summary: { open: 70_100, high: 71_000, low: 69_000, volume: 1_234_567, tradeValueWon: 86_790_000_000 },
  sameTimeRatio: 93.95,
  fundamentals: { upperLimit: 91_000, lowerLimit: 49_000, marketCap: 82_400_000_000, listedShares: 50_000_000 },
};
const unknown = { price: null, previousClose: null, summary: null, sameTimeRatio: null, fundamentals: null };

const PAGE_0 = ["open", "high", "low", "close", "base", "volume", "value"] as const;
const PAGE_1 = ["upper", "lower", "cap"] as const;
const shown = (lines: readonly InfoLine[]) => lines.map((line) => [line.item.label, line.item.value, line.item.tone]);

test("시세 쪽 칸을 바꾸면 그 칸만 다른 이름·값이 되고 나머지는 그대로다", () => {
  expect(shown(quoteInfoItems(0, known, new Set(PAGE_0)))).toEqual([
    ["시가 등락", "+0.14%", "up"],
    ["고가 등락", "+1.43%", "up"],
    ["저가 등락", "−1.43%", "down"],
    ["종가 등락", "-", null],
    ["평균가", "70,300", "up"],
    ["동시간비", "93.95%", null],
    ["회전율", "2.47%", null],
  ]);
  const before = shown(quoteInfoItems(0, known));
  const after = shown(quoteInfoItems(0, known, new Set(["high"])));
  expect(before.map(([label]) => label)).toEqual(["시가", "고가", "저가", "KRX종가", "기준가", "거래량", "거래대금"]);
  expect(after).toEqual(before.map((row) => (row[0] === "고가" ? ["고가 등락", "+1.43%", "up"] : row)));
});

test("종목 쪽 칸을 바꾸면 상·하한까지 남은 폭과 상장주식이 된다", () => {
  const lines = quoteInfoItems(1, known, new Set(PAGE_1));
  expect(shown(lines)).toEqual([
    ["상한까지", "+29.45%", "up"],
    ["하한까지", "−30.30%", "down"],
    ["상승VI", "-", null],
    ["하락VI", "-", null],
    ["상장주식", "5,000만주", null],
  ]);
});

test("모르는 값으로 바꾼 칸은 대시다", () => {
  for (const [page, keys] of [[0, PAGE_0], [1, PAGE_1]] as const) {
    const lines = quoteInfoItems(page, unknown, new Set(keys));
    expect(lines.every((line) => line.kind === "item" && line.item.value === "-" && line.item.tone === null)).toBe(true);
    expect(lines.length).toBeGreaterThan(0);
  }
});

test("상한가나 하한가 하나만 눌러도 둘이 함께 바뀌고 다시 누르면 둘이 함께 돌아온다", () => {
  for (const pressed of ["upper", "lower"] as const) {
    const flipped = toggleInfoKey(new Set<InfoKey>(), pressed);
    expect([...flipped].sort()).toEqual(["lower", "upper"]);
    expect(shown(quoteInfoItems(1, known, flipped)).slice(0, 2)).toEqual([
      ["상한까지", "+29.45%", "up"],
      ["하한까지", "−30.30%", "down"],
    ]);
    expect(toggleInfoKey(flipped, pressed).size).toBe(0);
    expect(shown(quoteInfoItems(1, known, toggleInfoKey(flipped, pressed))).slice(0, 2)).toEqual([
      ["상한가", "91,000", "up"],
      ["하한가", "49,000", "down"],
    ]);
  }
});

test("상·하한가 묶음은 시가·고가·저가·종가 묶음이나 다른 칸을 함께 바꾸지 않는다", () => {
  const flipped = toggleInfoKey(new Set<InfoKey>(["cap", "high"]), "upper");
  expect([...flipped].sort()).toEqual(["cap", "high", "lower", "upper"]);
});

test("KRX종가는 저가 아래에 한 줄로 나오고 시가·고가·저가와 함께 등락률로 바뀐다", () => {
  const withClose = { ...known, krxClose: 70_700 };
  expect(shown(quoteInfoItems(0, withClose)).map(([label]) => label)).toEqual(["시가", "고가", "저가", "KRX종가", "기준가", "거래량", "거래대금"]);
  expect(shown(quoteInfoItems(0, withClose)).at(3)).toEqual(["KRX종가", "70,700", "up"]);
  const flipped = toggleInfoKey(new Set<InfoKey>(), "close");
  expect([...flipped].sort()).toEqual(["close", "high", "low", "open"]);
  expect(shown(quoteInfoItems(0, withClose, flipped)).slice(0, 4)).toEqual([
    ["시가 등락", "+0.14%", "up"],
    ["고가 등락", "+1.43%", "up"],
    ["저가 등락", "−1.43%", "down"],
    ["종가 등락", "+1.00%", "up"],
  ]);
});

test("KRX종가를 몰라도 칸은 대시로 남는다", () => {
  for (const input of [known, { ...known, krxClose: null }]) {
    expect(quoteInfoItems(0, input).map((line) => line.key)).toEqual(["open", "high", "low", "close", "base", "volume", "value"]);
    expect(shown(quoteInfoItems(0, input)).at(3)).toEqual(["KRX종가", "-", null]);
  }
});
