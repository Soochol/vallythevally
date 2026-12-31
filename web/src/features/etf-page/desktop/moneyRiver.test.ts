import { describe, expect, test } from "vitest";
import type { EtfRiver } from "../../../api/generated/EtfRiver";
import { busiestSentence, dayFlows, flowFunds, moneyRiver, riverHeadline, sum } from "./moneyRiver";
import { layoutMoneyRiver, linksThrough, mixLayouts, RIVER_HEIGHT, seedRiverDrops } from "./riverLayout";

const EOK = 1e8;
const DATES = ["2026-12-28", "2026-12-29", "2026-12-30"];
const STOCKS = [{ code: "005930", name: "삼성전자", usualTradedWon: 1_000 * EOK }, { code: "000660", name: "SK하이닉스", usualTradedWon: null }];

const RIVER: Pick<EtfRiver, "dates" | "stocks" | "funds"> = {
  dates: DATES,
  stocks: STOCKS,
  funds: [
    { code: "091160", name: "KODEX 반도체", inCatalog: true, dailyWon: [0, 100 * EOK, 200 * EOK], holdings: [{ stock: 0, weightBps: 5000 }, { stock: 1, weightBps: 4000 }] },
    { code: "091180", name: "KODEX 자동차", inCatalog: true, dailyWon: [0, 0, -50 * EOK], holdings: [{ stock: 0, weightBps: 10_000 }] },
    { code: "360750", name: "TIGER 미국S&P500", inCatalog: false, dailyWon: [0, 0, 400 * EOK], holdings: [] },
  ],
};
const river = RIVER as EtfRiver;
const LAST_TWO = { from: 1, to: 2 };
const many = Array.from({ length: 60 }, (_, index) => ({ code: String(100000 + index), name: `반도체 ${index}`, inCatalog: true, dailyWon: [0, 0, (index % 3 === 0 ? -1 : 1) * (index + 1) * EOK], holdings: [{ stock: index % 2, weightBps: 9_000 }] }));

const wonIn = (branches: ReturnType<typeof moneyRiver>, side: "in" | "out", column: number) => Math.round(sum(branches.find((branch) => branch.side === side)!.nodes.filter((node) => node.column === column).map((node) => node.won)) / EOK);

describe("돈이 묶음과 ETF를 거쳐 종목에 닿는 셈", () => {
  test("비중대로 종목에 나누고 남는 몫은 그 밖의 종목에 두어 단마다 합이 같다", () => {
    const branches = moneyRiver(flowFunds(river, "themes", null), STOCKS, LAST_TWO);
    expect([1, 2, 3].map((column) => wonIn(branches, "in", column))).toEqual([300, 300, 300]);
    expect(branches[0]!.nodes.filter((node) => node.column === 3).map((node) => [node.name, Math.round(node.won / EOK)])).toEqual([["삼성전자", 150], ["SK하이닉스", 120], ["그 밖의 종목", 30]]);
    expect(wonIn(branches, "out", 3)).toBe(50);
  });

  test("해외 ETF는 종목 대신 자산 이름에 닿고 누를 곳이 없다", () => {
    const branches = moneyRiver(flowFunds(river, "all", "해외 주식"), STOCKS, LAST_TWO);
    expect(branches).toHaveLength(1);
    expect(branches[0]!.nodes.filter((node) => node.column >= 2).map((node) => [node.name, node.target])).toEqual([["TIGER 미국S&P500", null], ["해외 주식", null]]);
  });

  test("ETF가 많으면 큰 것만 남기고 나머지를 하나로 묶어도 합은 같다", () => {
    const branches = moneyRiver(flowFunds({ ...river, funds: many }, "themes", null), STOCKS, LAST_TWO);
    for (const side of ["in", "out"] as const) {
      const funds = branches.find((branch) => branch.side === side)!.nodes.filter((node) => node.column === 2);
      expect(funds.length).toBeLessThanOrEqual(12);
      expect(funds.filter((node) => node.rest)).toHaveLength(1);
      expect(wonIn(branches, side, 2)).toBe(wonIn(branches, side, 0));
    }
  });
});

test("문장은 가장 많이 들어온 묶음과 나간 묶음을 말하고 하나를 펼치면 ETF 이름을 말한다", () => {
  expect(riverHeadline(flowFunds(river, "themes", null), LAST_TWO, DATES, null)).toBe("12월 29일부터 12월 30일까지 들고 난 돈을 합치면 반도체에 가장 많은 300억원이 들어왔고, 자동차에서 가장 많은 50.0억원이 나갔습니다");
  expect(riverHeadline(flowFunds(river, "themes", "반도체"), { from: 2, to: 2 }, DATES, "반도체")).toBe("12월 30일에는 KODEX 반도체에 가장 많은 200억원이 들어왔습니다");
  expect(riverHeadline(flowFunds(river, "themes", null), { from: 0, to: 0 }, DATES, null)).toBeNull();
});

