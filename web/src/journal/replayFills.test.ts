import { describe, expect, test } from "vitest";
import type { TradingExecution } from "../api/generated/TradingExecution";
import {
  FILL_MIN_OPACITY,
  FILL_WINDOW_MIN_SECONDS,
  FILL_WINDOW_REAL_SECONDS,
  fillOpacity,
  fillsInWindow,
  fillsOfSymbol,
  fillsThrough,
  fillTotals,
  fillWindowSeconds,
  positionAfter,
  summarizeFills,
  type PositionState,
  type ReplayFill,
} from "./replayFills";

const execution = (over: Partial<TradingExecution>): TradingExecution => ({
  orderNo: "1",
  code: "005930",
  name: "삼성전자",
  side: "buy",
  quantity: 5,
  price: 190_000,
  time: "09:00:00",
  venue: "krx",
  ...over,
});

const fill = (side: "buy" | "sell", quantity: number, price: number, secondOfDay = 0): ReplayFill => ({ side, quantity, price, secondOfDay });
const flat: PositionState = { kind: "known", position: null };

describe("fillsOfSymbol", () => {
  test("다른 종목과 수량·가격이 0 이하인 줄은 버리고 시각 순으로 줄 세운다", () => {
    const fills = fillsOfSymbol(
      [
        execution({ orderNo: "3", time: "09:30:00", price: 190_200 }),
        execution({ orderNo: "1", time: "09:00:00" }),
        execution({ orderNo: "2", code: "000660", time: "09:10:00" }),
        execution({ orderNo: "4", quantity: 0, time: "09:11:00" }),
        execution({ orderNo: "5", price: 0, time: "09:12:00" }),
        execution({ orderNo: "6", quantity: -1, time: "09:13:00" }),
      ],
      "005930",
    );
    expect(fills).toEqual([fill("buy", 5, 190_000, 32_400), fill("buy", 5, 190_200, 34_200)]);
  });

  test("같은 초는 주문번호 숫자순, 그다음 매수가 먼저다", () => {
    const fills = fillsOfSymbol(
      [
        execution({ orderNo: "10", side: "buy", price: 3 }),
        execution({ orderNo: "9", side: "sell", price: 2 }),
        execution({ orderNo: "9", side: "buy", price: 1 }),
      ],
      "005930",
    );
    expect(fills.map((row) => [row.side, row.price])).toEqual([["buy", 1], ["sell", 2], ["buy", 3]]);
  });

  test("시각이 4자리나 6자리 숫자여도 초로 바꾼다", () => {
    expect(fillsOfSymbol([execution({ time: "093005" }), execution({ orderNo: "2", time: "0931" })], "005930").map((row) => row.secondOfDay)).toEqual([34_205, 34_260]);
  });
});

describe("fillsThrough", () => {
  test("그 초까지 포함한다", () => {
    const fills = [fill("buy", 1, 1, 10), fill("buy", 1, 1, 20)];
    expect(fillsThrough(fills, 10)).toHaveLength(1);
    expect(fillsThrough(fills, 9)).toHaveLength(0);
  });
});

describe("fillWindowSeconds", () => {
  test("배속별 잔상 창 길이는 최소 3초이고 높은 배속은 실제 0.9초에 맞춰 늘어난다", () => {
    expect(FILL_WINDOW_MIN_SECONDS).toBe(3);
    expect(FILL_WINDOW_REAL_SECONDS).toBe(0.9);
    expect(fillWindowSeconds(0.5)).toBe(3);
    expect(fillWindowSeconds(1)).toBe(3);
    expect(fillWindowSeconds(2)).toBe(3);
    expect(fillWindowSeconds(5)).toBe(4.5);
    expect(fillWindowSeconds(10)).toBe(9);
    expect(fillWindowSeconds(30)).toBe(27);
    expect(fillWindowSeconds(60)).toBe(54);
  });

  test("유효하지 않은 배속은 1배속 기본 창 길이를 돌려준다", () => {
    expect(fillWindowSeconds(0)).toBe(3);
    expect(fillWindowSeconds(-5)).toBe(3);
    expect(fillWindowSeconds(Number.NaN)).toBe(3);
    expect(fillWindowSeconds(Number.POSITIVE_INFINITY)).toBe(3);
  });
});

describe("fillsInWindow", () => {
  test("(t - window, t] 경계 안의 체결만 남긴다", () => {
    const fills = [
      fill("buy", 1, 100, 97),
      fill("buy", 2, 100, 98),
      fill("sell", 3, 100, 100),
      fill("sell", 4, 100, 101),
    ];
    expect(fillsInWindow(fills, 100, 3)).toEqual([
      fill("buy", 2, 100, 98),
      fill("sell", 3, 100, 100),
    ]);
    expect(fillsInWindow(fills, 103, 3)).toEqual([fill("sell", 4, 100, 101)]);
    expect(fillsInWindow(fills, 104, 3)).toEqual([]);
  });
});

