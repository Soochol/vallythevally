import { describe, expect, test } from "vitest";
import type { OrderChange } from "../api/generated/contract/OrderChange";
import type { OrderEvent } from "../api/generated/contract/OrderEvent";
import type { ReplayFill } from "./replayFills";
import { eventsOfSymbol, filledDisappearedOrders, fillsOfEvents, kstSecondOfDay, replayFillsOf, restingOrdersAt } from "./replayOrders";

const DAY_START_MS = Date.UTC(2026, 10, 29, 15, 0, 0);
const at = (hour: number, minute: number, second = 0): number => DAY_START_MS + ((hour * 60 + minute) * 60 + second) * 1000;
const second = (hour: number, minute: number, s = 0): number => (hour * 60 + minute) * 60 + s;

const event = (orderNo: string, side: OrderEvent["side"], atMs: number, change: OrderChange, symbol = "328130"): OrderEvent => ({ orderNo, symbol, side, atMs, change });

const DAY: readonly OrderEvent[] = [
  event("0000101", "buy", at(9, 10), { type: "placed", price: 50_000, quantity: 10 }),
  event("0000101", "buy", at(9, 12, 30), { type: "filled", price: 50_000, quantity: 4 }),
  event("0000201", "sell", at(9, 20), { type: "placed", price: 52_000, quantity: 5 }),
  event("0000101", "buy", at(9, 30), { type: "withdrawn", quantity: 6 }),
  event("0000301", "buy", at(9, 30), { type: "placed", price: 50_500, quantity: 6 }),
  event("0000401", "sell", at(10, 0), { type: "filled", price: 51_000, quantity: 3 }),
];

describe("restingOrdersAt", () => {
  test("주문은 주문 시각부터 걸리고 체결·취소·정정만큼 줄어든다", () => {
    expect(restingOrdersAt(DAY, second(9, 9, 59))).toEqual([]);
    expect(restingOrdersAt(DAY, second(9, 10))).toEqual([{ orderNo: "0000101", side: "buy", price: 50_000, quantity: 10 }]);
    expect(restingOrdersAt(DAY, second(9, 25))).toEqual([
      { orderNo: "0000101", side: "buy", price: 50_000, quantity: 6 },
      { orderNo: "0000201", side: "sell", price: 52_000, quantity: 5 },
    ]);
    expect(restingOrdersAt(DAY, second(9, 30))).toEqual([
      { orderNo: "0000201", side: "sell", price: 52_000, quantity: 5 },
      { orderNo: "0000301", side: "buy", price: 50_500, quantity: 6 },
    ]);
  });

  test("걸린 적 없는 주문의 체결과 걸린 수량을 넘는 취소는 주문을 만들지 않는다", () => {
    expect(restingOrdersAt(DAY, second(15, 30)).map((order) => order.orderNo)).toEqual(["0000201", "0000301"]);
    const over = [event("0000501", "buy", at(9, 0), { type: "placed", price: 1_000, quantity: 2 }), event("0000501", "buy", at(9, 1), { type: "withdrawn", quantity: 5 })];
    expect(restingOrdersAt(over, second(9, 1))).toEqual([]);
  });
});

describe("fillsOfEvents", () => {
  test("체결 변화만 한국 시각 초로 옮긴다", () => {
    expect(fillsOfEvents(DAY)).toEqual([
      { side: "buy", quantity: 4, price: 50_000, secondOfDay: second(9, 12, 30) },
      { side: "sell", quantity: 3, price: 51_000, secondOfDay: second(10, 0) },
    ]);
    expect(kstSecondOfDay(at(0, 0))).toBe(0);
    expect(kstSecondOfDay(at(23, 59, 59))).toBe(86_399);
  });
});

describe("replayFillsOf", () => {
  const dated = fillsOfEvents(DAY);
  const recorded = (buy: number, sell: number): readonly ReplayFill[] => [
    { side: "buy", quantity: buy, price: 50_000, secondOfDay: second(9, 10) },
    { side: "sell", quantity: sell, price: 51_000, secondOfDay: second(10, 0) },
  ];

  test("주문 내역의 체결이 체결 내역과 사고판 수량이 같으면 주문 내역의 시각을 쓴다", () => {
    expect(replayFillsOf(DAY, recorded(4, 3))).toEqual(dated);
    expect(replayFillsOf(DAY, null)).toEqual(dated);
  });

  test("수량이 다르거나 주문 내역에 체결이 없으면 체결 내역을 쓴다", () => {
    const short = recorded(10, 3);
    expect(replayFillsOf(DAY, short)).toBe(short);
    expect(replayFillsOf([], short)).toBe(short);
    expect(replayFillsOf(null, short)).toBe(short);
    expect(replayFillsOf(null, null)).toEqual([]);
  });
});

