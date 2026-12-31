import { describe, expect, test } from "vitest";
import type { FinancialMetric } from "../../api/generated/FinancialMetric";
import type { FinancialsPage } from "../../api/generated/FinancialsPage";
import type { StockStoryEvent } from "../../api/generated/StockStoryEvent";
import type { StockStorySource } from "../../api/generated/StockStorySource";
import { cumulativeNet, type DayClose, daysInRange, eventMarks, investorHeadline, peerHeadline, plainLead, profitHeadline, quarterProfits, rateOverDays, showsEvents, storyDirection, storyMarks, themePeers, yearBands, yearProfits } from "./stockPageModel";

const day = (date: string, close = 100): DayClose => ({ date, close, volume: 1 });
const event = (date: string, sources: string[] = ["N1"]): StockStoryEvent => ({ date, text: date, direction: "up", sources });

const REPORTS = ["11013", "11012", "11014", "11011"];
function financials(points: readonly (readonly [number, number, number | null])[], metric: FinancialMetric = "operating_income"): FinancialsPage {
  return {
    series: [{ metric, points: points.map(([businessYear, quarter, value]) => ({ businessYear, reportCode: REPORTS[quarter - 1]!, status: value === null ? "not_calculable" : "available", value })) }],
  } as unknown as FinancialsPage;
}

describe("주가와 사건", () => {
  test("유형으로 방향을 정하고 모르는 유형은 회색이다", () => {
    expect(["숫자가 받쳐 주는 상승", "이익은 느는데 외면받음", "방향을 찾는 중", "새 유형"].map(storyDirection)).toEqual(["up", "down", "flat", "flat"]);
  });

  test("기간은 마지막 날부터 달로 센다", () => {
    const days = [day("2026-08-08"), day("2026-08-10"), day("2026-11-09")];
    expect(daysInRange(days, "3m").map(({ date }) => date)).toEqual(["2026-08-10", "2026-11-09"]);
    expect(daysInRange([], "5y")).toEqual([]);
  });

  test("사건은 1년까지만 보인다", () => {
    expect((["3m", "6m", "1y", "2y", "3y", "5y"] as const).filter(showsEvents)).toEqual(["3m", "6m", "1y"]);
  });

  test("쉬는 날의 사건은 다음 거래일에 모으고 기간 밖은 뺀다", () => {
    const days = [day("2026-11-05"), day("2026-11-06"), day("2026-11-09")];
    const marks = eventMarks(days, [event("2026-11-04"), event("2026-11-07"), event("2026-11-09"), event("2026-11-10")]);
    expect(marks.map(({ index, events }) => [index, events.map(({ date }) => date)])).toEqual([[2, ["2026-11-07", "2026-11-09"]]]);
  });

  test("고른 점은 출처가 같은 사건과 기사가 나온 날만 또렷하고 사건이 없는 날에는 기사 점을 더한다", () => {
    const article = (id: string, date: string): StockStorySource => ({ id, kind: "article", label: id, date, press: "합성일보", article: null });
    const days = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09"].map((date) => day(date));
    const happened = [event("2026-11-02", ["N1"]), event("2026-11-03", ["N8"]), event("2026-11-04", ["N9"])];
    const point = { title: "", text: "", status: "", sources: ["N1", "N2", "N3", "N4", "N5"] };
    const sources = [article("N1", "2026-11-02"), article("N2", "2026-11-03"), article("N3", "2026-11-07"), article("N4", "2026-11-10"), article("N5", "2026-10-01")];
    const shown = storyMarks(days, happened, { point, sources }).map(({ index, events, articles, lit }) => [index, events.length, articles.map(({ id }) => id), lit]);
    expect(shown).toEqual([[0, 1, [], true], [1, 1, ["N2"], true], [2, 1, [], false], [5, 0, ["N3", "N4"], true]]);
    expect(storyMarks(days, happened, null).map(({ index, lit }) => [index, lit])).toEqual([[0, true], [1, true], [2, true]]);
  });
});

