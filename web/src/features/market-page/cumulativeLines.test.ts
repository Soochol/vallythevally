import { describe, expect, it } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import type { MarketOverviewInvestorDay } from "../../api/generated/MarketOverviewInvestorDay";
import { creditChart, dotsPath, intradayChart, lastValue, levelAt, levelsRange, linePath, linesRange, nearestStop, periodChart, presentKeys, valueAt, yFraction } from "./cumulativeLines";

const DAY = "2026-11-09";
const at = (clock: string, day = DAY) => Date.parse(`${day}T${clock}:00+09:00`) / 1000;
const bar = (t: number, c: number): Bar => ({ t, o: c, h: c, l: c, c, v: 1 });

const point = (clock: string, individual: number | null, foreign: number | null, institution: number | null, program: number | null, extra: Partial<MarketOverviewIntradayPoint> = {}) =>
  ({
    at: at(clock),
    individualEok: individual,
    foreignEok: foreign,
    institutionEok: institution,
    programEok: program,
    ...extra,
  }) as unknown as MarketOverviewIntradayPoint;

const POINTS = [point("09:02", 100, -50, null, 10), point("09:00", 0, 0, 0, 0), point("09:01", 40, -20, 30, null), point("09:03", 300, -200, 80, 40)];

const investor = (date: string, foreign: number): MarketOverviewInvestorDay => ({ date, foreignEok: BigInt(foreign), institutionEok: BigInt(-foreign), individualEok: 0n });

describe("intradayChart", () => {
  it("현물이나 선물 값이 하나도 없으면 그래프가 없다", () => {
    expect(intradayChart(DAY, [], [bar(at("09:00"), 2_600)])).toBeNull();
    expect(intradayChart(DAY, [point("09:00", null, null, null, null)], [])).toBeNull();
    expect(intradayChart(DAY, [point("09:00", null, null, null, 5)], [])).toBeNull();
  });

  it("시각 순으로 잇고 실패한 분에서 선을 끊는다", () => {
    const chart = intradayChart(DAY, POINTS, [])!;
    expect(chart.stops.map((stop) => stop.label)).toEqual(["09:00", "09:01", "09:02", "09:03"]);
    expect(chart.series.institution.map((segment) => segment.map((p) => p.value))).toEqual([[0, 30], [80]]);
    expect(presentKeys(chart)).toEqual(["foreign", "institution", "individual"]);
  });

  it("가로축은 정규장 전체이다", () => {
    const chart = intradayChart(DAY, POINTS, [])!;
    const spot = linesRange(chart, ["foreign", "individual"]);
    expect([chart.markLabel(spot.from), chart.markLabel(spot.to), spot.min, spot.max]).toEqual(["09:00", "15:30", -200, 300]);
  });

  it("기관 세부와 차익·비차익 선을 읽고 비어 있는 세부는 선이 없다", () => {
    const detail = { financialInvestment: 12, investmentTrust: -4, pensionFund: 0, privateFund: 3, insurance: 1, bank: 2, otherFinancial: 5, state: -7, otherCorporation: 9 };
    const chart = intradayChart(DAY, [point("09:00", 1, 2, 3, null, { institutionDetailEok: detail, programArbitrageEok: 4, programNonArbitrageEok: -6 }), point("09:01", 1, 2, 3, null)], [])!;
    expect(chart.series.financialInvestment.flat().map((p) => p.value)).toEqual([12]);
    expect(chart.series.otherCorporation.flat().map((p) => p.value)).toEqual([9]);
    expect(chart.series.arbitrage.flat().map((p) => p.value)).toEqual([4]);
    expect(chart.series.nonArbitrage.flat().map((p) => p.value)).toEqual([-6]);
    expect(presentKeys(chart)).toContain("state");
    expect(presentKeys(intradayChart(DAY, POINTS, [])!)).not.toContain("bank");
  });

  it("지수 선은 그날 정규장 분봉만 쓰고 그 시각까지의 마지막 값을 읽는다", () => {
    const chart = intradayChart(DAY, POINTS, [bar(at("15:30", "2026-11-06"), 2_500), bar(at("09:00"), 2_600), bar(at("09:02"), 2_610), bar(at("15:45"), 2_700)])!;
    expect(chart.levels.map((level) => level.value)).toEqual([2_600, 2_610]);
    expect(levelAt(chart, at("09:01"))).toBe(2_600);
    expect(levelAt(chart, at("08:59"))).toBeNull();
    expect(levelsRange(chart, linesRange(chart, ["foreign"]))).toMatchObject({ min: 2_600, max: 2_610 });
  });

  it("지수 범위는 전일 종가를 넣으면 넓어지고 지수 선이 없으면 넣은 값도 쓰지 않는다", () => {
    const chart = intradayChart(DAY, POINTS, [bar(at("09:00"), 2_600), bar(at("09:02"), 2_610)])!;
    expect(levelsRange(chart, linesRange(chart, ["foreign"]), [2_590])).toMatchObject({ min: 2_590, max: 2_610 });
    const bare = intradayChart(DAY, POINTS, [])!;
    expect(levelsRange(bare, linesRange(bare, ["foreign"]), [2_590])).toMatchObject({ min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY });
  });
});