test("종목에는 하루 평균 ETF 돈을 평소 하루 거래대금과 견준 값이 붙는다", () => {
  const stocks = moneyRiver(flowFunds(river, "themes", null), STOCKS, LAST_TWO)[0]!.nodes.filter((node) => node.column === 3);
  expect(stocks.map((node) => node.tradedShare)).toEqual([0.075, null, null]);
});

test("가장 많이 늘어난 곳은 배수가 아니라 평소보다 더 들어온 금액으로 고른다", () => {
  const branches = moneyRiver(flowFunds(river, "themes", null), STOCKS, LAST_TWO);
  const usual = (inWon: number, outWon: number) => new Map([["in:1:반도체", { won: inWon * EOK, times: 300 / inWon, streakDays: 1 }], ["out:1:자동차", { won: outWon * EOK, times: 50 / outWon, streakDays: 1 }]]);
  expect(busiestSentence(branches, usual(100, 10), false, 2)).toBe("평소보다 가장 많이 늘어난 곳은 반도체입니다. 들어온 돈이 평소 2일의 3.0배입니다.");
  expect(busiestSentence(branches, usual(200, 40), false, 2)).toBe("평소의 두 배를 넘은 묶음은 없습니다.");
  expect(busiestSentence(branches, new Map(), false, 2)).toBeNull();
});

test("날짜 줄은 들어온 돈과 나간 돈을 따로 더한다", () => {
  expect(dayFlows(flowFunds(river, "themes", null), DATES, 2)).toEqual([{ date: "2026-12-29", inWon: 100 * EOK, outWon: 0 }, { date: "2026-12-30", inWon: 200 * EOK, outWon: 50 * EOK }]);
});

describe("물길의 자리", () => {
  const branches = moneyRiver(flowFunds({ ...river, funds: [...river.funds, ...many] }, "all", null), STOCKS, LAST_TWO);
  const layout = layoutMoneyRiver(branches, 1400);
  const nodes = [...layout.nodes.values()];

  test("같은 단의 마디는 겹치지 않고 높이 안에 든다", () => {
    for (const column of [1, 2, 3]) {
      const ordered = nodes.filter((node) => node.column === column).toSorted((a, b) => a.top - b.top);
      ordered.slice(1).forEach((node, index) => expect(node.top).toBeGreaterThanOrEqual(ordered[index]!.top + ordered[index]!.height));
      expect(ordered[0]!.top).toBeGreaterThanOrEqual(0);
      expect(ordered.at(-1)!.top + ordered.at(-1)!.height).toBeLessThanOrEqual(RIVER_HEIGHT + 0.01);
    }
  });

  test("마디로 들어온 물길의 굵기를 더하면 마디 높이와 같다", () => {
    for (const node of nodes.filter(({ column }) => column > 0)) {
      expect(sum([...layout.links.values()].filter((link) => link.to === node.id).map((link) => link.height))).toBeCloseTo(node.height, 3);
    }
  });

  test("종목을 가리키면 그 종목까지 이어진 물길만 고른다", () => {
    const stock = nodes.find((node) => node.id === "out:3:005930")!;
    const lit = [...linksThrough(layout, stock.id)].map((id) => layout.links.get(id)!);
    expect(lit.every((link) => link.side === "out")).toBe(true);
    expect(lit.filter((link) => link.column === 2).every((link) => link.to === stock.id)).toBe(true);
    expect(new Set(lit.map((link) => link.column))).toEqual(new Set([0, 1, 2]));
  });

  test("물방울은 이어진 세 물길만 따라간다", () => {
    const drops = seedRiverDrops(layout, () => 0.5);
    expect(drops.length).toBeGreaterThan(700);
    for (const { links } of drops.slice(0, 50)) {
      const [first, second, third] = links.map((id) => layout.links.get(id)!);
      expect([first!.to, second!.to]).toEqual([second!.from, third!.from]);
    }
  });

  test("바뀌는 그림은 앞 그림에서 시작해 새 그림으로 끝난다", () => {
    const after = layoutMoneyRiver(moneyRiver(flowFunds(river, "all", null), STOCKS, LAST_TWO), 1400);
    const at = (share: number) => mixLayouts(layout, after, share).nodes.get("in:0:all")!.height;
    expect(at(0)).toBeCloseTo(layout.nodes.get("in:0:all")!.height);
    expect(at(1)).toBeCloseTo(after.nodes.get("in:0:all")!.height);
  });
});
