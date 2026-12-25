import { expect, test } from "vitest";
import { moveWon } from "./moveAmounts";
import type { FundMove, MoveSide, StockMoves } from "./stockMoves";
import { layoutWall, wallColumnCount, wallGroups } from "./wallLayout";

const moves = (side: MoveSide, count: number): FundMove[] =>
  Array.from({ length: count }, (_, index) => ({ fundCode: `F${index}`, fundName: `ETF ${index}`, kind: side === "bought" ? "increased" : "decreased", strength: 1, realChange: side === "bought" ? 0.2 : -0.2, beforeBps: 100, afterBps: 120 }));

const stock = (code: string, bought: number, sold: number): StockMoves => ({ code, name: code, bought: moves("bought", bought), sold: moves("sold", sold) });

const MARKET: StockMoves[] = [
  ...Array.from({ length: 30 }, (_, index) => stock(`B${index}`, 9 - Math.floor(index / 5), 0)),
  ...Array.from({ length: 30 }, (_, index) => stock(`S${index}`, 0, 8 - Math.floor(index / 5))),
  ...Array.from({ length: 8 }, (_, index) => stock(`M${index}`, 4, 3 + (index % 3))),
];

test("왼쪽은 담은 종목, 가운데는 갈린 종목, 오른쪽은 덜어낸 종목이고 겹치지 않는다", () => {
  const groups = wallGroups(MARKET, wallColumnCount(1400));
  expect(groups.bought.every((entry) => entry.code.startsWith("B"))).toBe(true);
  expect(groups.mixed.every((entry) => entry.code.startsWith("M"))).toBe(true);
  expect(groups.sold.every((entry) => entry.code.startsWith("S"))).toBe(true);
  const codes = [...groups.bought, ...groups.mixed, ...groups.sold].map((entry) => entry.code);
  expect(new Set(codes).size).toBe(codes.length);
  expect(groups.bought[0]!.bought.length).toBeGreaterThanOrEqual(groups.bought.at(-1)!.bought.length);
  expect(groups.sold[0]!.sold.length).toBeLessThanOrEqual(groups.sold.at(-1)!.sold.length);
});

test.each([360, 780, 1024, 1656])("%ipx 폭에서 열이 겹치거나 넘치지 않고 블록이 로고와 만나지 않는다", (width) => {
  const layout = layoutWall(MARKET, width)!;
  for (const [index, column] of layout.columns.entries()) {
    const next = layout.columns[index + 1];
    expect(column.left + layout.columnWidth).toBeLessThanOrEqual((next?.left ?? width) + 0.01);
    expect(column.boughtTop).toBeGreaterThanOrEqual(0);
    expect(column.boughtTop + column.stock.bought.length * layout.blockHeight).toBeLessThan(layout.logoTop);
    expect(column.soldBottom).toBeLessThanOrEqual(layout.height);
  }
  expect(layout.blockWidth).toBeLessThan(layout.columnWidth);
});

test("담은 수와 덜어낸 수가 같은 종목은 자리가 남을 때만 가운데에 선다", () => {
  const evenlySplit = stock("E", 1, 1);
  expect(wallGroups([evenlySplit], wallColumnCount(1400)).mixed).toEqual([evenlySplit]);
  expect(wallGroups([...MARKET, evenlySplit], wallColumnCount(1400)).mixed).not.toContain(evenlySplit);
});

test("금액으로 보면 블록 높이는 금액을 따르고 순금액이 큰 종목부터 선다", () => {
  const caps = new Map([["F0", 1_000_000]]);
  const wonOf = (move: FundMove) => moveWon(move, caps) ?? 0;
  const layout = layoutWall([stock("S", 0, 1), stock("B", 1, 0)], 1200, wonOf)!;
  expect(layout.columns.map((column) => column.stock.code)).toEqual(["B", "S"]);
  const [bought, sold] = [layout.columns[0]!.bought[0]!, layout.columns[1]!.sold[0]!];
  expect(wonOf(layout.columns[0]!.stock.bought[0]!)).toBeCloseTo(2000);
  expect(wonOf(layout.columns[1]!.stock.sold[0]!)).toBeCloseTo(2000);
  expect(bought.height).toBeCloseTo(sold.height);
});

test("그릴 종목이 없거나 폭을 모르면 배치하지 않는다", () => {
  expect(layoutWall([], 1200)).toBeNull();
  expect(layoutWall(MARKET, 0)).toBeNull();
});