describe("periodChart", () => {
  const DAYS = ["2026-11-05", "2026-11-06", "2026-11-09", "2026-11-10"];
  const INVESTORS = [investor(DAYS[0]!, 100), investor(DAYS[1]!, -30), investor(DAYS[2]!, 50), investor(DAYS[3]!, 10)];
  const BARS = ["2026-11-03", "2026-11-04", ...DAYS].map((day, index) => bar(at("00:00", day), 2_500 + index));

  it("직전 거래일을 0으로 놓고 하루씩 더하며 지수 종가를 같은 날에 둔다", () => {
    const chart = periodChart(INVESTORS, BARS, "day")!;
    expect(chart.series.foreign).toEqual([[0, 100, 70, 120, 130].map((value, index) => ({ at: index, value }))]);
    expect(chart.stops.map((stop) => stop.label)).toEqual(["2026.11.04", "2026.11.05", "2026.11.06", "2026.11.09", "2026.11.10"]);
    expect(chart.levels.map((level) => level.value)).toEqual([2_501, 2_502, 2_503, 2_504, 2_505]);
    expect(lastValue(chart, "foreign")).toBe(130);
    expect(presentKeys(chart)).toEqual(["foreign", "institution", "individual"]);
  });

  it("주 단위는 그 주 마지막 거래일만 남기고 끝 금액은 그대로다", () => {
    const chart = periodChart(INVESTORS, BARS, "week")!;
    expect(chart.stops.map((stop) => stop.label)).toEqual(["2026.11.04", "2026.11.06", "2026.11.10"]);
    expect(chart.series.foreign.flat().map((p) => p.value)).toEqual([0, 70, 130]);
    expect(chart.levels.map((level) => level.at)).toEqual([0, 2, 4]);
  });

  it("월 단위는 그 달 마지막 거래일만 남기고 해를 넘는 축은 연도를 붙인다", () => {
    const dates = ["2025-12-30", "2026-01-02", "2026-01-30", "2026-02-02"];
    const chart = periodChart(dates.map((date) => investor(date, 10)), [], "month")!;
    expect(chart.stops.map((stop) => stop.label)).toEqual(["시작", "2025.12.30", "2026.01.30", "2026.02.02"]);
    expect(chart.series.foreign.flat().map((p) => p.value)).toEqual([0, 10, 30, 40]);
    expect(chart.markLabel(chart.to)).toBe("26.02.02");
    expect(periodChart(INVESTORS, BARS, "day")!.markLabel(4)).toBe("11.10");
  });

  it("지수 일봉이 없어도 누적선을 그리고 첫 점은 시작이라고 적는다", () => {
    const chart = periodChart(INVESTORS, [], "day")!;
    expect(chart.levels).toEqual([]);
    expect(chart.stops[0]!.label).toBe("시작");
  });

  it("거래일이 없으면 그래프가 없다", () => {
    expect(periodChart([], BARS, "day")).toBeNull();
  });
});

describe("creditChart", () => {
  const DAYS = ["2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09", "2026-11-10"];
  const CREDIT = DAYS.map((date, index) => ({ date, balanceEok: 190_000 + index * 500 }));

  it("앞날 잔고를 0으로 놓고 그 뒤 잔고의 차이를 그린다", () => {
    const chart = creditChart(CREDIT.toReversed(), "day")!;
    expect(presentKeys(chart)).toEqual(["credit"]);
    expect(chart.series.credit).toEqual([[0, 500, 1_000, 1_500, 2_000].map((value, at) => ({ at, value }))]);
    expect(chart.stops.map((stop) => stop.label)).toEqual(["2026.11.04", "2026.11.05", "2026.11.06", "2026.11.09", "2026.11.10"]);
    expect(chart.levels).toEqual([]);
    expect(chart.markLabel(chart.to)).toBe("11.10");
  });

  it("주 단위는 그 주 마지막 날만 남기고 해를 넘는 축은 연도를 붙인다", () => {
    expect(creditChart(CREDIT, "week")!.series.credit.flat().map((p) => p.value)).toEqual([0, 1_000, 2_000]);
    const chart = creditChart([{ date: "2025-12-30", balanceEok: 100 }, { date: "2026-01-02", balanceEok: 90 }], "day")!;
    expect(chart.series.credit.flat().map((p) => p.value)).toEqual([0, -10]);
    expect(chart.markLabel(0)).toBe("25.12.30");
  });

  it("하루뿐이면 그날을 0으로 두고 하나도 없으면 그래프가 없다", () => {
    expect(creditChart([CREDIT[0]!], "day")!.series.credit).toEqual([[{ at: 0, value: 0 }, { at: 1, value: 0 }]]);
    expect(creditChart([], "day")).toBeNull();
  });
});

describe("그리기", () => {
  const chart = intradayChart(DAY, POINTS, [])!;
  const range = { from: at("09:00"), to: at("09:03"), min: -200, max: 300 };
  const frame = { width: 180, height: 100 };

  it("경로는 틀 안에서 위쪽이 큰 값이고 점 하나짜리 구간도 그린다", () => {
    expect(linePath(chart.series.individual, range, frame)).toBe("M0.0 60.0 L60.0 52.0 L120.0 40.0 L180.0 0.0");
    expect(linePath([[{ at: at("09:00"), value: 300 }]], range, frame)).toBe("M0.0 0.0 L0.0 0.0");
    expect(dotsPath([[{ at: at("09:03"), value: -200 }]], range, frame)).toBe("M180.0 100.0h0");
  });

  it("값이 모두 같으면 가운데에 둔다", () => {
    expect(yFraction({ from: 0, to: 1, min: 5, max: 5 }, 5)).toBe(0.5);
  });

  it("포인터와 가장 가까운 표본의 값을 읽고 빠진 값은 없음이다", () => {
    const stop = nearestStop(chart, at("09:02") + 20);
    expect(stop.label).toBe("09:02");
    expect(valueAt(chart, "foreign", stop.at)).toBe(-50);
    expect(valueAt(chart, "institution", stop.at)).toBeNull();
  });
});
