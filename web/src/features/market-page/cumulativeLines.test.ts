import { describe, expect, it } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { MarketInstitutionDetailEok } from "../../api/generated/MarketInstitutionDetailEok";
import type { MarketOverviewFuturesDay } from "../../api/generated/MarketOverviewFuturesDay";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import type { MarketOverviewInvestorDay } from "../../api/generated/MarketOverviewInvestorDay";
import type { MarketOverviewProgramDay } from "../../api/generated/MarketOverviewProgramDay";
import {
  buildPlotXProjection,
  contractsAt,
  creditChart,
  futuresIntradayChart,
  futuresNightChart,
  futuresPeriodChart,
  intradayChart,
  lastValue,
  levelAt,
  levelsRange,
  linesRange,
  nearestStop,
  PERIOD_START_DATE,
  periodChart,
  presentKeys,
  projectedDotsPath,
  projectedLinePath,
  resolveSyncedHover,
  TOGGLE_LINES,
  valueAt,
  xFraction,
  yFraction,
} from "./cumulativeLines";
import { FOLD_WIDTH, overlapsFoldMark, timeLabelsOverlap } from "../../lib/intradayTimeAxis";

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

const investor = (
  date: string,
  foreign: number,
  institutionDetailEok?: MarketInstitutionDetailEok,
): MarketOverviewInvestorDay => ({
  date,
  foreignEok: BigInt(foreign),
  institutionEok: BigInt(-foreign),
  individualEok: 0n,
  ...(institutionDetailEok === undefined ? {} : { institutionDetailEok }),
});

