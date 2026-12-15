import { expect, test } from "vitest";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { type BestQuotes, departureOf, dragPill, dragVerdict, type DragView, dropQuantityAt, dropText } from "./dragView";
import type { DragSource, DragTarget, PriceGroup } from "./orderRules";

const order = (orderNo: string, side: "buy" | "sell", price: number, quantity: number): TradingOpenOrder =>
  ({ orderNo, code: "005930", name: "삼성전자", side, quantity, price, openQuantity: quantity, status: "접수", orderedAt: "100000", originalOrderNo: null, venue: "krx", credit: false });

const group = (side: "buy" | "sell", price: number, quantities: number[]): PriceGroup => ({
  side, price, quantity: quantities.reduce((sum, quantity) => sum + quantity, 0), orders: quantities.map((quantity, index) => order(`000000${index + 1}`, side, price, quantity)),
});

const LISTED: DragSource = { kind: "order", order: order("0000002", "buy", 70_000, 7) };
const CHIP: DragSource = { kind: "chip", group: group("buy", 70_000, [5, 7]) };
const TOTAL: DragSource = { kind: "total", side: "buy", groups: [group("buy", 70_000, [5, 7]), group("buy", 69_900, [3])] };
const BEST: BestQuotes = { ask: 70_100, bid: 70_000 };

const cell = (side: "buy" | "sell", price: number): DragTarget => ({ kind: "cell", side, price, rowKey: `${side}:${price}` });
const view = (source: DragSource, target: DragTarget, canModify = true): DragView => ({ source, target, canModify });
const pill = (source: DragSource, target: DragTarget, canModify = true) => dragPill(view(source, target, canModify), BEST);

test("놓을 수 있는 칸에서는 건수와 새 가격, 끄는 수량을 알린다", () => {
  expect(pill(LISTED, cell("buy", 69_800))).toEqual({ tone: "modify", title: "1건 정정 → 69,800", detail: "매수 7주" });
  expect(pill(CHIP, cell("buy", 69_800))).toEqual({ tone: "modify", title: "2건 정정 → 69,800", detail: "매수 12주" });
});

test("매수를 매도 1호가 이상, 매도를 매수 1호가 이하로 옮기면 바로 체결될 수 있다고 알린다", () => {
  expect(pill(LISTED, cell("buy", 70_100))).toEqual({ tone: "marketable", title: "1건 정정 → 70,100", detail: "바로 체결될 수 있는 가격" });
  const selling: DragSource = { kind: "order", order: order("0000004", "sell", 70_200, 4) };
  expect(pill(selling, cell("sell", 70_000)).tone).toBe("marketable");
  expect(pill(selling, cell("sell", 70_100)).tone).toBe("modify");
});

test("아무 일도 없는 곳은 이유를 말하고 놓을 수 없는 곳으로 판정한다", () => {
  expect(pill(LISTED, cell("sell", 70_300))).toEqual({ tone: "stay", title: "매도 칸에는 놓을 수 없습니다", detail: "놓으면 아무 일도 없습니다" });
  expect(pill(LISTED, cell("buy", 70_000))).toEqual({ tone: "stay", title: "여기서 놓으면 그만둡니다", detail: null });
  expect(pill(LISTED, { kind: "origin" })).toEqual({ tone: "stay", title: "여기서 놓으면 그만둡니다", detail: null });
  for (const target of [cell("sell", 70_300), cell("buy", 70_000), { kind: "origin" } as const]) expect(dragVerdict(view(LISTED, target))).toBe("blocked");
});

test("칸 위가 아니면 끄는 것과 할 수 있는 일을 알린다", () => {
  expect(pill(LISTED, { kind: "ladder" })).toEqual({ tone: "idle", title: "매수 7주", detail: "같은 쪽 칸에 놓으면 정정 · Esc 그만두기" });
  expect(pill(TOTAL, { kind: "ladder" })).toEqual({ tone: "idle", title: "매수 3건 · 15주", detail: "같은 쪽 칸에 놓으면 모두 정정 · Esc 그만두기" });
});

test("사다리 밖은 취소할 건수와 수량을 알린다", () => {
  expect(pill(LISTED, { kind: "outside" })).toEqual({ tone: "cancel", title: "놓으면 1건 취소", detail: "매수 7주 · 70,000" });
  expect(pill(CHIP, { kind: "outside" })).toEqual({ tone: "cancel", title: "놓으면 2건 취소", detail: "매수 12주 · 70,000" });
  expect(pill(TOTAL, { kind: "outside" })).toEqual({ tone: "cancel", title: "놓으면 매수 3건 모두 취소", detail: "15주" });
});

test("정정을 지원하지 않는 계좌는 놓을 칸을 열지 않고 밖의 취소만 남긴다", () => {
  const expected = { tone: "stay", title: "이 계좌는 정정할 수 없습니다", detail: "밖에 놓으면 취소" };
  expect(pill(LISTED, cell("buy", 69_800), false)).toEqual(expected);
  expect(pill(LISTED, { kind: "ladder" }, false)).toEqual(expected);
  expect(dropQuantityAt(view(LISTED, cell("buy", 69_800), false), "buy", 69_800, "buy:69800")).toBeNull();
  expect(pill(LISTED, { kind: "outside" }, false).tone).toBe("cancel");
});

test("놓인 뒤 모습은 놓을 수 있는 그 칸에만 있고 걸린 수량이 있으면 합쳐질 수량을 보인다", () => {
  const dropping = view(LISTED, cell("buy", 69_800));
  expect(dropQuantityAt(dropping, "buy", 69_800, "buy:69800")).toBe(7);
  expect(dropQuantityAt(dropping, "buy", 69_900, "buy:69900")).toBeNull();
  expect(dropText(LISTED, null, 7)).toBe("+7");
  expect(dropText(LISTED, 3, 7)).toBe("3 → 10");
});

test("합계 칸을 같은 쪽 칸에 올리면 옮길 건수와 가격별 건수를 알리고 이미 그 가격인 주문은 뺀다", () => {
  expect(pill(TOTAL, cell("buy", 69_800))).toEqual({ tone: "modify", title: "매수 3건 모두 정정 → 69,800", detail: "15주 · 70,000 2건 · 69,900 1건" });
  expect(pill(TOTAL, cell("buy", 69_900))).toEqual({ tone: "modify", title: "매수 2건 정정 → 69,900", detail: "12주 · 1건은 이미 이 가격" });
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
