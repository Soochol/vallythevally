import { describe, expect, test } from "vitest";
import type { MarketNetLeaderRow } from "../../api/generated/MarketNetLeaderRow";
import type { MarketNetLeaders } from "../../api/generated/MarketNetLeaders";
import type { MarketSession } from "../../lib/marketSession";
import { isNetLeadersWaiting } from "./netLeadersView";

const SAMPLE_ROW: MarketNetLeaderRow = {
  code: "005930",
  name: "삼성전자",
  netEok: 1200,
  changeRate: 1.5,
};

function makeCard(
  patch: {
    kospiNetBuy?: MarketNetLeaderRow[];
    kospiNetSell?: MarketNetLeaderRow[];
    kosdaqNetBuy?: MarketNetLeaderRow[];
    kosdaqNetSell?: MarketNetLeaderRow[];
  } = {},
): MarketNetLeaders {
  return {
    investor: "foreign",
    receivedAt: 1_797_898_020,
    source: "kiwoom",
    kospi: {
      netBuy: patch.kospiNetBuy ?? [],
      netSell: patch.kospiNetSell ?? [],
    },
    kosdaq: {
      netBuy: patch.kosdaqNetBuy ?? [],
      netSell: patch.kosdaqNetSell ?? [],
    },
  };
}

const ALL_SESSIONS: readonly MarketSession[] = [
  "preMarket",
  "openingAuction",
  "regular",
  "closingAuction",
  "nxtAfter",
  "closed",
];

describe("isNetLeadersWaiting", () => {
  test.each<MarketSession>(["regular", "closingAuction"])(
    "%s 세션에서 네 목록이 모두 비어 있으면 true를 반환한다",
    (session) => {
      expect(isNetLeadersWaiting(makeCard(), session)).toBe(true);
    },
  );

  test.each<MarketSession>(["preMarket", "openingAuction", "nxtAfter", "closed"])(
    "%s 세션에서는 네 목록이 모두 비어 있어도 false를 반환한다",
    (session) => {
      expect(isNetLeadersWaiting(makeCard(), session)).toBe(false);
    },
  );

  test.each<readonly [string, Parameters<typeof makeCard>[0]]>([
    ["kospi.netBuy", { kospiNetBuy: [SAMPLE_ROW] }],
    ["kospi.netSell", { kospiNetSell: [SAMPLE_ROW] }],
    ["kosdaq.netBuy", { kosdaqNetBuy: [SAMPLE_ROW] }],
    ["kosdaq.netSell", { kosdaqNetSell: [SAMPLE_ROW] }],
  ])("%s에 종목이 하나라도 있으면 모든 세션에서 false를 반환한다", (_label, patch) => {
    const card = makeCard(patch);
    for (const session of ALL_SESSIONS) {
      expect(isNetLeadersWaiting(card, session)).toBe(false);
    }
  });
});