describe("fillOpacity", () => {
  test("경과 0초는 1이고 창 안에서 단조 감소하며 최소 0.25 이상이다", () => {
    expect(FILL_MIN_OPACITY).toBe(0.25);
    expect(fillOpacity(0, 3)).toBe(1);
    expect(fillOpacity(1, 3)).toBe(0.75);
    expect(fillOpacity(2, 3)).toBe(0.5);
    expect(fillOpacity(3, 3)).toBe(0.25);
    expect(fillOpacity(10, 3)).toBe(0.25);
    expect(fillOpacity(-1, 3)).toBe(1);
    expect(fillOpacity(1, 0)).toBe(0.25);
  });

  test("60배속 창에서도 초마다 결정적으로 단조 감소한다", () => {
    const window = fillWindowSeconds(60);
    const values = Array.from({ length: window }, (_, age) => fillOpacity(age, window));
    expect(values[0]).toBe(1);
    for (let i = 1; i < values.length; i += 1) {
      expect(values[i]!).toBeLessThan(values[i - 1]!);
      expect(values[i]!).toBeGreaterThanOrEqual(FILL_MIN_OPACITY);
    }
    expect(fillOpacity(12, window)).toBe(fillOpacity(12, window));
  });
});

describe("summarizeFills", () => {
  test("체결이 없으면 null이고 방향별 누적 수량과 건수를 센다", () => {
    expect(summarizeFills([])).toBeNull();
    expect(summarizeFills([fill("sell", 100, 70_000, 10), fill("sell", 369, 70_100, 20)])).toEqual({
      buy: { quantity: 0, count: 0 },
      sell: { quantity: 469, count: 2 },
    });
    expect(summarizeFills([fill("buy", 5, 70_000, 10), fill("buy", 3, 70_100, 11), fill("sell", 4, 70_200, 12)])).toEqual({
      buy: { quantity: 8, count: 2 },
      sell: { quantity: 4, count: 1 },
    });
  });
});

describe("fillTotals", () => {
  test("같은 방향·가격은 수량을 더해 하나로, 다른 가격이나 방향은 따로 둔다", () => {
    expect(fillTotals([fill("buy", 5, 190_000), fill("buy", 3, 190_000), fill("sell", 2, 190_000), fill("buy", 1, 190_200)])).toEqual([
      { side: "buy", price: 190_000, quantity: 8 },
      { side: "sell", price: 190_000, quantity: 2 },
      { side: "buy", price: 190_200, quantity: 1 },
    ]);
  });
});

describe("positionAfter", () => {
  test("190,000원 5주 뒤 190,000원, 이어 190,200원 5주 뒤 190,100원, 일부 매도 뒤에도 190,100원, 모두 팔면 없음", () => {
    const first = positionAfter(flat, [fill("buy", 5, 190_000)]);
    expect(first).toEqual({ kind: "known", position: { quantity: 5, averagePrice: 190_000 } });
    const second = positionAfter(first, [fill("buy", 5, 190_200)]);
    expect(second).toEqual({ kind: "known", position: { quantity: 10, averagePrice: 190_100 } });
    const partial = positionAfter(second, [fill("sell", 4, 191_000)]);
    expect(partial).toEqual({ kind: "known", position: { quantity: 6, averagePrice: 190_100 } });
    expect(positionAfter(partial, [fill("sell", 6, 191_000)])).toEqual(flat);
  });

  test("전량 매도 뒤 다시 사면 새 가격이 평단가다", () => {
    expect(positionAfter(flat, [fill("buy", 5, 100), fill("sell", 5, 120), fill("buy", 2, 200)])).toEqual({ kind: "known", position: { quantity: 2, averagePrice: 200 } });
  });

  test("들고 있는 것보다 많이 팔면 알 수 없다", () => {
    expect(positionAfter(flat, [fill("sell", 1, 100)])).toEqual({ kind: "unknown", reason: "quantity_mismatch" });
    expect(positionAfter({ kind: "known", position: { quantity: 3, averagePrice: 100 } }, [fill("sell", 4, 100)])).toEqual({ kind: "unknown", reason: "quantity_mismatch" });
  });

  test("여는 포지션을 모르면 체결을 얹어도 모른다", () => {
    const unknown: PositionState = { kind: "unknown", reason: "history_cut" };
    expect(positionAfter(unknown, [fill("buy", 1, 100)])).toBe(unknown);
  });

  test("체결이 없으면 같은 참조를 돌려준다", () => {
    const opening: PositionState = { kind: "known", position: { quantity: 3, averagePrice: 100 } };
    expect(positionAfter(opening, [])).toBe(opening);
  });

  test("여는 포지션에 이어 사면 가진 수량과 평단가를 함께 센다", () => {
    expect(positionAfter({ kind: "known", position: { quantity: 10, averagePrice: 100 } }, [fill("buy", 10, 200)])).toEqual({ kind: "known", position: { quantity: 20, averagePrice: 150 } });
  });
});
