import { describe, expect, it } from "vitest";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { WatchQuote } from "../../stores/quoteBook";
import { PHONE_MAX_QUOTE_SUBSCRIPTIONS } from "../phone-ui/types";
import {
  buildAccountSummaryView,
  isPersonalEngineReachable,
  neutralAccountLabel,
  selectVisibleHoldingCodes,
  sortAccountHoldings,
} from "./meAccountModel";

const SAMPLE_BALANCE: TradingBalance = {
  accountRef: "acc-1",
  totalPurchase: 20_000_000,
  totalEvaluation: 21_500_000,
  totalProfit: 1_500_000,
  estimatedAsset: null,
  creditHoldings: [],
  holdings: [
    {
      code: "000660",
      name: "SK하이닉스",
      quantity: 50,
      sellableQuantity: 50,
      averagePrice: 200_000,
      currentPrice: 210_000,
      evaluationProfit: 500_000,
      profitRateCenti: 500,
    },
    {
      code: "005930",
      name: "삼성전자",
      quantity: 100,
      sellableQuantity: 100,
      averagePrice: 100_000,
      currentPrice: 110_000,
      evaluationProfit: 1_000_000,
      profitRateCenti: 1000,
    },
  ],
};

const SAMPLE_OPEN_ORDERS: readonly TradingOpenOrder[] = [
  {
    orderNo: "101",
    code: "005930",
    name: "삼성전자",
    side: "buy",
    quantity: 10,
    price: 70_000,
    openQuantity: 10,
    status: "open",
    orderedAt: "091000",
    originalOrderNo: null,
    venue: "krx",
    credit: false,
  },
  {
    orderNo: "102",
    code: "000660",
    name: "SK하이닉스",
    side: "sell",
    quantity: 20,
    price: 215_000,
    openQuantity: 20,
    status: "open",
    orderedAt: "101530",
    originalOrderNo: null,
    venue: "krx",
    credit: false,
  },
];

describe("meAccountModel", () => {
  it("공개 모드이거나 게이트웨이가 없거나 연결이 닫히면 개인 엔진에 닿지 않는 것으로 판정한다", () => {
    expect(
      isPersonalEngineReachable({
        publicMode: true,
        connection: { socket: "open", status: { realtime: "live", since: 0, backfilling: false } },
        hasGateway: false,
      }),
    ).toBe(false);
    expect(
      isPersonalEngineReachable({
        publicMode: false,
        connection: { socket: "open", status: { realtime: "live", since: 0, backfilling: false } },
        hasGateway: false,
      }),
    ).toBe(false);
    expect(
      isPersonalEngineReachable({
        publicMode: false,
        connection: { socket: "closed" },
        hasGateway: true,
      }),
    ).toBe(false);
    expect(
      isPersonalEngineReachable({
        publicMode: true,
        connection: { socket: "open", status: { realtime: "live", since: 0, backfilling: false } },
        hasGateway: true,
      }),
    ).toBe(false);
    expect(
      isPersonalEngineReachable({
        publicMode: false,
        connection: { socket: "open", status: { realtime: "live", since: 0, backfilling: false } },
        hasGateway: true,
      }),
    ).toBe(true);
  });

  it("계좌 라벨은 증권사 이름 없이 끝 두 자리만 중립 문구로 보인다", () => {
    expect(neutralAccountLabel("12")).toBe("계좌 ****-**12");
    expect(neutralAccountLabel(null)).toBe("계좌");
    expect(neutralAccountLabel("")).toBe("계좌");
  });

  it("실시간 체결가가 들어오면 보유 평가손익과 총 평가·오늘 손익을 갱신하고 미체결을 최신순으로 정렬한다", () => {
    const quotes = new Map<string, WatchQuote>([
      [
        "000660",
        {
          quote: {
            symbol: "000660",
            price: 214_000,
            change: 4_000,
            changeRate: 1.9,
            volume: 100_000,
            t: 1_795_741_800,
            venue: "krx",
            source: "realtime",
          },
          stale: false,
          limited: false,
        },
      ],
    ]);

    const summary = buildAccountSummaryView(SAMPLE_BALANCE, SAMPLE_OPEN_ORDERS, quotes);
    expect(summary.totalEvaluation).toBe(21_700_000);
    expect(summary.totalProfit).toBe(1_700_000);
    expect(summary.openOrders.map((order) => order.orderNo)).toEqual(["102", "101"]);

    const hynix = summary.holdings.find((row) => row.code === "000660");
    expect(hynix?.evaluationProfit).toBe(700_000);
    expect(hynix?.weightPct).toBeGreaterThan(45);

    const byProfitAsc = sortAccountHoldings(summary.holdings, { key: "profit", direction: "asc" });
    expect(byProfitAsc.map((row) => row.code)).toEqual(["000660", "005930"]);
  });

  it("보유 종목 시세 구독은 보이는 줄만 고르며 최대 24종목 상한을 넘지 않는다", () => {
    const rows = Array.from({ length: 40 }, (_, idx) => ({ code: String(100000 + idx).padStart(6, "0") }));
    const visible = new Set(["100005", "100006", "100007"]);
    expect(selectVisibleHoldingCodes(rows, visible)).toEqual(["100005", "100006", "100007"]);

    const allVisible = new Set(rows.map((row) => row.code));
    const capped = selectVisibleHoldingCodes(rows, allVisible);
    expect(capped).toHaveLength(PHONE_MAX_QUOTE_SUBSCRIPTIONS);
    expect(capped).toHaveLength(24);

    expect(selectVisibleHoldingCodes(rows, new Set())).toEqual([]);
    expect(selectVisibleHoldingCodes(rows, null)).toHaveLength(PHONE_MAX_QUOTE_SUBSCRIPTIONS);
  });
});
