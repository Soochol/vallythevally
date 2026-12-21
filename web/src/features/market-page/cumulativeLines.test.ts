import { describe, expect, it } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { MarketOverviewFuturesDay } from "../../api/generated/MarketOverviewFuturesDay";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import type { MarketOverviewInvestorDay } from "../../api/generated/MarketOverviewInvestorDay";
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
  periodChart,
  presentKeys,
  projectedDotsPath,
  projectedLinePath,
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

  it("09:03 장중 차트는 09:15까지 접어 펼치고 마지막 표본 뒤와 접힌 띠에서 null을 돌려준다", () => {
    const chart = intradayAt(["09:00", "09:01", "09:02", "09:03"]);
    const range = linesRange(chart, ["foreign", "institution", "individual"]);
    const projection = buildPlotXProjection(chart, range, 640);

    expect(projection.kind).toBe("intraday");
    if (projection.kind !== "intraday") throw new Error("expected intraday projection");
    expect(projection.fold).not.toBeNull();
    expect(projection.fold!.width).toBe(FOLD_WIDTH);
    expect(projection.shownRight).toBe(640 - FOLD_WIDTH);
    expect(projection.xOf(at("09:00"))).toBe(0);
    expect(projection.xOf(at("09:03"))).toBeCloseTo((640 - FOLD_WIDTH) * (3 / 15));
    expect(projection.atOf(projection.xOf(at("09:02")))).toBeCloseTo(at("09:02"));
    expect(projection.atOf(projection.xOf(at("09:03")) + 60)).toBeNull();
    expect(projection.atOf(projection.fold!.x + 10)).toBeNull();
    expect(projection.ticks[0]!.label).toBe("09:00");
    expect(projection.ticks.at(-1)!.label).toBe("15:30");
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
    expect(projection.ticks[0]!.label).toBe("09:00");
    expect(projection.ticks.at(-1)!.label).toBe("15:30");
    for (let i = 1; i < projection.ticks.length; i++) {
      expect(timeLabelsOverlap(projection.ticks[i - 1]!.x, projection.ticks[i]!.x)).toBe(false);
    }
    for (const tick of projection.ticks) {
      expect(overlapsFoldMark(tick.x, projection.fold!.markX)).toBe(false);
    }
  });

  it("15:10은 640px에서 접힘을 풀고 1200px에서는 접으며, 15:30은 항상 펼친다", () => {
    const lateChart = intradayAt(["09:00", "12:00", "15:10"]);
    const lateRange = linesRange(lateChart, ["foreign"]);
    expect(buildPlotXProjection(lateChart, lateRange, 640).fold).toBeNull();
    const wideLate = buildPlotXProjection(lateChart, lateRange, 1200);
    expect(wideLate.fold).not.toBeNull();
    expect(wideLate.xOf(at("15:10"))).toBeCloseTo(wideLate.fold!.x);

    const closeChart = intradayAt(["09:00", "12:00", "15:30"]);
    const closeRange = linesRange(closeChart, ["foreign"]);
    expect(buildPlotXProjection(closeChart, closeRange, 640).fold).toBeNull();
    expect(buildPlotXProjection(closeChart, closeRange, 1200).fold).toBeNull();
  });

  it("장 마감 뒤 선물만 든 표본(15:31~16:10)은 시간축과 범례 시각을 15:30 밖으로 늘리지 않는다", () => {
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
    expect(projection.fold).toBeNull();
    if (projection.kind !== "intraday") throw new Error("expected intraday projection");
    expect(projection.ticks.at(-1)?.label).toBe("15:30");
    expect(projection.xOf(at("15:30"))).toBeCloseTo(640);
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
    expect(presentKeys(chart)).toEqual(["foreign", "institution", "individual"]);
    expect(chart.levels).toEqual([]);
    expect(chart.series.foreign.flat().map((p) => p.value)).toEqual([0, -250, 170, 480]);
    expect(contractsAt(chart, "foreign", 3)).toBe(840);
    expect(contractsAt(chart, "institution", 2)).toBe(-370);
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
