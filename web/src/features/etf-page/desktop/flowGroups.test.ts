import { expect, test } from "vitest";
import type { EtfFlowRankRow } from "../../../api/generated/EtfFlowRankRow";
import { dailyFlowGroupsOf, flowGroupNameOf, flowGroupsOf, flowHeadline, flowSegments } from "./flowGroups";

const row = (code: string, name: string, netFlowWon: number): EtfFlowRankRow => ({
  code,
  name,
  issuer: null,
  inCatalog: false,
  style: null,
  listedShares: 0,
  shareChange: 0,
  shareChangePct: 0,
  netFlowWon,
  netFlow1dWon: 0,
  netFlow5dWon: 0,
  netFlow20dWon: 0,
  flowToAumPct: 0,
  aumWon: 0,
  marketCapWon: 0,
  nav: 0,
  closePrice: 0,
  premiumBps: 0,
  streakDays: 0,
  sparklineFlow: [],
});

test.each([
  ["KODEX 200선물인버스2X", "인버스"],
  ["KODEX 레버리지", "레버리지"],
  ["KODEX CD금리액티브(합성)", "머니마켓과 단기채"],
  ["TIGER 국고채30년스트립액티브", "채권"],
  ["ACE KRX금현물", "금과 원자재"],
  ["TIGER 미국배당다우존스", "해외 주식"],
  ["PLUS 고배당주", "배당과 커버드콜"],
  ["KODEX 200", "국내 지수"],
  ["TIGER 200 IT", "국내 업종과 테마"],
  ["KODEX 반도체", "국내 업종과 테마"],
])("%s는 %s 갈래다", (name, group) => {
  expect(flowGroupNameOf(name)).toBe(group);
});

const GROUPS = flowGroupsOf([row("1", "KODEX 200", -50e8), row("2", "TIGER 200", 10e8), row("3", "KODEX 머니마켓액티브", 300e8), row("4", "TIGER 코스피", -90e8)]);

test("갈래마다 들어온 돈과 나간 돈을 더하고 순유입이 큰 갈래를 앞에 둔다", () => {
  expect(GROUPS.map((group) => [group.name, group.inflowWon, group.outflowWon, group.netWon])).toEqual([
    ["머니마켓과 단기채", 300e8, 0, 300e8],
    ["국내 지수", 10e8, 140e8, -130e8],
  ]);
  expect(GROUPS[1]!.outflows.map((fund) => fund.code)).toEqual(["4", "1"]);
});

test("머리 문장은 돈이 빠진 갈래와 들어온 갈래를 말하고 한쪽만 있으면 그쪽만 말한다", () => {
  expect(flowHeadline(GROUPS, 5)).toBe("5일 사이 국내 지수에서 130억원이 빠지고 머니마켓과 단기채에 300억원이 들어왔습니다");
  expect(flowHeadline(GROUPS.slice(0, 1), 1)).toBe("하루 사이 머니마켓과 단기채에 300억원이 들어왔습니다");
  expect(flowHeadline(GROUPS.slice(1), 20)).toBe("20일 사이 국내 지수에서 130억원이 빠졌습니다");
  expect(flowHeadline([], 5)).toBeNull();
});

test("날마다 보는 자금은 늦게 상장한 ETF도 끝 날짜에 맞추고 뒤 5일을 더한다", () => {
  const rows = [
    { ...row("1", "KODEX 200", 0), sparklineFlow: [100, 1, 1, 1, 1, 1] },
    { ...row("2", "TIGER 200", 0), sparklineFlow: [10] },
    { ...row("3", "KODEX 머니마켓액티브", 0), sparklineFlow: [0, 0, 0, 0, 0, 0] },
  ];
  expect(dailyFlowGroupsOf(rows, 6)).toEqual([{ name: "국내 지수", days: [100, 1, 1, 1, 1, 11], netWon: 15 }]);
});

test("좁아서 그릴 수 없는 ETF는 그 밖으로 모으고 합은 그대로다", () => {
  const { shown, restWon, restWidth } = flowSegments([row("1", "가", 100), row("2", "나", -10), row("3", "다", 5)], 1);
  expect(shown.map((segment) => [segment.row.code, segment.width])).toEqual([["1", 100]]);
  expect(restWon).toBe(15);
  expect(restWidth).toBe(15);
});
