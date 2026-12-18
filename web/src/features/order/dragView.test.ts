import { expect, test } from "vitest";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { departureOf, dragVerdict, type DragView, dropQuantityAt, dropText } from "./dragView";
import type { DragSource, DragTarget, PriceGroup } from "./orderRules";

const order = (orderNo: string, side: "buy" | "sell", price: number, quantity: number): TradingOpenOrder =>
  ({ orderNo, code: "005930", name: "삼성전자", side, quantity, price, openQuantity: quantity, status: "접수", orderedAt: "100000", originalOrderNo: null, venue: "krx", credit: false });

const group = (side: "buy" | "sell", price: number, quantities: number[]): PriceGroup => ({
  side, price, quantity: quantities.reduce((sum, quantity) => sum + quantity, 0), orders: quantities.map((quantity, index) => order(`000000${index + 1}`, side, price, quantity)),
});

const LISTED: DragSource = { kind: "order", order: order("0000002", "buy", 70_000, 7) };
const CHIP: DragSource = { kind: "chip", group: group("buy", 70_000, [5, 7]) };
const TOTAL: DragSource = { kind: "total", side: "buy", groups: [group("buy", 70_000, [5, 7]), group("buy", 69_900, [3])] };

const cell = (side: "buy" | "sell", price: number): DragTarget => ({ kind: "cell", side, price, rowKey: `${side}:${price}` });
const view = (source: DragSource, target: DragTarget, canModify = true): DragView => ({ source, target, canModify });

test("놓을 수 있는 칸은 modify, 사다리 위는 idle, 밖은 cancel로 판정한다", () => {
  expect(dragVerdict(view(LISTED, cell("buy", 69_800)))).toBe("modify");
  expect(dragVerdict(view(LISTED, { kind: "ladder" }))).toBe("idle");
  expect(dragVerdict(view(LISTED, { kind: "outside" }))).toBe("cancel");
});

test("아무 일도 없는 곳은 놓을 수 없는 곳으로 판정한다", () => {
  for (const target of [cell("sell", 70_300), cell("buy", 70_000), { kind: "origin" } as const]) {
    expect(dragVerdict(view(LISTED, target))).toBe("blocked");
  }
});

test("정정을 지원하지 않는 계좌는 놓을 칸을 열지 않고 blocked로 판정하며 밖의 취소만 남긴다", () => {
  expect(dragVerdict(view(LISTED, cell("buy", 69_800), false))).toBe("blocked");
  expect(dragVerdict(view(LISTED, { kind: "ladder" }, false))).toBe("idle");
  expect(dropQuantityAt(view(LISTED, cell("buy", 69_800), false), "buy", 69_800, "buy:69800")).toBeNull();
  expect(dragVerdict(view(LISTED, { kind: "outside" }, false))).toBe("cancel");
});

test("놓인 뒤 모습은 놓을 수 있는 그 칸에만 있고 걸린 수량이 있으면 합쳐질 수량을 보인다", () => {
  const dropping = view(LISTED, cell("buy", 69_800));
  expect(dropQuantityAt(dropping, "buy", 69_800, "buy:69800")).toBe(7);
  expect(dropQuantityAt(dropping, "buy", 69_900, "buy:69900")).toBeNull();
  expect(dropText(LISTED, null, 7)).toBe("+7");
  expect(dropText(LISTED, 3, 7)).toBe("3 → 10");
});

test("합계 칸을 같은 쪽 칸에 올리면 이미 그 가격인 주문은 빼고 수량을 계산한다", () => {
  expect(dropQuantityAt(view(TOTAL, cell("buy", 69_900)), "buy", 69_900, "buy:69900")).toBe(12);
  expect(dropText(TOTAL, 3, 12)).toBe("3 → 15");
  expect(dropText(TOTAL, null, 15)).toBe("15");
});

test("떠난 자리는 끄는 칩이 통째로, 주문 하나면 남을 수량으로 표시된다", () => {
  expect(departureOf(CHIP, "buy", 70_000, 12)).toBe("whole");
  expect(departureOf(CHIP, "buy", 69_900, 3)).toBeNull();
  expect(departureOf(LISTED, "buy", 70_000, 12)).toBe(5);
  expect(departureOf(LISTED, "buy", 70_000, 7)).toBe("whole");
  expect(departureOf(TOTAL, "buy", 69_900, 3)).toBe("whole");
  expect(departureOf(TOTAL, "sell", 70_100, 4)).toBeNull();
});
