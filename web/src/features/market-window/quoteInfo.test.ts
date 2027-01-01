import { expect, test } from "vitest";
import { buildLadder } from "./ladder";
import { infoCardRows, type InfoLine, otherInfoPage, placeInfoItems, quoteInfoItems, toggleInfoKey } from "./quoteInfo";

const known = {
  price: 70_300,
  previousClose: 70_000,
  summary: { open: 70_100, high: 71_000, low: 69_000, volume: 1_234_567, tradeValueWon: 1_010_300_000_000 },
  sameTimeRatio: 93.95,
  fundamentals: { upperLimit: 91_000, lowerLimit: 49_000, marketCap: 82_400_000_000, listedShares: 50_000_000, floatingRate: 75.1, high52w: 88_000, low52w: 51_000, foreignExhaustionRate: 54.12, creditRate: 0.32 },
};
const PAGE_0_LABELS = ["시가", "고가", "저가", "평균가", "기준가", "거래량", "동시간비", "거래대금", "회전율"];
const PAGE_1_LABELS = ["상한가", "하한가", "상승VI", "하락VI", "시가총액", "유통비율", "52주 최고", "외국인", "신용비율"];
const none = { price: null, previousClose: null, summary: null, fundamentals: null };

const items = (lines: readonly InfoLine[]) => lines.map((line) => line.item);
const shape = (lines: readonly InfoLine[]) => lines.map((line) => line.item.label);

test("시세 쪽은 시가·고가·저가·평균가·기준가·거래량·동시간비·거래대금·회전율 순이다", () => {
  const lines = quoteInfoItems(0, known);
  expect(shape(lines)).toEqual(PAGE_0_LABELS);
  expect(items(lines).map((item) => item.value)).toEqual(["70,100", "71,000", "69,000", "818,344", "70,000", "123만", "93.95%", "1조 103억", "2.47%"]);
});

test("종목 쪽은 상한가·하한가·상승VI·하락VI·시가총액·유통비율·52주 최고·외국인·신용비율 순이다", () => {
  const lines = quoteInfoItems(1, known);
  expect(shape(lines)).toEqual(PAGE_1_LABELS);
  expect(items(lines).map((item) => item.value)).toEqual(["91,000", "49,000", "—", "—", "824억", "75.1%", "88,000", "54.12%", "0.32%"]);
});

test("시가·고가·저가·평균가와 상한가·하한가·52주 최고는 기준가 대비 색이고 나머지는 색이 없다", () => {
  expect(items(quoteInfoItems(0, known)).map((item) => item.tone)).toEqual(["up", "up", "down", "up", null, null, null, null, null]);
  expect(items(quoteInfoItems(1, known)).map((item) => item.tone)).toEqual(["up", "down", null, null, null, null, "up", null, null]);
});

test("기준가를 모르면 값은 보이되 색은 없다", () => {
  const lines = items(quoteInfoItems(0, { ...known, previousClose: null }));
  expect(lines.map((item) => item.value)).toEqual(["70,100", "71,000", "69,000", "818,344", "—", "123만", "93.95%", "1조 103억", "2.47%"]);
  expect(lines.map((item) => item.tone)).toEqual(Array(9).fill(null));
  expect(items(quoteInfoItems(1, { ...known, previousClose: null })).map((item) => item.tone)).toEqual(Array(9).fill(null));
});

test("모르는 값은 두 쪽 모두 대시다", () => {
  expect(quoteInfoItems(0, none).map((line) => line.kind)).toEqual(Array(9).fill("item"));
  expect(items(quoteInfoItems(0, none)).map((item) => item.value)).toEqual(Array(9).fill("—"));
  expect(quoteInfoItems(1, none).map((line) => line.kind)).toEqual(Array(9).fill("item"));
  expect(items(quoteInfoItems(1, none)).map((item) => item.value)).toEqual(Array(9).fill("—"));
});

test("거래대금과 시가총액은 조·억·만 순으로 줄이고 1만 미만은 원이다", () => {
  const traded = (tradeValueWon: number) => items(quoteInfoItems(0, { ...none, summary: { ...known.summary, tradeValueWon } }))[7]!.value;
  expect([2_000_000_000_000, 1_000_010_300_000_000, 82_400_000_000, 100_000_000, 52_300_000, 9_999].map(traded)).toEqual(["2조", "1,000조 103억", "824억", "1억", "5,230만", "9,999원"]);
});

test("쪽은 둘이고 다른 쪽은 시세와 종목을 오간다", () => {
  expect([otherInfoPage(0), otherInfoPage(1)]).toEqual([1, 0]);
});

const base = quoteInfoItems(0, known);

function rowsWithBidAt(...askRows: number[]) {
  const prices = askRows.map((row) => 71_500 + 100 * (11 - row));
  return buildLadder({
    asks: [{ price: 71_600, quantity: 300, change: 0 }],
    bids: [{ price: 71_500, quantity: 450, change: 0 }, ...prices.map((price) => ({ price, quantity: 10, change: 0 }))],
    lastPrice: 71_500,
    previousClose: 70_000,
    bounds: { lower: null, upper: null },
    tickRule: "stock",
  });
}

test("카드는 사다리 1~10행 자리이고 매수 잔량이 있는 첫 행 위까지만 쓴다", () => {
  expect(infoCardRows(rowsWithBidAt())).toBe(10);
  expect(infoCardRows(rowsWithBidAt(8))).toBe(7);
  expect(infoCardRows(rowsWithBidAt(1))).toBe(0);
  expect(infoCardRows(rowsWithBidAt(6, 7, 8))).toBe(5);
});

test("탭 줄을 뺀 자리에 시세 쪽이 위에서부터 들어가고 첫 행이 교차면 카드가 없다", () => {
  const placed = (...askRows: number[]) => shape(placeInfoItems(rowsWithBidAt(...askRows), base));
  expect(placed()).toEqual(PAGE_0_LABELS);
  expect(placed(6, 7, 8)).toEqual(["시가", "고가", "저가", "평균가"]);
  expect(placed(3)).toEqual(["시가"]);
  expect(placed(1)).toEqual([]);
});

test("거래량이 0이면 평균가는 대시고 시가·고가·저가·평균가 토글은 넷을 함께 바꾸며 다른 칸은 자기만 바꾼다", () => {
  const zeroVolume = quoteInfoItems(0, { ...known, summary: { ...known.summary, volume: 0 } }).find((line) => line.key === "average");
  expect(zeroVolume).toEqual({ kind: "item", key: "average", item: { label: "평균가", value: "—", tone: null } });
  const afterHigh = toggleInfoKey(new Set(), "high");
  expect([...afterHigh].sort()).toEqual(["average", "high", "low", "open"]);
  const afterBase = toggleInfoKey(afterHigh, "base");
  expect([...afterBase].sort()).toEqual(["average", "base", "high", "low", "open"]);
  const afterLow = toggleInfoKey(afterBase, "low");
  expect([...afterLow]).toEqual(["base"]);
});
