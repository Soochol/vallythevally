import { expect, test } from "vitest";
import { type InfoKey, type InfoLine, quoteInfoItems, toggleInfoKey } from "./quoteInfo";

const known = {
  price: 70_300,
  previousClose: 70_000,
  summary: { open: 70_100, high: 71_000, low: 69_000, volume: 1_234_567, tradeValueWon: 86_790_000_000 },
  sameTimeRatio: 93.95,
  fundamentals: { upperLimit: 91_000, lowerLimit: 49_000, marketCap: 82_400_000_000, listedShares: 50_000_000, floatingShares: 37_550_000, floatingRate: 75.1, high52w: 88_000, low52w: 51_000, foreignExhaustionRate: 54.12, creditRate: 0.32 },
};
const unknown = { price: null, previousClose: null, summary: null, sameTimeRatio: null, fundamentals: null };

const PAGE_0 = ["open", "high", "low", "average", "base"] as const;
const PAGE_1 = ["upper", "lower", "cap", "float", "yearRange"] as const;
const shown = (lines: readonly InfoLine[]) => lines.map((line) => [line.item.label, line.item.value, line.item.tone]);

test("시세 쪽 칸을 바꾸면 그 칸만 다른 값이 되고 시가·고가·저가는 이름을 지킨다", () => {
  expect(shown(quoteInfoItems(0, known, new Set(PAGE_0)))).toEqual([
    ["시가", "+0.14%", "up"],
    ["고가", "+1.43%", "up"],
    ["저가", "−1.43%", "down"],
    ["평균가", "+0.43%", "up"],
    ["기준가", "70,000", null],
    ["거래량", "123만", null],
    ["동시간비", "93.95%", null],
    ["거래대금", "867억", null],
    ["회전율", "2.47%", null],
  ]);
  const before = shown(quoteInfoItems(0, known));
  const after = shown(quoteInfoItems(0, known, new Set(["high"])));
  expect(before.map(([label]) => label)).toEqual(["시가", "고가", "저가", "평균가", "기준가", "거래량", "동시간비", "거래대금", "회전율"]);
  expect(after).toEqual(before.map((row) => (row[0] === "고가" ? ["고가", "+1.43%", "up"] : row)));
});

test("종목 쪽 칸을 바꾸면 상·하한까지 남은 폭과 상장주식·유통주식·52주 최저가 된다", () => {
  const lines = quoteInfoItems(1, known, new Set(PAGE_1));
  expect(shown(lines)).toEqual([
    ["상한까지", "+29.45%", "up"],
    ["하한까지", "−30.30%", "down"],
    ["상승VI", "—", null],
    ["하락VI", "—", null],
    ["상장주식", "5,000만주", null],
    ["유통주식", "3,755만주", null],
    ["52주 최저", "51,000", "down"],
    ["외국인", "54.12%", null],
    ["신용비율", "0.32%", null],
  ]);
});

test("모르는 값으로 바꾼 칸은 대시다", () => {
  for (const [page, keys] of [[0, PAGE_0], [1, PAGE_1]] as const) {
    const lines = quoteInfoItems(page, unknown, new Set(keys));
    expect(lines.every((line) => line.kind === "item" && line.item.value === "—" && line.item.tone === null)).toBe(true);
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

test("상·하한가 묶음은 시가·고가·저가·평균가 묶음이나 다른 칸을 함께 바꾸지 않는다", () => {
  const flipped = toggleInfoKey(new Set<InfoKey>(["cap", "high"]), "upper");
  expect([...flipped].sort()).toEqual(["cap", "high", "lower", "upper"]);
});

test("KRX종가가 정해지면 기준가 자리에 나오고 누르면 기준가로 바뀐다", () => {
  const withClose = { ...known, krxClose: 70_700 };
  expect(shown(quoteInfoItems(0, withClose)).at(4)).toEqual(["KRX종가", "70,700", "up"]);
  const flipped = toggleInfoKey(new Set<InfoKey>(), "base");
  expect([...flipped]).toEqual(["base"]);
  expect(shown(quoteInfoItems(0, withClose, flipped)).at(4)).toEqual(["기준가", "70,000", null]);
  for (const input of [known, { ...known, krxClose: null }]) {
    const line = quoteInfoItems(0, input)[4]!;
    expect([line.key, line.item.label, line.item.value]).toEqual([undefined, "기준가", "70,000"]);
  }
});

test("가격으로 보는 시가·고가·저가·평균가·KRX종가는 등락률도 함께 갖고 등락률로 바꾼 칸은 갖지 않는다", () => {
  const rates = (flipped?: ReadonlySet<InfoKey>) => quoteInfoItems(0, { ...known, krxClose: 70_700 }, flipped).map((line) => line.item.rate);
  expect(rates()).toEqual(["+0.14%", "+1.43%", "−1.43%", "+0.43%", "+1.00%", undefined, undefined, undefined, undefined]);
  expect(rates(new Set(["open"]))[0]).toBeUndefined();
});
