import { describe, expect, it } from "vitest";
import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import {
  buildBrokerMirrorRows,
  buildMarketActorTotals,
  buildMarketRecentDays,
  buildMarketTodayActorBars,
  formatMarketDayShort,
} from "./investorBrokerModel";

describe("phone-flow market investors and broker mirror model", () => {
  it("computes market actor totals from investorTotals", () => {
    const flowCard: MarketOverviewFlowCard = {
      context: { market: "kospi", phase: "regular", receivedAt: 1_764_205_200, source: "kiwoom" },
      period: "5",
      investors: {
        status: "ok",
        value: [
          { date: "2026-11-09", individualEok: BigInt(-1200), foreignEok: BigInt(1800), institutionEok: BigInt(-400) },
        ],
      },
      program: {
        status: "ok",
        value: [{ date: "2026-11-09", arbitrageEok: -100, nonArbitrageEok: 900, totalEok: 800 }],
      },
    };
    const totals = buildMarketActorTotals(flowCard);
    expect(totals.map((item) => ({ subject: item.subject, eok: item.eok, direction: item.direction }))).toEqual([
      { subject: "individual", eok: -1200, direction: "down" },
      { subject: "foreign", eok: 1800, direction: "up" },
      { subject: "institution", eok: -400, direction: "down" },
      { subject: "program", eok: 800, direction: "up" },
    ]);
  });

  it("builds today market actor bars with institution detail subjects ordered like approved layout", () => {
    const flowCard: MarketOverviewFlowCard = {
      context: { market: "kospi", phase: "regular", receivedAt: 1_764_205_200, source: "kiwoom" },
      period: "5",
      investors: {
        status: "ok",
        value: [
          { date: "2026-11-06", individualEok: BigInt(-1200), foreignEok: BigInt(1900), institutionEok: BigInt(-450) },
          {
            date: "2026-11-09",
            individualEok: BigInt(-1690),
            foreignEok: BigInt(2840),
            institutionEok: BigInt(-650),
            institutionDetailEok: {
              financialInvestment: -960,
              investmentTrust: -170,
              pensionFund: 410,
              privateFund: 220,
              insurance: 0,
              bank: 0,
              otherFinancial: -50,
              state: 0,
              otherCorporation: 0,
            },
          },
        ],
      },
      program: {
        status: "ok",
        value: [
          { date: "2026-11-06", arbitrageEok: -50, nonArbitrageEok: 450, totalEok: 400 },
          { date: "2026-11-09", arbitrageEok: -210, nonArbitrageEok: 2140, totalEok: 1930 },
        ],
      },
    };

    const today = buildMarketTodayActorBars(flowCard);
    expect(today.date).toBe("2026-11-09");
    expect(today.bars.map((bar) => ({ subject: bar.subject, label: bar.label, eok: bar.eok, direction: bar.direction }))).toEqual([
      { subject: "foreign", label: "외국인", eok: 2840, direction: "up" },
      { subject: "program", label: "프로그램", eok: 1930, direction: "up" },
      { subject: "pensionFund", label: "연기금등", eok: 410, direction: "up" },
      { subject: "privateFund", label: "사모펀드", eok: 220, direction: "up" },
      { subject: "investmentTrust", label: "투신", eok: -170, direction: "down" },
      { subject: "financialInvestment", label: "금융투자", eok: -960, direction: "down" },
      { subject: "otherFinancial", label: "기타금융", eok: -50, direction: "down" },
      { subject: "individual", label: "개인", eok: -1690, direction: "down" },
    ]);
  });

  it("falls back to institution aggregate when institutionDetailEok is absent", () => {
    const flowCard: MarketOverviewFlowCard = {
      context: { market: "kosdaq", phase: "regular", receivedAt: 1_764_205_200, source: "kiwoom" },
      period: "5",
      investors: {
        status: "ok",
        value: [
          { date: "2026-11-09", individualEok: BigInt(520), foreignEok: BigInt(-310), institutionEok: BigInt(-210) },
        ],
      },
      program: {
        status: "ok",
        value: [{ date: "2026-11-09", arbitrageEok: 10, nonArbitrageEok: -110, totalEok: -100 }],
      },
    };

    const today = buildMarketTodayActorBars(flowCard);
    expect(today.bars.map((bar) => ({ subject: bar.subject, label: bar.label, eok: bar.eok }))).toEqual([
      { subject: "foreign", label: "외국인", eok: -310 },
      { subject: "program", label: "프로그램", eok: -100 },
      { subject: "institution", label: "기관계", eok: -210 },
      { subject: "individual", label: "개인", eok: 520 },
    ]);
  });

  it("builds recent 5 market investor days newest-first with MM/DD labels", () => {
    const flowCard: MarketOverviewFlowCard = {
      context: { market: "kospi", phase: "regular", receivedAt: 1_764_205_200, source: "kiwoom" },
      period: "5",
      investors: {
        status: "ok",
        value: [
          { date: "2026-11-04", individualEok: BigInt(310), foreignEok: BigInt(-520), institutionEok: BigInt(240) },
          { date: "2026-11-09", individualEok: BigInt(-1690), foreignEok: BigInt(2840), institutionEok: BigInt(-650) },
          { date: "2026-11-05", individualEok: BigInt(-800), foreignEok: BigInt(1100), institutionEok: BigInt(-300) },
          { date: "2026-11-06", individualEok: BigInt(-1200), foreignEok: BigInt(1900), institutionEok: BigInt(-450) },
        ],
      },
      program: { status: "ok", value: [] },
    };

    expect(formatMarketDayShort("2026-11-09")).toBe("11/09");
    const rows = buildMarketRecentDays(flowCard, 5);
    expect(rows.map((row) => ({ dateLabel: row.dateLabel, foreignEok: row.foreignEok, institutionEok: row.institutionEok, individualEok: row.individualEok }))).toEqual([
      { dateLabel: "11/09", foreignEok: 2840, institutionEok: -650, individualEok: -1690 },
      { dateLabel: "11/06", foreignEok: 1900, institutionEok: -450, individualEok: -1200 },
      { dateLabel: "11/05", foreignEok: 1100, institutionEok: -300, individualEok: -800 },
      { dateLabel: "11/04", foreignEok: -520, institutionEok: 240, individualEok: 310 },
    ]);
  });

  it("builds broker mirror rows preserving verbatim broker desk names", () => {
    const snapshot: FeedBrokers = {
      t: 1_764_205_260,
      sells: [
        { code: "141", name: "삼성", qty: 600, qtyChange: 500 },
        { code: "142", name: "미래", qty: 120, qtyChange: 70 },
      ],
      buys: [
        { code: "033", name: "JP모간", qty: 620, qtyChange: 500 },
        { code: "151", name: "키움", qty: 150, qtyChange: 70 },
      ],
    };

    const mirror = buildBrokerMirrorRows(snapshot);
    expect(mirror).toHaveLength(2);
    expect(mirror[0]?.sell?.name).toBe("삼성");
    expect(mirror[0]?.buy?.name).toBe("JP모간");
    expect(mirror[0]?.buyPct).toBe(100);
    expect(mirror[0]?.sellPct).toBe(97);
    expect(buildBrokerMirrorRows(null)).toEqual([]);
  });
});
