import { describe, expect, test } from "vitest";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import { buildFlowDiagram, buildFlowParties, buildFlowTitle, type FlowParty, flowUnitEok } from "./homeFlow";

const RECEIVED_AT = Date.UTC(2026, 10, 9, 5) / 1000;

const indexCard = (foreignEok: bigint, individualEok: bigint, institutionEok: bigint): MarketOverviewIndexCard =>
  ({
    context: { market: "kospi", phase: "regular", receivedAt: RECEIVED_AT, source: "kiwoom" },
    index: { status: "failed" },
    investors: { status: "ok", value: { foreignEok, individualEok, institutionEok } },
  }) as unknown as MarketOverviewIndexCard;

const flowCard = (date: string, otherCorporation: number): MarketOverviewFlowCard =>
  ({
    investors: {
      status: "ok",
      value: [{ date, foreignEok: 10n, individualEok: 20n, institutionEok: -30n, institutionDetailEok: { otherCorporation } }],
    },
  }) as unknown as MarketOverviewFlowCard;

const party = (id: FlowParty["id"], label: string, netEok: number): FlowParty => ({ id, label, netEok });

describe("자금 흐름 주체", () => {
  test("장중 값이 있으면 장중 값을 쓰고 같은 날의 기타법인을 더한다", () => {
    const parties = buildFlowParties(indexCard(-500n, 300n, 100n), flowCard("2026-11-09", 100));
    expect(parties.map(({ id, netEok }) => [id, netEok])).toEqual([
      ["foreign", -500],
      ["individual", 300],
      ["institution", 100],
      ["otherCorporation", 100],
    ]);
  });

  test("기타법인이 다른 날 자료면 장중 값과 섞지 않는다", () => {
    const parties = buildFlowParties(indexCard(-500n, 300n, 200n), flowCard("2026-11-06", 100));
    expect(parties.map(({ id }) => id)).not.toContain("otherCorporation");
  });

  test("장중 값이 없으면 마지막 날 자료를 쓰고 둘 다 없으면 비운다", () => {
    expect(buildFlowParties(undefined, flowCard("2026-11-06", 0)).map(({ netEok }) => netEok)).toEqual([10, 20, -30]);
    expect(buildFlowParties(undefined, undefined)).toEqual([]);
  });
});

describe("자금 흐름 제목", () => {
  test("판 쪽을 먼저 쓴다", () => {
    expect(buildFlowTitle([party("foreign", "외국인", 12_480), party("individual", "개인", -15_600)])).toBe(
      "개인이 1.6조원을 팔고 외국인이 1.2조원을 샀습니다",
    );
  });

  test("같은 쪽이면 함께라고 쓰고 하나만 있으면 하나만 쓴다", () => {
    expect(buildFlowTitle([party("foreign", "외국인", 10), party("individual", "개인", 20)])).toBe("외국인과 개인이 함께 샀습니다");
    expect(buildFlowTitle([party("foreign", "외국인", -10)])).toBe("외국인이 10억원을 팔았습니다");
    expect(buildFlowTitle([party("institution", "기관", 10)])).toBeNull();
  });
});

describe("자금 흐름 그림", () => {
  const kospi = { id: "kospi", label: "코스피", parties: [party("foreign", "외국인", -4_000), party("individual", "개인", 3_000), party("institution", "기관", 1_000)] };

  test("200억 원마다 선 하나를 그리고 판 쪽과 산 쪽을 나눈다", () => {
    const diagram = buildFlowDiagram([kospi]);
    expect(diagram.unitEok).toBe(200);
    const lines = diagram.bundles.map(({ partyId, side, path }) => [partyId, side, path.split("M").length - 1]);
    expect(lines).toEqual([
      ["foreign", "sell", 20],
      ["individual", "buy", 15],
      ["institution", "buy", 5],
    ]);
    expect(diagram.captions).toHaveLength(1);
  });

  test("금액이 크면 선 하나의 단위를 올려 선 수를 묶는다", () => {
    expect(flowUnitEok([{ ...kospi, parties: [party("foreign", "외국인", -40_000)] }])).toBe(500);
  });

  test("자료가 없는 시장은 자리를 차지하지 않는다", () => {
    const empty = { id: "kosdaq", label: "코스닥", parties: [] };
    expect(buildFlowDiagram([kospi, empty])).toEqual(buildFlowDiagram([kospi]));
    expect(buildFlowDiagram([empty]).bundles).toEqual([]);
  });
});