const detailOf = (base: number): MarketInstitutionDetailEok => ({
  financialInvestment: base + 1,
  investmentTrust: -(base + 2),
  pensionFund: base + 3,
  privateFund: -(base + 4),
  insurance: base + 5,
  bank: -(base + 6),
  otherFinancial: base + 7,
  state: -(base + 8),
  otherCorporation: base + 9,
});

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

  it("가로축은 확장 거래 시간 08:00~20:00 전체이다", () => {
    const chart = intradayChart(DAY, POINTS, [])!;
    const spot = linesRange(chart, ["foreign", "individual"]);
    expect([chart.markLabel(spot.from), chart.markLabel(spot.to), spot.min, spot.max]).toEqual(["08:00", "20:00", -200, 300]);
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

  it("지수 선은 그날 정규장 분봉(09:00~15:30)만 쓰고 그 시각까지의 마지막 값을 읽는다", () => {
    const chart = intradayChart(
      DAY,
      [point("08:00", 10, -10, 0, null), ...POINTS, point("16:00", 400, -300, 100, null)],
      [
        bar(at("15:30", "2026-11-06"), 2_500),
        bar(at("08:30"), 2_580),
        bar(at("09:00"), 2_600),
        bar(at("09:02"), 2_610),
        bar(at("15:30"), 2_650),
        bar(at("16:00"), 2_700),
      ],
    )!;
    expect(chart.levels.map((level) => ({ label: chart.markLabel(level.at), value: level.value }))).toEqual([
      { label: "09:00", value: 2_600 },
      { label: "09:02", value: 2_610 },
      { label: "15:30", value: 2_650 },
    ]);
    expect(chart.stops[0]!.label).toBe("08:00");
    expect(chart.stops.at(-1)!.label).toBe("16:00");
    expect(chart.series.foreign.flat().map((p) => chart.markLabel(p.at))).toEqual(["08:00", "09:00", "09:01", "09:02", "09:03", "16:00"]);
    expect(levelAt(chart, at("09:01"))).toBe(2_600);
    expect(levelAt(chart, at("08:59"))).toBeNull();
    expect(levelsRange(chart, linesRange(chart, ["foreign"]))).toMatchObject({ min: 2_600, max: 2_650 });
  });

  it("장전 08:05 표본은 지수 선 없이 08:00~20:00 축으로 그린다", () => {
    const chart = intradayChart(DAY, [point("08:00", 10, -5, -5, null), point("08:05", 30, -20, -10, null)], [])!;
    expect(chart.levels).toEqual([]);
    expect(chart.stops.map((stop) => stop.label)).toEqual(["08:00", "08:05"]);
    const projection = buildPlotXProjection(chart, linesRange(chart, ["foreign"]), 640);
    if (projection.kind !== "intraday") throw new Error("expected intraday projection");
    expect(projection.fold).not.toBeNull();
    expect(projection.ticks[0]!.label).toBe("08:00");
    expect(projection.ticks.at(-1)!.label).toBe("20:00");
    expect(projection.xOf(at("08:00"))).toBe(0);
    expect(projection.xOf(at("08:05"))).toBeCloseTo((640 - FOLD_WIDTH) * (5 / 15));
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

  it("모든 기간 정지점에 시작 기준과 ISO 날짜를 담고 기관 세부 9종과 프로그램 2종 누적선을 만든다", () => {
    const investors = DAYS.map((date, idx) => investor(date, (idx + 1) * 10, detailOf(idx * 10)));
    const program: MarketOverviewProgramDay[] = DAYS.map((date, idx) => ({
      date,
      arbitrageEok: idx + 1,
      nonArbitrageEok: -(idx + 2),
      totalEok: -1,
    }));
    const chart = periodChart(investors, BARS, "day", program)!;
    expect(chart.stops.map((stop) => stop.date)).toEqual([PERIOD_START_DATE, ...DAYS]);
    expect(periodChart(investors, [], "day")!.stops[0]!.date).toBe(PERIOD_START_DATE);
    for (const key of TOGGLE_LINES) {
      expect(presentKeys(chart)).toContain(key);
    }
    expect(chart.series.financialInvestment).toEqual([
      [
        { at: 0, value: 0 },
        { at: 1, value: 1 },
        { at: 2, value: 12 },
        { at: 3, value: 33 },
        { at: 4, value: 64 },
      ],
    ]);
    expect(chart.series.otherCorporation.flat().map((p) => p.value)).toEqual([0, 9, 28, 57, 96]);
    expect(chart.series.arbitrage.flat().map((p) => p.value)).toEqual([0, 1, 3, 6, 10]);
    expect(chart.series.nonArbitrage.flat().map((p) => p.value)).toEqual([0, -2, -5, -9, -14]);
  });

  it("기관 세부와 프로그램이 중간 날짜부터 시작하면 at=0에 0 점을 찍지 않고 시작 구간부터 이어 그리며 주 단위 묶음을 합산한다", () => {
    const partialInvestors = [
      investor(DAYS[0]!, 10),
      investor(DAYS[1]!, 20),
      investor(DAYS[2]!, 30, detailOf(10)),
      investor(DAYS[3]!, 40, detailOf(20)),
    ];
    const partialProgram: MarketOverviewProgramDay[] = [
      { date: DAYS[1]!, arbitrageEok: 15, nonArbitrageEok: -5, totalEok: 10 },
      { date: DAYS[2]!, arbitrageEok: 25, nonArbitrageEok: -10, totalEok: 15 },
    ];
    const daily = periodChart(partialInvestors, BARS, "day", partialProgram)!;
    expect(daily.series.financialInvestment).toEqual([[{ at: 3, value: 11 }, { at: 4, value: 32 }]]);
    expect(valueAt(daily, "financialInvestment", 0)).toBeNull();
    expect(daily.series.arbitrage).toEqual([[{ at: 2, value: 15 }, { at: 3, value: 40 }]]);
    expect(valueAt(daily, "arbitrage", 4)).toBeNull();

    const weekly = periodChart(partialInvestors, BARS, "week", partialProgram)!;
    expect(weekly.stops.map((stop) => stop.date)).toEqual([PERIOD_START_DATE, "2026-11-06", "2026-11-10"]);
    expect(weekly.series.financialInvestment).toEqual([[{ at: 4, value: 32 }]]);
    expect(weekly.series.arbitrage).toEqual([[{ at: 2, value: 15 }, { at: 4, value: 40 }]]);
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
  const xOf = (timestamp: number) => xFraction(range, timestamp) * frame.width;

  it("경로는 틀 안에서 위쪽이 큰 값이고 점 하나짜리 구간도 그린다", () => {
    expect(projectedLinePath(chart.series.individual, range, frame.height, xOf)).toBe("M0.0 60.0 L60.0 52.0 L120.0 40.0 L180.0 0.0");
    expect(projectedLinePath([[{ at: at("09:00"), value: 300 }]], range, frame.height, xOf)).toBe("M0.0 0.0 L0.0 0.0");
    expect(projectedDotsPath([[{ at: at("09:03"), value: -200 }]], range, frame.height, xOf)).toBe("M180.0 100.0h0");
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

describe("buildPlotXProjection", () => {
  const intradayAt = (clocks: readonly string[]) =>
    intradayChart(
      DAY,
      clocks.map((clock, index) => point(clock, index * 10, -index * 5, index * 3, null)),
      [],
    )!;

  it("08:03 장전 차트는 08:15까지 접어 펼치고 마지막 표본 뒤와 접힌 띠에서 null을 돌려준다", () => {
    const chart = intradayAt(["08:00", "08:01", "08:02", "08:03"]);
    const range = linesRange(chart, ["foreign", "institution", "individual"]);
    const projection = buildPlotXProjection(chart, range, 640);

    expect(projection.kind).toBe("intraday");
    if (projection.kind !== "intraday") throw new Error("expected intraday projection");
    expect(projection.fold).not.toBeNull();
    expect(projection.fold!.width).toBe(FOLD_WIDTH);
    expect(projection.shownRight).toBe(640 - FOLD_WIDTH);
    expect(projection.xOf(at("08:00"))).toBe(0);
    expect(projection.xOf(at("08:03"))).toBeCloseTo((640 - FOLD_WIDTH) * (3 / 15));
    expect(projection.atOf(projection.xOf(at("08:02")))).toBeCloseTo(at("08:02"));
    expect(projection.atOf(projection.xOf(at("08:03")) + 60)).toBeNull();
    expect(projection.atOf(projection.fold!.x + 10)).toBeNull();
    expect(projection.ticks[0]!.label).toBe("08:00");
    expect(projection.ticks.at(-1)!.label).toBe("20:00");
  });

  it("09:36 장중 차트는 마지막 표본이 접힘 경계에 맞고 눈금이 서로·접힘 표시와 겹치지 않는다", () => {
    const clocks = Array.from({ length: 37 }, (_, minute) => `09:${String(minute).padStart(2, "0")}`);
    const chart = intradayAt(clocks);
    const range = linesRange(chart, ["foreign", "institution", "individual"]);
    const projection = buildPlotXProjection(chart, range, 640);

    if (projection.kind !== "intraday") throw new Error("expected intraday projection");
    expect(projection.fold).not.toBeNull();
    expect(projection.xOf(at("09:36"))).toBeCloseTo(projection.fold!.x);
    expect(projection.atOf(projection.fold!.x)).toBeCloseTo(at("09:36"));
    expect(projection.atOf(projection.fold!.x + 1)).toBeNull();
    expect(projection.ticks[0]!.label).toBe("08:00");
    expect(projection.ticks.at(-1)!.label).toBe("20:00");
    for (let i = 1; i < projection.ticks.length; i++) {
      expect(timeLabelsOverlap(projection.ticks[i - 1]!.x, projection.ticks[i]!.x)).toBe(false);
    }
    for (const tick of projection.ticks) {
      expect(overlapsFoldMark(tick.x, projection.fold!.markX)).toBe(false);
    }
  });

  it("16:00 애프터마켓 차트는 08:00~20:00 축에서 16:00 앞까지 접히고 정규장 지수 선은 09:00~15:30 안에 놓인다", () => {
    const chart = intradayChart(
      DAY,
      [point("08:00", 10, -10, 0, null), point("09:00", 20, -20, 0, null), point("15:30", 100, -80, -20, null), point("16:00", 120, -90, -30, null)],
      [bar(at("08:30"), 2_590), bar(at("09:00"), 2_600), bar(at("15:30"), 2_650), bar(at("16:00"), 2_660)],
    )!;
    const range = linesRange(chart, ["foreign"]);
    const projection = buildPlotXProjection(chart, range, 640);
    if (projection.kind !== "intraday") throw new Error("expected intraday projection");
    expect(projection.fold).not.toBeNull();
    expect(projection.ticks[0]!.label).toBe("08:00");
    expect(projection.ticks.at(-1)!.label).toBe("20:00");
    expect(projection.xOf(at("08:00"))).toBe(0);
    expect(projection.xOf(at("16:00"))).toBeCloseTo(projection.fold!.x);
    expect(projection.xOf(chart.levels[0]!.at)).toBeGreaterThan(projection.xOf(at("08:00")));
    expect(projection.xOf(chart.levels.at(-1)!.at)).toBeLessThan(projection.xOf(at("16:00")));
  });

  it("19:00은 640px에서 접힘을 풀고 1200px에서는 접으며, 20:00은 항상 펼치고 08:00·14:00·20:00 눈금을 둔다", () => {
    const lateChart = intradayAt(["08:00", "14:00", "19:00"]);
    const lateRange = linesRange(lateChart, ["foreign"]);
    expect(buildPlotXProjection(lateChart, lateRange, 640).fold).toBeNull();
    const wideLate = buildPlotXProjection(lateChart, lateRange, 1200);
    expect(wideLate.fold).not.toBeNull();
    expect(wideLate.xOf(at("19:00"))).toBeCloseTo(wideLate.fold!.x);

    const closeChart = intradayAt(["08:00", "14:00", "20:00"]);
    const closeRange = linesRange(closeChart, ["foreign"]);
    const full640 = buildPlotXProjection(closeChart, closeRange, 640);
    expect(full640.fold).toBeNull();
    expect(buildPlotXProjection(closeChart, closeRange, 1200).fold).toBeNull();
    if (full640.kind !== "intraday") throw new Error("expected intraday projection");
    const labels = full640.ticks.map((tick) => tick.label);
    expect(labels[0]).toBe("08:00");
    expect(labels).toContain("14:00");
    expect(labels.at(-1)).toBe("20:00");
  });

  it("장 마감 뒤 선물만 든 표본(15:31~16:10)은 현물 정지점과 마지막 시각을 15:30 밖으로 늘리지 않는다", () => {
    const chart = intradayChart(
      DAY,
      [
        point("09:00", 0, 0, 0, 0),
        point("15:30", 200, -150, -50, 0),
        point("15:35", null, null, null, null, { futuresForeignEok: -300, futuresInstitutionEok: 200 }),
        point("16:10", null, null, null, null, { futuresForeignEok: -350, futuresInstitutionEok: 250 }),
      ],
      [bar(at("09:00"), 2_600), bar(at("15:30"), 2_650)],
    )!;
    const range = linesRange(chart, ["foreign", "institution", "individual"]);
    const projection = buildPlotXProjection(chart, range, 640);

    expect(chart.stops.at(-1)?.label).toBe("15:30");
    if (projection.kind !== "intraday") throw new Error("expected intraday projection");
    expect(projection.fold).not.toBeNull();
    expect(projection.ticks[0]?.label).toBe("08:00");
    expect(projection.ticks.at(-1)?.label).toBe("20:00");
    expect(projection.xOf(at("15:30"))).toBeCloseTo(projection.fold!.x);
  });

  it("기간 차트는 선형 축을 유지하며 접히지 않고 눈금 3개를 만든다", () => {
    const days = ["2026-11-05", "2026-11-06", "2026-11-09", "2026-11-10"];
    const chart = periodChart(days.map((date) => investor(date, 50)), [], "day")!;
    const range = linesRange(chart, ["foreign"]);
    const projection = buildPlotXProjection(chart, range, 640);

    expect(projection.kind).toBe("linear");
    if (projection.kind !== "linear") throw new Error("expected linear projection");
    expect(projection.fold).toBeNull();
    expect(projection.shownRight).toBe(640);
    expect(projection.labels).toHaveLength(3);
    expect(projection.xOf(range.from)).toBe(0);
    expect(projection.xOf(range.to)).toBe(640);
    expect(projection.atOf(320)).toBeCloseTo(2);
  });
});

describe("futuresIntradayChart", () => {
  it("가격과 3개 주체 누적선만 담고 현물 세부·프로그램 선은 비운다", () => {
    const detail = { financialInvestment: 12, investmentTrust: -4, pensionFund: 0, privateFund: 3, insurance: 1, bank: 2, otherFinancial: 5, state: -7, otherCorporation: 9 };
    const chart = futuresIntradayChart(DAY, [
      point("08:45", 10, -10, 0, 5, {
        institutionDetailEok: detail,
        programArbitrageEok: 4,
        programNonArbitrageEok: -6,
        futuresPrice: 560.5,
        futuresForeignEok: 120,
        futuresInstitutionEok: -80,
        futuresIndividualEok: -40,
        futuresForeignContracts: 200,
        futuresInstitutionContracts: -130,
        futuresIndividualContracts: -70,
      }),
      point("15:45", 20, -20, 0, 10, {
        futuresPrice: 562.45,
        futuresForeignEok: 3500,
        futuresInstitutionEok: -2100,
        futuresIndividualEok: -1400,
        futuresForeignContracts: 3200,
        futuresInstitutionContracts: -1900,
        futuresIndividualContracts: -1300,
      }),
    ])!;
    expect(presentKeys(chart)).toEqual(["foreign", "institution", "individual"]);
    expect(chart.levels.map((level) => level.value)).toEqual([560.5, 562.45]);
    expect(contractsAt(chart, "foreign", at("15:45"))).toBe(3200);
    expect(contractsAt(chart, "institution", at("08:45"))).toBe(-130);

    const range = linesRange(chart, ["foreign", "institution", "individual"]);
    const projection = buildPlotXProjection(chart, range, 640);
    if (projection.kind !== "intraday") throw new Error("expected intraday projection");
    expect(projection.fold).toBeNull();
    expect(projection.ticks[0]!.label).toBe("08:45");
    expect(projection.ticks.at(-1)!.label).toBe("15:45");
  });

  it("15:46~16:10 집계 표본은 15:45 끝점으로 접어 가로축을 늘리지 않고 최종 수급을 반영한다", () => {
    const chart = futuresIntradayChart(DAY, [
      point("08:45", null, null, null, null, { futuresPrice: 560.0, futuresForeignEok: 100, futuresInstitutionEok: -50, futuresIndividualEok: -50, futuresForeignContracts: 150 }),
      point("15:45", null, null, null, null, { futuresPrice: 562.0, futuresForeignEok: 1000, futuresInstitutionEok: -600, futuresIndividualEok: -400, futuresForeignContracts: 1200 }),
      point("15:46", null, null, null, null, { futuresForeignEok: 1150, futuresInstitutionEok: -680, futuresIndividualEok: -470, futuresForeignContracts: 1380 }),
      point("16:10", null, null, null, null, { futuresForeignEok: 1210, futuresInstitutionEok: -700, futuresIndividualEok: -510, futuresForeignContracts: 1450 }),
    ])!;
    expect(chart.stops.map((stop) => stop.label)).toEqual(["08:45", "15:45"]);
    expect(lastValue(chart, "foreign")).toBe(1210);
    expect(contractsAt(chart, "foreign", at("15:45"))).toBe(1450);
    expect(chart.levels.map((level) => level.value)).toEqual([560.0, 562.0]);
  });

  it("선물 가격이 없어도 3개 누적선을 그리고 가격과 수급이 모두 없으면 null이다", () => {
    const flowOnly = futuresIntradayChart(DAY, [
      point("09:00", null, null, null, null, { futuresForeignEok: 300, futuresInstitutionEok: -180, futuresIndividualEok: -120 }),
    ])!;
    expect(flowOnly.levels).toEqual([]);
    expect(presentKeys(flowOnly)).toEqual(["foreign", "institution", "individual"]);
    expect(futuresIntradayChart(DAY, [point("09:00", 10, -10, 0, 0)])).toBeNull();
  });
});

describe("futuresPeriodChart", () => {
  const DAYS: MarketOverviewFuturesDay[] = [
    { date: "2026-11-05", foreignEok: -250, institutionEok: 130, individualEok: 120, foreignContracts: -430, institutionContracts: 220, individualContracts: 210 },
    { date: "2026-11-06", foreignEok: 420, institutionEok: -340, individualEok: -80, foreignContracts: 730, institutionContracts: -590, individualContracts: -140 },
    { date: "2026-11-09", foreignEok: 310, institutionEok: -110, individualEok: -200, foreignContracts: 540, institutionContracts: -190, individualContracts: -350 },
  ];

  it("3개 주체 누적 순매수와 누적 계약 수를 선형 축으로 만들고 빈 목록이면 null이다", () => {
    expect(futuresPeriodChart([])).toBeNull();
    const chart = futuresPeriodChart(DAYS)!;
    expect(chart.xAxis.kind).toBe("linear");
    expect(chart.voidUntilAt).toBeUndefined();
    expect(presentKeys(chart)).toEqual(["foreign", "institution", "individual"]);
    expect(chart.levels).toEqual([]);
    expect(chart.stops.map((stop) => stop.date)).toEqual([PERIOD_START_DATE, "2026-11-05", "2026-11-06", "2026-11-09"]);
    expect(chart.series.foreign.flat().map((p) => p.value)).toEqual([0, -250, 170, 480]);
    expect(contractsAt(chart, "foreign", 0)).toBe(0);
    expect(contractsAt(chart, "foreign", 3)).toBe(840);
    expect(contractsAt(chart, "institution", 2)).toBe(-370);
  });

  it("기준 날짜에 맞추면 수집 전 구간에 voidUntilAt을 두고 주 단위 합산과 계약 수·정지점 날짜를 맞춘다", () => {
    const reference = ["2026-11-02", "2026-11-03", "2026-11-05", "2026-11-06", "2026-11-09"];
    const daily = futuresPeriodChart(DAYS, reference, "day")!;
    expect(daily.from).toBe(0);
    expect(daily.to).toBe(5);
    expect(daily.voidUntilAt).toBe(3);
    expect(daily.stops.map((stop) => stop.date)).toEqual([PERIOD_START_DATE, ...reference]);
    expect(daily.series.foreign).toEqual([[{ at: 3, value: -250 }, { at: 4, value: 170 }, { at: 5, value: 480 }]]);
    expect(valueAt(daily, "foreign", 0)).toBeNull();
    expect(valueAt(daily, "foreign", 2)).toBeNull();
    expect(contractsAt(daily, "foreign", 2)).toBeNull();
    expect(contractsAt(daily, "foreign", 3)).toBe(-430);
    expect(contractsAt(daily, "foreign", 5)).toBe(840);

    const weekly = futuresPeriodChart(DAYS, reference, "week")!;
    expect(weekly.stops.map((stop) => ({ at: stop.at, date: stop.date }))).toEqual([
      { at: 0, date: PERIOD_START_DATE },
      { at: 4, date: "2026-11-06" },
      { at: 5, date: "2026-11-09" },
    ]);
    expect(weekly.voidUntilAt).toBe(4);
    expect(weekly.series.foreign).toEqual([[{ at: 4, value: 170 }, { at: 5, value: 480 }]]);
    expect(contractsAt(weekly, "foreign", 4)).toBe(300);
    expect(contractsAt(weekly, "foreign", 5)).toBe(840);
  });

  it("기준 날짜 첫날부터 자료가 있으면 voidUntilAt이 없고 기준 날짜 밖의 선물 일자는 무시한다", () => {
    const withOutside: MarketOverviewFuturesDay[] = [
      { date: "2026-11-04", foreignEok: 999, institutionEok: -999, individualEok: 0, foreignContracts: 999 },
      ...DAYS,
    ];
    const chart = futuresPeriodChart(withOutside, ["2026-11-05", "2026-11-06", "2026-11-09"], "day")!;
    expect(chart.voidUntilAt).toBeUndefined();
    expect(chart.series.foreign.flat().map((p) => p.value)).toEqual([0, -250, 170, 480]);
    expect(contractsAt(chart, "foreign", 0)).toBe(0);
    expect(contractsAt(chart, "foreign", 3)).toBe(840);
    expect(futuresPeriodChart(DAYS, ["2026-10-01", "2026-10-02"], "day")).toBeNull();
  });

  it("주 단위 단독 호출과 일부 계약 수 누락을 처리한다", () => {
    const missingInstitutionContracts: MarketOverviewFuturesDay[] = [
      DAYS[0]!,
      { ...DAYS[1]!, institutionContracts: undefined },
      DAYS[2]!,
    ];
    const weekly = futuresPeriodChart(missingInstitutionContracts, undefined, "week")!;
    expect(weekly.stops.map((stop) => stop.date)).toEqual([PERIOD_START_DATE, "2026-11-06", "2026-11-09"]);
    expect(weekly.series.foreign).toEqual([[{ at: 0, value: 0 }, { at: 2, value: 170 }, { at: 3, value: 480 }]]);
    expect(contractsAt(weekly, "foreign", 3)).toBe(840);
    expect(contractsAt(weekly, "institution", 3)).toBeNull();
  });
});

describe("resolveSyncedHover", () => {
  const spotIntraday = intradayChart(DAY, POINTS, [])!;
  const futuresNight = futuresNightChart({
    sessionDay: DAY,
    quote: { contractCode: "A01612", contractMonth: "202612", price: 565.0, basePrice: 562.8, change: 2.2, changeRate: 0.39 },
    points: [
      { at: at("18:00", DAY), price: 564.0 },
      { at: at("18:05", DAY), price: 565.0 },
    ],
  })!;
  const dates = ["2026-11-05", "2026-11-06", "2026-11-09"];
  const spotPeriod = periodChart(
    dates.map((date) => investor(date, 10)),
    [bar(at("00:00", "2026-11-04"), 2_500)],
    "day",
  )!;
  const futuresPeriod = futuresPeriodChart(
    [
      { date: "2026-11-06", foreignEok: 100, institutionEok: -50, individualEok: -50 },
      { date: "2026-11-09", foreignEok: 200, institutionEok: -100, individualEok: -100 },
    ],
    dates,
    "day",
  )!;

  it("장중 주간 hover는 범위 안의 가장 가까운 시각을 찾고 범위 밖·야간·기간 차트에서는 null이다", () => {
    expect(resolveSyncedHover(spotIntraday, null)).toBeNull();
    expect(resolveSyncedHover(spotIntraday, { kind: "time", at: at("09:00"), source: "futures", night: false })?.label).toBe("09:00");
    expect(resolveSyncedHover(spotIntraday, { kind: "time", at: at("09:02") + 20, source: "futures", night: false })?.label).toBe("09:02");
    expect(resolveSyncedHover(spotIntraday, { kind: "time", at: at("09:03"), source: "futures", night: false })?.label).toBe("09:03");
    expect(resolveSyncedHover(spotIntraday, { kind: "time", at: at("08:50"), source: "futures", night: false })).toBeNull();
    expect(resolveSyncedHover(spotIntraday, { kind: "time", at: at("09:04"), source: "futures", night: false })).toBeNull();
    expect(resolveSyncedHover(spotIntraday, { kind: "time", at: at("09:01"), source: "futures", night: true })).toBeNull();
    expect(resolveSyncedHover(futuresNight, { kind: "time", at: at("18:02", DAY), source: "kospi", night: false }, true)).toBeNull();
    expect(resolveSyncedHover(futuresNight, { kind: "time", at: at("18:04", DAY), source: "futures", night: true }, true)?.label).toBe("18:05");
    expect(resolveSyncedHover(spotPeriod, { kind: "time", at: at("09:01"), source: "kospi", night: false })).toBeNull();
  });

  it("기간 date hover는 시작 기준과 ISO 날짜로 현물·선물 카드를 맞추고 없는 날짜나 장중 차트에서는 null이다", () => {
    expect(resolveSyncedHover(spotPeriod, { kind: "date", date: PERIOD_START_DATE, source: "futures" })?.at).toBe(0);
    expect(resolveSyncedHover(futuresPeriod, { kind: "date", date: PERIOD_START_DATE, source: "kospi" })?.at).toBe(0);
    expect(resolveSyncedHover(futuresPeriod, { kind: "date", date: "2026-11-06", source: "kospi" })?.at).toBe(2);
    expect(resolveSyncedHover(futuresPeriod, { kind: "date", date: "2026-11-10", source: "kospi" })).toBeNull();
    expect(resolveSyncedHover(spotIntraday, { kind: "date", date: "2026-11-06", source: "kospi" })).toBeNull();
  });
});

describe("futuresNightChart", () => {
  it("18:00~00:00~06:00 감싼 시간축과 60초 초과 공백 구간 분리를 만들고 수급 선은 비운다", () => {
    expect(
      futuresNightChart({
        sessionDay: DAY,
        quote: { contractCode: "A01612", contractMonth: "202612", price: 564.0, basePrice: 562.8, change: 1.2, changeRate: 0.21 },
        points: [],
      }),
    ).toBeNull();

    const chart = futuresNightChart({
      sessionDay: DAY,
      quote: { contractCode: "A01612", contractMonth: "202612", price: 565.2, basePrice: 562.8, change: 2.4, changeRate: 0.43 },
      points: [
        { at: at("18:00", DAY), price: 564.0 },
        { at: at("18:01", DAY), price: 564.2 },
        { at: at("00:00", "2026-11-10"), price: 564.8 },
        { at: at("06:00", "2026-11-10"), price: 565.2 },
      ],
    })!;

    expect(presentKeys(chart)).toEqual([]);
    expect(chart.levelSegments).toHaveLength(3);
    expect(chart.levelSegments![0]!.map((point) => point.value)).toEqual([564.0, 564.2]);
    expect(chart.levelSegments![1]!.map((point) => point.value)).toEqual([564.8]);
    expect(chart.levelSegments![2]!.map((point) => point.value)).toEqual([565.2]);

    const range = linesRange(chart, []);
    const projection = buildPlotXProjection(chart, range, 640);
    expect(projection.kind).toBe("intraday");
    if (projection.kind !== "intraday") throw new Error("expected intraday projection");
    expect(projection.fold).toBeNull();
    const labels = projection.ticks.map((tick) => tick.label);
    expect(labels[0]).toBe("18:00");
    expect(labels).toContain("00:00");
    expect(labels.at(-1)).toBe("06:00");
  });
});
