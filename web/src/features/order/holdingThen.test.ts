import { describe, expect, it } from "vitest";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { ReplayHolding } from "../../journal/replayFills";
import type { LadderFillSummary } from "../replay-fills/rowFills";
import { fillSummaryTitle, heldNowOf, type HoldingView, profitFiguresAt, quantityNowOf, sideFillSummaryText, THEN_LOADING_TITLE, THEN_UNKNOWN_TEXT, thenAveragePrice, thenCells, UNKNOWN_REASON_TEXT } from "./holdingSummary";

const known = (quantity: number, averagePrice: number): ReplayHolding => ({ kind: "known", position: { quantity, averagePrice } });
const thenView = (holding: ReplayHolding | null, price: number | null, fills: LadderFillSummary | null = null): Extract<HoldingView, { kind: "then" }> => ({ kind: "then", holding, price, fills });

describe("당시 보유 표시값", () => {
  it("수량·평단은 당시 값이고 평가손익은 (복기 현재가 − 당시 평단) × 수량이며 수수료와 세금은 없다", () => {
    const cells = thenCells(thenView(known(10, 190_100), 190_300), "won");
    expect(cells).toMatchObject({ quantity: "10주", average: "190,100", tone: "up", unknownText: null, purchaseTitle: "1,901,000원", statusTitle: undefined });
    expect(cells.profit).toEqual({ current: "+2,000원", alternate: "+0.11%" });
    expect(thenCells(thenView(known(10, 190_100), 190_300), "percent").profit.current).toBe("+0.11%");
    expect(thenCells(thenView(known(4, 190_100), 189_900), "won")).toMatchObject({ tone: "down" });
    expect(thenCells(thenView(known(4, 190_100), 189_900), "won").profit.current).toBe("−800원");
  });

  it("복기 현재가가 없으면 평가손익만 줄표이고 수량·평단은 보인다", () => {
    const cells = thenCells(thenView(known(10, 190_100), null), "won");
    expect(cells).toMatchObject({ quantity: "10주", average: "190,100", tone: undefined, purchaseTitle: "1,901,000원", statusTitle: undefined });
    expect(cells.profit).toEqual({ current: "-", alternate: "-" });
  });

  it("받는 중이면 값은 줄표이고 statusTitle에 받는 중임을 적는다", () => {
    expect(thenCells(thenView({ kind: "loading" }, 190_000), "won")).toMatchObject({ quantity: "-", average: "-", purchaseTitle: undefined, statusTitle: THEN_LOADING_TITLE, unknownText: null, profit: { current: "-" } });
  });

  it("확정할 수 없으면 값 대신 알 수 없음 문구를 보이고 statusTitle에 이유를 적으며 지금 평단가로 대신하지 않는다", () => {
    for (const reason of ["balance_failed", "history_cut", "history_failed", "quantity_mismatch"] as const) {
      const cells = thenCells(thenView({ kind: "unknown", reason }, 190_000), "won");
      expect(cells).toMatchObject({ unknownText: THEN_UNKNOWN_TEXT, purchaseTitle: undefined, statusTitle: UNKNOWN_REASON_TEXT[reason], quantity: "-", average: "-" });
    }
  });

  it("그 시각에 보유가 없거나 시각이 없으면 줄표다", () => {
    expect(thenCells(thenView({ kind: "known", position: null }, 190_000), "won")).toMatchObject({ quantity: "-", average: "-", unknownText: null, purchaseTitle: undefined, statusTitle: undefined });
    expect(thenCells(thenView(null, 190_000), "won")).toMatchObject({ quantity: "-", purchaseTitle: undefined, statusTitle: undefined });
  });

  it("평가손익률은 매입 금액이 0이면 없다", () => {
    expect(profitFiguresAt({ quantity: 0, averagePrice: 0 }, 100)).toEqual({ won: 0, rateCenti: null });
    expect(profitFiguresAt({ quantity: 3, averagePrice: 100 }, null)).toBeNull();
  });
});