describe("실적", () => {
  test("올해 영업이익은 이어진 분기만 더하고 몇 분기까지인지 남긴다", () => {
    const annual = financials([[2025, 4, 40]]);
    const { byYear, partial } = yearProfits(annual, financials([[2025, 4, 9], [2026, 1, 10], [2026, 2, 20]]));
    expect([...byYear]).toEqual([[2025, 40], [2026, 30]]);
    expect(partial).toEqual({ year: 2026, quarter: 2 });
    expect([...yearProfits(annual, financials([[2026, 2, 20]])).byYear]).toEqual([[2025, 40]]);
  });

  test("값이 없는 분기는 빼고 오래된 것부터 놓는다", () => {
    expect(quarterProfits(financials([[2026, 1, 3], [2025, 4, 2], [2026, 2, null]])).map(({ year, quarter }) => [year, quarter])).toEqual([[2025, 4], [2026, 1]]);
  });

  test("한 문장은 1년 전 같은 분기와 견준다", () => {
    const quarters = quarterProfits(financials([[2025, 3, 80e8], [2026, 3, 72e8]]));
    expect(profitHeadline(quarters)).toBe("3분기 영업이익은 72.0억으로 1년 전 80.0억보다 적습니다");
    expect(profitHeadline(quarters.slice(1))).toBe("3분기 영업이익은 72.0억입니다");
    expect(profitHeadline([])).toBeNull();
  });

  test("해마다 구간을 나누고 며칠뿐인 해는 뺀다", () => {
    const days = [day("2025-12-30"), ...Array.from({ length: 25 }, (_, index) => day(`2026-01-${String(index + 1).padStart(2, "0")}`))];
    expect(yearBands(days, new Map([[2026, 5]]))).toEqual([{ year: 2026, from: 1, to: 25, profit: 5 }]);
  });

  test("이야기가 없으면 확인한 숫자만 말한다", () => {
    const range = { low: 50, high: 150, spot: 0.25, story: "" };
    expect(plainLead(range, [])).toBe("현재가는 52주 범위의 아래에서 25% 자리에 있습니다.");
    expect(plainLead(null, [])).toBe("");
  });
});

describe("수급과 테마", () => {
  test("순매수는 날짜순으로 쌓는다", () => {
    const net = (date: string, foreign: number) => ({ day: date, foreign, institution: 1, individual: -foreign });
    expect(cumulativeNet([net("2026-11-09", 5), net("2026-11-06", -2)])).toEqual([
      { day: "2026-11-06", foreign: -2, institution: 1, individual: 2 },
      { day: "2026-11-09", foreign: 3, institution: 2, individual: -3 },
    ]);
  });

  test("가장 많이 산 쪽과 판 쪽을 말하고 한쪽뿐이면 그쪽만 말한다", () => {
    const say = (institution: number, foreign: number, individual: number) => investorHeadline({ day: "2026-11-09", institution, foreign, individual }, (amount) => `${amount}억`);
    expect(say(5, 1, -6)).toBe("기관이 5억을 사고 개인이 6억을 팔았습니다");
    expect(say(-5, -1, -2)).toBe("기관이 5억을 가장 많이 팔았습니다");
    expect(say(5, 1, 2)).toBe("기관이 5억을 가장 많이 샀습니다");
  });

  test("테마는 이 종목과 거래대금이 큰 종목만 남긴다", () => {
    const member = (index: number) => ({ symbol: String(index).padStart(6, "0"), name: `종목${index}`, price: 1, changeRate: 0, tradedMillionWon: index });
    const theme = { id: "a", name: "반도체", summary: null, members: Array.from({ length: 15 }, (_, index) => member(index)), missing: [] };
    const peers = themePeers([theme], "000000")!;
    expect(peers.members.map(({ symbol }) => Number(symbol))).toEqual([0, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4]);
    expect(peers.omitted).toBe(3);
    expect(themePeers([theme], "999999")).toBeNull();
  });

  test("20거래일 등락률은 21개 종가가 있어야 센다", () => {
    expect(rateOverDays([1, 100, ...Array.from({ length: 19 }, () => 1), 110])).toBeCloseTo(10);
    expect(rateOverDays(Array.from({ length: 20 }, () => 1))).toBeNull();
    expect(peerHeadline([{ code: "1", name: "가", rate: 3 }, { code: "2", name: "삼성전자", rate: 1 }], "2")).toBe("삼성전자는 2종목 가운데 2번째입니다");
  });
});