describe("eventsOfSymbol", () => {
  test("다른 종목의 변화는 뺀다", () => {
    const mixed = [...DAY, event("0000901", "buy", at(9, 0), { type: "placed", price: 70_000, quantity: 1 }, "005930")];
    expect(eventsOfSymbol(mixed, "328130")).toEqual(DAY);
  });
});

describe("filledDisappearedOrders", () => {
  test("걸려 있던 주문이 구간 안에서 전량 체결로 사라지면 체결 수량을 돌려준다", () => {
    const events: readonly OrderEvent[] = [
      event("001", "buy", at(9, 10, 0), { type: "placed", price: 50_000, quantity: 10 }),
      event("001", "buy", at(9, 10, 5), { type: "filled", price: 50_000, quantity: 10 }),
    ];
    expect(filledDisappearedOrders(events, second(9, 10, 4), second(9, 10, 5))).toEqual([
      { orderNo: "001", side: "buy", price: 50_000, quantity: 10 },
    ]);
    expect(filledDisappearedOrders(events, second(9, 10, 5), second(9, 10, 5))).toEqual([]);
    expect(filledDisappearedOrders(events, second(9, 10, 5), second(9, 10, 4))).toEqual([]);
  });

  test("부분 체결 뒤 남은 수량이 체결로 모두 소진되면 남은 체결 수량을 돌려준다", () => {
    const events: readonly OrderEvent[] = [
      event("001", "buy", at(9, 10, 0), { type: "placed", price: 50_000, quantity: 10 }),
      event("001", "buy", at(9, 10, 2), { type: "filled", price: 50_000, quantity: 4 }),
      event("001", "buy", at(9, 10, 5), { type: "filled", price: 50_000, quantity: 6 }),
    ];
    expect(filledDisappearedOrders(events, second(9, 10, 1), second(9, 10, 2))).toEqual([]);
    expect(filledDisappearedOrders(events, second(9, 10, 4), second(9, 10, 5))).toEqual([
      { orderNo: "001", side: "buy", price: 50_000, quantity: 6 },
    ]);
  });

  test("취소나 부분 체결 뒤 취소로 사라진 주문은 포함하지 않는다", () => {
    const events: readonly OrderEvent[] = [
      event("001", "buy", at(9, 10, 0), { type: "placed", price: 50_000, quantity: 10 }),
      event("001", "buy", at(9, 10, 2), { type: "filled", price: 50_000, quantity: 4 }),
      event("001", "buy", at(9, 10, 3), { type: "withdrawn", quantity: 6 }),
      event("002", "sell", at(9, 10, 0), { type: "placed", price: 51_000, quantity: 5 }),
      event("002", "sell", at(9, 10, 3), { type: "withdrawn", quantity: 5 }),
    ];
    expect(filledDisappearedOrders(events, second(9, 10, 1), second(9, 10, 3))).toEqual([]);
    expect(filledDisappearedOrders(events, second(9, 10, 2), second(9, 10, 3))).toEqual([]);
  });

  test("같은 가격의 여러 주문 가운데 체결로 소진된 주문만 모두 돌려준다", () => {
    const events: readonly OrderEvent[] = [
      event("001", "buy", at(9, 10, 0), { type: "placed", price: 50_000, quantity: 4 }),
      event("002", "buy", at(9, 10, 0), { type: "placed", price: 50_000, quantity: 6 }),
      event("003", "buy", at(9, 10, 1), { type: "placed", price: 50_000, quantity: 3 }),
      event("001", "buy", at(9, 10, 2), { type: "filled", price: 50_000, quantity: 4 }),
      event("002", "buy", at(9, 10, 2), { type: "filled", price: 50_000, quantity: 6 }),
      event("003", "buy", at(9, 10, 2), { type: "filled", price: 50_000, quantity: 3 }),
    ];
    expect(filledDisappearedOrders(events, second(9, 10, 0), second(9, 10, 2))).toEqual([
      { orderNo: "001", side: "buy", price: 50_000, quantity: 4 },
      { orderNo: "002", side: "buy", price: 50_000, quantity: 6 },
    ]);
  });
});
