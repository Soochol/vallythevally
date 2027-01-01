import { describe, expect, test } from "vitest";
import type { MarketNetLeaderRow } from "../../api/generated/MarketNetLeaderRow";
import type { MarketNetLeaders } from "../../api/generated/MarketNetLeaders";
import type { MarketSession } from "../../lib/marketSession";
import { emptyLeadersNote, isNetLeadersWaiting, leaderSides } from "./netLeadersView";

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
    period: "1",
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

const row = (code: string, netEok: number): MarketNetLeaderRow => ({ code, name: `종목${code}`, netEok, changeRate: 1 });
const codes = (rows: readonly { readonly code: string }[]) => rows.map((entry) => entry.code);

describe("leaderSides", () => {
  test("고른 시장에서 금액이 큰 다섯 종목만 남긴다", () => {
    const card = makeCard({ kospiNetBuy: [row("X", 999)], kosdaqNetBuy: [row("A", 10), row("B", 90), row("C", 50), row("D", 70), row("E", 40), row("F", 5)], kosdaqNetSell: [row("G", -5), row("H", -80)] });
    expect(codes(leaderSides(card, "kosdaq").bought)).toEqual(["B", "D", "C", "E", "A"]);
    expect(codes(leaderSides(card, "kosdaq").sold)).toEqual(["H", "G"]);
  });
});

test.each([
  [-10_051, "종목별 자료가 아직 없습니다"],
  [1_170, "종목별 자료가 아직 없습니다"],
  [0, "종목이 없습니다"],
  [0.4, "종목이 없습니다"],
  [null, "종목이 없습니다"],
])("목록이 비고 순매수 금액이 %s억이면 %s를 보인다", (amount, note) => {
  expect(emptyLeadersNote(amount)).toBe(note);
});

test("여러 날 목록은 장중에 비어 있어도 기다리는 상태가 아니다", () => {
  expect(isNetLeadersWaiting(makeCard(), "regular")).toBe(true);
  expect(isNetLeadersWaiting({ ...makeCard(), period: "5" }, "regular")).toBe(false);
});