describe("지금 수량", () => {
  const holding = (code: string, quantity: number): TradingHolding => ({ code, name: code, quantity, sellableQuantity: quantity, averagePrice: 1, currentPrice: 1, evaluationProfit: 0, profitRateCenti: 0 });
  const balance = (holdings: TradingHolding[], creditHoldings: TradingHolding[]): TradingBalance => ({ accountRef: "a", holdings, creditHoldings, totalPurchase: 0, totalEvaluation: 0, totalProfit: 0, estimatedAsset: null });

  it("현금과 신용 보유에서 이 종목 수량만 더하고 잔고를 못 받았으면 null이다", () => {
    expect(quantityNowOf(balance([holding("005930", 7), holding("000660", 3)], [holding("005930", 5)]), "005930")).toBe(12);
    expect(quantityNowOf(balance([holding("000660", 3)], []), "005930")).toBe(0);
    expect(quantityNowOf(null, "005930")).toBeNull();
  });

  it("잔고가 없으면 조회 실패와 계좌 닫힘은 실패, 그 밖에는 받는 중이고, 받은 잔고가 있으면 재조회가 실패해도 그 값을 쓴다", () => {
    const state = (data: TradingBalance | null, isError: boolean) => ({ data, isError, updatedAt: 5 });
    expect(heldNowOf(state(null, false), true, "005930")).toEqual({ kind: "loading" });
    expect(heldNowOf(state(null, true), true, "005930")).toEqual({ kind: "failed" });
    expect(heldNowOf(state(null, false), false, "005930")).toEqual({ kind: "failed" });
    expect(heldNowOf(state(balance([holding("005930", 7)], []), true), false, "005930")).toEqual({ kind: "held", quantity: 7, updatedAt: 5 });
  });
});

describe("평단가 점 위치", () => {
  const rowPrices = [190_400, 190_300, 190_200, 190_100, 190_000, 189_900, 189_800];

  it("190,000원 5주 매수, 190,200원 5주 추가 매수, 일부 매도, 전량 매도 순서로 점이 190,000 → 190,100 → 190,100 → 없음이다", () => {
    const steps: readonly [ReplayHolding | null, number | null][] = [
      [known(5, 190_000), 190_000],
      [known(10, 190_100), 190_100],
      [known(6, 190_100), 190_100],
      [{ kind: "known", position: null }, null],
    ];
    expect(steps.map(([holding]) => thenAveragePrice(holding, rowPrices, "stock"))).toEqual(steps.map(([, dot]) => dot));
  });

  it("평단가가 호가 단위 사이면 가장 가까운 줄에 찍힌다", () => {
    expect(thenAveragePrice(known(10, 190_130), rowPrices, "stock")).toBe(190_100);
    expect(thenAveragePrice(known(10, 190_170), rowPrices, "stock")).toBe(190_200);
  });

  it("받는 중이거나 알 수 없거나 사다리 밖이거나 시각이 없으면 점이 없고 지금 평단가로 대신하지 않는다", () => {
    expect(thenAveragePrice({ kind: "loading" }, rowPrices, "stock")).toBeNull();
    expect(thenAveragePrice({ kind: "unknown", reason: "history_cut" }, rowPrices, "stock")).toBeNull();
    expect(thenAveragePrice(known(1, 250_000), rowPrices, "stock")).toBeNull();
    expect(thenAveragePrice(null, rowPrices, "stock")).toBeNull();
  });
});

describe("당시 누적 체결 요약 문구", () => {
  it("방향별 수량과 건수를 한글 문구로 만들고 한투면 주문 시각 기준을 붙인다", () => {
    expect(sideFillSummaryText("sell", { quantity: 469, count: 9 })).toBe("매도 469주 · 9건");
    expect(sideFillSummaryText("buy", { quantity: 1_200, count: 12 })).toBe("매수 1,200주 · 12건");
    expect(fillSummaryTitle({ buy: { quantity: 0, count: 0 }, sell: { quantity: 469, count: 9 }, note: null })).toBe("당일 누적 체결 · 매도 469주 · 9건");
    expect(fillSummaryTitle({ buy: { quantity: 10, count: 2 }, sell: { quantity: 5, count: 1 }, note: "주문 시각 기준" })).toBe(
      "당일 누적 체결 · 매수 10주 · 2건 / 매도 5주 · 1건 · 주문 시각 기준",
    );
  });
});
