import { expect, test } from "vitest";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingFlowPage } from "../../api/generated/RankingFlowPage";
import type { RankingRow } from "../../api/generated/RankingRow";
import { startRanking } from "./rankingChoices";
import { departedLabels, flowPlot, flowStrands, flowValueText, hasRankingFlow, nearestFlow, placeX, placeY, rankingFlowOf, stretchStart, strongShare } from "./rankingFlow";

const common = { market: "all", venue: "combined", excludes: { etfEtn: true, preferred: false }, excludeManaged: false } as const;
const CELLS = 20;
const steady = (rank: number) => Array.from({ length: CELLS }, () => rank);
const since = (from: number, rank: number) => steady(rank).map((each, at) => (at < from ? 0 : each));
const until = (to: number, rank: number) => steady(rank).map((each, at) => (at <= to ? each : 0));
const page = (ranks: Readonly<Record<string, number[]>>): RankingFlowPage => ({
  date: "2026-11-09",
  startMinute: 540,
  cellMinutes: 5,
  top: 30,
  lines: Object.entries(ranks).map(([symbol, each]) => ({ symbol, name: symbol, changeRate: 1, ranks: each, values: each.map(() => 1e9) })),
});
const row = (code: string, rank: number): RankingRow => ({ rank, code, name: code, listed: true, price: 1000, changeRate: 2, figures: { kind: "tradeAmount", tradeAmount: 1e9, volume: 10, placesGained: null } });

test("짙은 선은 지금 이어지는 30위 안 구간의 처음에서 시작하고 두 칸까지 빠진 것은 잇는다", () => {
  expect(stretchStart([5, 5, 0, 0, 0, 7, 0, 35, 9])).toBe(5);
  expect(stretchStart([5, 5, 0, 0, 7])).toBe(0);
  expect(stretchStart([5, 0, 0, 0])).toBeNull();
  expect(stretchStart([31, 30])).toBe(1);
});

test("짙은 구간은 오늘의 선의 시간 폭에 맞추고 흐름이 없으면 선 전체가 짙다", () => {
  const flow = rankingFlowOf(page({ a: since(10, 3), b: until(2, 3) }))!;
  const day = { lines: new Map(), cellMinutes: 5, from: 540, to: 640 };
  expect(strongShare(flow, "a", day)).toBeCloseTo(0.5);
  expect(strongShare(flow, "b", day)).toBe(Number.POSITIVE_INFINITY);
  expect(strongShare(flow, "없는 종목", day)).toBe(Number.POSITIVE_INFINITY);
  expect(strongShare(null, "a", day)).toBe(0);
});

test("최근 1시간에 든 종목과 나간 종목을 가르고 아침부터 있던 종목은 새로 들지 않았다", () => {
  const flow = rankingFlowOf(page({ steady: steady(1), fresh: since(12, 2), early: since(4, 3), gone: until(15, 9), old: until(3, 9) }))!;
  const { current, departed } = flowStrands(flow, [row("steady", 1), row("fresh", 2), row("early", 3), row("unknown", 4), row("below", 31)]);
  expect(current.map(({ code, entered }) => [code, entered])).toEqual([["steady", false], ["fresh", true], ["early", false], ["unknown", false]]);
  expect(current.map(({ path }) => path.length)).toEqual([CELLS, CELLS, CELLS, 0]);
  expect(current[1]!.path.at(-1)).toBe(2);
  expect(departed.map(({ code }) => code)).toEqual(["gone"]);
});

test("지난 순위가 없는 종목 탓에 목록에서만 30위 밖인 종목은 밀려난 종목으로 치지 않는다", () => {
  const flow = rankingFlowOf(page({ shifted: steady(28), gone: until(15, 9) }))!;
  expect(flowStrands(flow, [row("unknown", 1), row("shifted", 31)]).departed.map(({ code }) => code)).toEqual(["gone"]);
});

test("장이 열린 첫 시간에는 처음부터 있던 종목을 새로 든 종목으로 치지 않는다", () => {
  const flow = rankingFlowOf(page({ a: [1, 1, 1], b: [0, 2, 2] }))!;
  expect(flowStrands(flow, [row("a", 1), row("b", 2)]).current.map(({ entered }) => entered)).toEqual([false, true]);
});

test("흐름 그림은 들어갈 만큼만 순위를 두고 가장 가까운 선을 고른다", () => {
  expect(flowPlot(420, 460).places).toBe(20);
  expect(flowPlot(420, 2000).places).toBe(30);
  const plot = flowPlot(420, 690);
  const flow = rankingFlowOf(page({ a: steady(1), b: steady(10) }))!;
  const { current } = flowStrands(flow, [row("a", 1), row("b", 10)]);
  expect(nearestFlow(current, plot, 5, placeY(plot, 9.6))).toBe("b");
  expect(nearestFlow(current, plot, 5, placeY(plot, 5))).toBeNull();
  expect(placeX(plot, CELLS - 1, CELLS)).toBe(plot.right);
});

test("밀려난 종목의 이름은 나간 자리 위에 겹치지 않게 놓인다", () => {
  const plot = flowPlot(420, 690);
  const flow = rankingFlowOf(page({ a: until(15, 29), b: until(16, 29) }))!;
  const labels = departedLabels(flowStrands(flow, []).departed, plot, CELLS);
  expect(labels.map(({ strand }) => strand.code)).toEqual(["b", "a"]);
  expect(labels[0]!.y - labels[1]!.y).toBeGreaterThanOrEqual(17);
});

test("지난 순위를 계산할 수 있는 조건에서만 순위 흐름을 둔다", () => {
  expect((["tradeAmount", "tradeVolume", "gainers", "losers"] as const).every((kind) => hasRankingFlow(startRanking(kind, common)))).toBe(true);
  expect(hasRankingFlow(startRanking("turnover", common))).toBe(false);
  expect(hasRankingFlow({ ...startRanking("tradeVolume", common), session: "regular" } as Ranking)).toBe(false);
  expect(hasRankingFlow({ ...startRanking("gainers", common), includeLimit: false } as Ranking)).toBe(false);
});

test("흐름의 값은 순위를 매긴 단위로 적는다", () => {
  expect(flowValueText("tradeAmount", 156_400_000_000)).toBe("1,564억");
  expect(flowValueText("gainers", 12.3)).toBe("+12.30%");
});
