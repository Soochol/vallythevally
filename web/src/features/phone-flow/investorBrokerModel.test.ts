import { describe, expect, it } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import { appendSnapshots, EMPTY_BROKER_STATE } from "../brokers/model";
import {
  buildBrokerMirrorRows,
  buildMarketActorTotals,
  buildTopInvestorBars,
  computeBrokerForeignNet,
  computeForeignConsecutiveDays,
  INVESTOR_ACTOR_COLUMNS,
  pickPrimaryTransferEstimate,
  sortInvestorDays,
} from "./investorBrokerModel";

function makeInvestorDay(day: string, patch: Partial<InvestorDay> = {}): InvestorDay {
  return {
    day,
    closeWon: 70_000,
    changeRateBp: 100,
    volume: 100_000,
    turnoverMillionWon: 7_000,
    individual: -169_000,
    foreign: 284_000,
    institution: 45_000,
    financialInvestment: -96_000,
    investmentTrust: -17_000,
    pensionFund: 41_000,
    privateFund: 22_000,
    insurance: 8_000,
    bank: 3_000,
    otherFinancial: -2_000,
    government: 1_000,
    otherCorporation: -35_000,
    domesticForeign: 500,
    ...patch,
  };
}

describe("phone-flow investors and brokers model", () => {
  it("derives all 13 investor actors and picks top 7 sorted by absolute value", () => {
    expect(INVESTOR_ACTOR_COLUMNS).toHaveLength(13);
    const day = makeInvestorDay("2026-11-09");
    const top7 = buildTopInvestorBars(day);
    expect(top7).toHaveLength(7);
    expect(top7.map((bar) => bar.key)).toEqual([
      "foreign",
      "individual",
      "financialInvestment",
      "institution",
      "pensionFund",
      "otherCorporation",
      "privateFund",
    ]);
    expect(top7[0]?.direction).toBe("up");
    expect(top7[1]?.direction).toBe("down");
  });

  it("sorts investor table rows by actor column or date", () => {
    const rows = [
      makeInvestorDay("2026-11-09", { foreign: 100 }),
      makeInvestorDay("2026-11-08", { foreign: 500 }),
      makeInvestorDay("2026-11-07", { foreign: -200 }),
    ];
    expect(sortInvestorDays(rows, { key: "foreign", direction: "desc" }).map((r) => r.day)).toEqual([
      "2026-11-08",
      "2026-11-09",
      "2026-11-07",
    ]);
    expect(sortInvestorDays(rows, { key: "day", direction: "asc" }).map((r) => r.day)).toEqual([
      "2026-11-07",
      "2026-11-08",
      "2026-11-09",
    ]);
  });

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

  it("builds mirror rows preserving verbatim broker desk names and computes foreign net and transfer estimate", () => {
    const snapshots: readonly FeedBrokers[] = [
      {
        t: 1_764_205_200,
        sells: [
          { code: "141", name: "삼성", qty: 100, qtyChange: 0 },
          { code: "142", name: "미래", qty: 50, qtyChange: 0 },
        ],
        buys: [
          { code: "033", name: "JP모간", qty: 120, qtyChange: 0 },
          { code: "151", name: "키움", qty: 80, qtyChange: 0 },
        ],
      },
      {
        t: 1_764_205_260,
        sells: [
          { code: "141", name: "삼성", qty: 600, qtyChange: 500 },
          { code: "142", name: "미래", qty: 120, qtyChange: 70 },
        ],
        buys: [
          { code: "033", name: "JP모간", qty: 620, qtyChange: 500 },
          { code: "151", name: "키움", qty: 150, qtyChange: 70 },
        ],
      },
    ];
    const bars: readonly Bar[] = [
      { t: 1_764_205_200, o: 70_000, h: 70_200, l: 69_900, c: 70_100, v: 600 },
      { t: 1_764_205_260, o: 70_100, h: 70_300, l: 70_000, c: 70_200, v: 600 },
    ];

    const state = appendSnapshots(EMPTY_BROKER_STATE, snapshots, []);
    const mirror = buildBrokerMirrorRows(state.grid.snapshots.at(-1) ?? null);
    expect(mirror).toHaveLength(2);
    expect(mirror[0]?.sell?.name).toBe("삼성");
    expect(mirror[0]?.buy?.name).toBe("JP모간");
    expect(mirror[0]?.buyPct).toBe(100);
    expect(mirror[0]?.sellPct).toBe(97);

    expect(computeBrokerForeignNet(state.grid)).toBe(620);

    const transfer = pickPrimaryTransferEstimate(state.grid.snapshots, state.grid.gapBefore, bars);
    expect(transfer).not.toBeNull();
    expect(transfer?.src).toBe("삼성");
    expect(transfer?.dst).toBe("JP모간");
  });

  it("counts leading consecutive foreign net buy or sell days", () => {
    const buyStreak = computeForeignConsecutiveDays([
      makeInvestorDay("2026-11-09", { foreign: 300 }),
      makeInvestorDay("2026-11-06", { foreign: 200 }),
      makeInvestorDay("2026-11-05", { foreign: 100 }),
      makeInvestorDay("2026-11-04", { foreign: -50 }),
    ]);
    expect(buyStreak).toEqual({ direction: "buy", days: 3 });

    const sellStreak = computeForeignConsecutiveDays([
      makeInvestorDay("2026-11-09", { foreign: -150 }),
      makeInvestorDay("2026-11-06", { foreign: -40 }),
      makeInvestorDay("2026-11-05", { foreign: 80 }),
    ]);
    expect(sellStreak).toEqual({ direction: "sell", days: 2 });

    expect(computeForeignConsecutiveDays([])).toBeNull();
  });
});
