import { expect, test } from "vitest";
import type { TradingHolding } from "../../api/generated/TradingHolding";
import type { AccountView } from "./accounts";
import { foldHoldings, priceHolding, totalsOf } from "./fold";

const holding = (code: string, quantity: number, averagePrice: number, currentPrice: number): TradingHolding => ({ code, name: code === "005930" ? "삼성전자" : "SK하이닉스", quantity, sellableQuantity: quantity, averagePrice, currentPrice, evaluationProfit: (currentPrice - averagePrice) * quantity, profitRateCenti: null });

const view = (ref: string, holdings: TradingHolding[], over: Partial<AccountView> = {}): AccountView => ({
  ref,
  target: { broker: "kiwoom", brokerAccount: ref.split(":")[1]! },
  keyId: ref,
  alias: ref,
  tail: null,
  broker: "kiwoom",
  brokerTag: null,
  appOnly: false,
  balance: { accountRef: ref, holdings, creditHoldings: [], totalPurchase: 0, totalEvaluation: holdings.reduce((sum, item) => sum + item.currentPrice * item.quantity, 0), totalProfit: holdings.reduce((sum, item) => sum + item.evaluationProfit, 0), estimatedAsset: null },
  deposit: 1_000_000,
  fetchedAt: 1,
  failed: false,
  unsupported: false,
  ...over,
});

test("같은 종목을 여러 계좌가 가지면 한 줄로 합치고 평균단가는 수량으로 가중한다", () => {
  const rows = foldHoldings([view("kiwoom:1", [holding("005930", 10, 70_000, 71_000)]), view("kiwoom:2", [holding("005930", 30, 74_000, 71_000), holding("000660", 5, 100_000, 120_000)])]);
  expect(rows.map((row) => [row.code, row.quantity, row.averagePrice, row.owners.map((owner) => [owner.ref, owner.quantity])])).toEqual([
    ["005930", 40, 73_000, [["kiwoom:1", 10], ["kiwoom:2", 30]]],
    ["000660", 5, 100_000, [["kiwoom:2", 5]]],
  ]);
});

test("현재가는 공용 시세 값이 있으면 그것을, 없으면 보유 응답의 값을 쓴다", () => {
  const [row] = foldHoldings([view("kiwoom:1", [holding("005930", 10, 70_000, 71_000)]), view("kiwoom:2", [holding("005930", 30, 74_000, 71_500)])]);
  expect(priceHolding(row!, null)).toEqual({ currentPrice: 71_500, evaluation: 2_860_000, profit: 2_860_000 - 2_920_000, profitRateCenti: Math.round(((2_860_000 - 2_920_000) * 10_000) / 2_920_000) });
  expect(priceHolding(row!, 73_000).currentPrice).toBe(73_000);
  expect(priceHolding(row!, 73_000).evaluation).toBe(2_920_000);
  expect(priceHolding(row!, 0).currentPrice).toBe(71_500);
});

test("앱 전용 계좌의 보유도 값을 받았으면 접히고 소유 표시가 남는다", () => {
  const rows = foldHoldings([view("kiwoom:1", [holding("005930", 10, 70_000, 71_000)]), view("kis:2", [holding("005930", 5, 70_000, 71_000)], { appOnly: true, broker: "kis" })]);
  expect(rows[0]!.quantity).toBe(15);
  expect(rows[0]!.owners.map((owner) => [owner.ref, owner.appOnly])).toEqual([["kiwoom:1", false], ["kis:2", true]]);
});

test("값이 없는 계좌는 접기와 합계에서 빠지고 평가 큰 순으로 정렬한다", () => {
  const empty = view("kis:3", [], { balance: null, deposit: null });
  const rows = foldHoldings([view("kiwoom:1", [holding("005930", 1, 70_000, 71_000), holding("000660", 100, 100_000, 120_000)]), empty]);
  expect(rows.map((row) => row.code)).toEqual(["000660", "005930"]);
  expect(totalsOf([view("kiwoom:1", [holding("005930", 1, 70_000, 71_000)]), empty])).toEqual({ evaluation: 71_000, profit: 1_000, deposit: 1_000_000, counted: 1 });
});
