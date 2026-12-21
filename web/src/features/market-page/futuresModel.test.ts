import { describe, expect, it } from "vitest";
import type { MarketOverviewFuturesDay } from "../../api/generated/MarketOverviewFuturesDay";
import type { MarketOverviewFuturesNight } from "../../api/generated/MarketOverviewFuturesNight";
import type { MarketOverviewIntradayFlow } from "../../api/generated/MarketOverviewIntradayFlow";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import type { NightCalendar } from "../../lib/marketSession";
import {
  formatContractMonthLabel,
  formatLedgerCoverage,
  formatSignedContracts,
  FUTURES_DISPLAY_STATUS_LABEL,
  FUTURES_FLOW_STATUS_LABEL,
  futuresFlowStatusAt,
  futuresNightSpark,
  futuresNightStatusAt,
  futuresPriceSpark,
  isWaitingForNightAt,
  latestFuturesFlow,
  resolveActiveFuturesSession,
  sumFuturesPeriodFlow,
} from "./futuresModel";

const DAY = "2026-11-09";
const at = (clock: string, day = DAY) => Date.parse(`${day}T${clock}:00+09:00`) / 1000;

const point = (clock: string, extra: Partial<MarketOverviewIntradayPoint> = {}): MarketOverviewIntradayPoint => ({
  at: at(clock),
  individualEok: null,
  foreignEok: null,
  institutionEok: null,
  programEok: null,
  ...extra,
});

describe("futuresFlowStatusAt", () => {
  it("07:45~15:44는 잠정, 15:45~16:09는 집계 중, 16:10~07:44는 확정이다", () => {
    expect(futuresFlowStatusAt(at("07:44"), undefined)).toBe("confirmed");
    expect(futuresFlowStatusAt(at("07:45"), undefined)).toBe("provisional");
    expect(futuresFlowStatusAt(at("10:30"), undefined)).toBe("provisional");
    expect(futuresFlowStatusAt(at("15:44"), undefined)).toBe("provisional");
    expect(futuresFlowStatusAt(at("15:45"), undefined)).toBe("tallying");
    expect(futuresFlowStatusAt(at("15:50"), undefined)).toBe("tallying");
    expect(futuresFlowStatusAt(at("16:09"), undefined)).toBe("tallying");
    expect(futuresFlowStatusAt(at("16:10"), undefined)).toBe("confirmed");
    expect(futuresFlowStatusAt(at("21:00"), undefined)).toBe("confirmed");
    expect(FUTURES_FLOW_STATUS_LABEL).toEqual({
      provisional: "잠정",
      tallying: "집계 중",
      confirmed: "확정",
    });
  });

  it("직전 영업일 스냅샷이면 시각과 관계없이 확정이다", () => {
    expect(futuresFlowStatusAt(at("10:30"), "2026-11-06")).toBe("confirmed");
    expect(futuresFlowStatusAt(at("15:50"), "2026-11-06")).toBe("confirmed");
  });
});

describe("formatContractMonthLabel", () => {
  it("YYYYMM을 N월물로 바꾸고 잘못된 형식은 빈 문자열을 돌려준다", () => {
    expect(formatContractMonthLabel("202612")).toBe("12월물");
    expect(formatContractMonthLabel("202703")).toBe("3월물");
    expect(formatContractMonthLabel("202600")).toBe("");
    expect(formatContractMonthLabel("202613")).toBe("");
    expect(formatContractMonthLabel("")).toBe("");
  });
});

describe("formatSignedContracts", () => {
  it("부호와 천 단위 쉼표를 붙여 계약 수로 적는다", () => {
    expect(formatSignedContracts(3598)).toBe("+3,598계약");
    expect(formatSignedContracts(-1327)).toBe("−1,327계약");
    expect(formatSignedContracts(0)).toBe("0계약");
  });
});

describe("futuresPriceSpark", () => {
  it("08:45~15:45 선물 가격만 스파크라인으로 만들고 가격이 없으면 null이다", () => {
    expect(futuresPriceSpark(DAY, [point("09:00")], 560, 88, 36)).toBeNull();
    const spark = futuresPriceSpark(
      DAY,
      [
        point("08:40", { futuresPrice: 550 }),
        point("15:45", { futuresPrice: 564 }),
        point("08:45", { futuresPrice: 560 }),
        point("15:50", { futuresPrice: 570 }),
      ],
      562,
      88,
      36,
    )!;
    expect(spark.path).toBe("M0.0 36.0 L88.0 0.0");
    expect(spark.baseY).toBeCloseTo(18);
  });
});

describe("latestFuturesFlow", () => {
  it("시각 순 마지막 선물 수급과 계약 수를 읽고 없으면 null이다", () => {
    expect(latestFuturesFlow([])).toEqual({
      foreignEok: null,
      institutionEok: null,
      individualEok: null,
      foreignContracts: null,
      institutionContracts: null,
      individualContracts: null,
    });
    const snapshot = latestFuturesFlow([
      point("15:45", { futuresForeignEok: 3850, futuresForeignContracts: 3598 }),
      point("09:00", { futuresForeignEok: 100, futuresInstitutionEok: -80, futuresIndividualEok: -20, futuresInstitutionContracts: -90 }),
    ]);
    expect(snapshot).toEqual({
      foreignEok: 3850,
      institutionEok: -80,
      individualEok: -20,
      foreignContracts: 3598,
      institutionContracts: -90,
      individualContracts: null,
    });
  });
});

describe("sumFuturesPeriodFlow", () => {
  const days: MarketOverviewFuturesDay[] = [
    { date: "2026-11-05", foreignEok: -250, institutionEok: 130, individualEok: 120, foreignContracts: -430, institutionContracts: 220, individualContracts: 210 },
    { date: "2026-11-06", foreignEok: 420, institutionEok: -340, individualEok: -80, foreignContracts: 730, institutionContracts: -590 },
  ];

  it("일별 억원 합계를 구하고 계약 수는 모든 날에 값이 있는 주체만 합한다", () => {
    expect(sumFuturesPeriodFlow(days)).toEqual({
      foreignEok: 170,
      institutionEok: -210,
      individualEok: 40,
      foreignContracts: 300,
      institutionContracts: -370,
      individualContracts: null,
    });
    expect(sumFuturesPeriodFlow([])).toEqual({
      foreignEok: null,
      institutionEok: null,
      individualEok: null,
      foreignContracts: null,
      institutionContracts: null,
      individualContracts: null,
    });
  });
});

describe("formatLedgerCoverage", () => {
  it("원장 커버리지 일수를 N/기간일 형식으로 적는다", () => {
    expect(formatLedgerCoverage(12, "20")).toBe("12/20일");
    expect(formatLedgerCoverage(5, "5")).toBe("5/5일");
    expect(formatLedgerCoverage(0, "60")).toBe("0/60일");
  });
});

const makeNight = (
  sessionDay: string,
  points: readonly { at: number; price: number }[],
  basePrice = 562.8,
): MarketOverviewFuturesNight => ({
  sessionDay,
  quote: {
    contractCode: "A01612",
    contractMonth: "202612",
    price: points.at(-1)?.price ?? basePrice,
    basePrice,
    change: (points.at(-1)?.price ?? basePrice) - basePrice,
    changeRate: 0.21,
  },
  points: [...points],
});

const makeIntraday = (
  day: string,
  points: readonly MarketOverviewIntradayPoint[],
  futuresNight?: MarketOverviewFuturesNight,
): MarketOverviewIntradayFlow => ({
  context: { market: "kospi", phase: "regular", receivedAt: at("15:45", day), source: "kiwoom" },
  day,
  points: [...points],
  futuresNight,
});

describe("resolveActiveFuturesSession", () => {
  it("주간 진행, 18:00 대기, 18:00 야간 첫 체결, 익일 07:50, 익일 08:45 주간 첫 체결에 따라 활성 세션을 가른다", () => {
    const dayPoints = [
      point("08:45", { futuresPrice: 560.0 }),
      point("15:45", { futuresPrice: 563.1 }),
    ];
    expect(resolveActiveFuturesSession(undefined)).toEqual({ kind: "day", anchor: "day:" });
    expect(resolveActiveFuturesSession(makeIntraday(DAY, dayPoints))).toEqual({ kind: "day", anchor: `day:${DAY}` });

    const prevNight = makeNight("2026-11-06", [{ at: at("05:59", "2026-11-07"), price: 559.5 }]);
    expect(resolveActiveFuturesSession(makeIntraday(DAY, dayPoints, prevNight))).toEqual({
      kind: "day",
      anchor: `day:${DAY}`,
    });

    const todayNight = makeNight(DAY, [{ at: at("18:00", DAY), price: 564.0 }]);
    expect(resolveActiveFuturesSession(makeIntraday(DAY, dayPoints, todayNight))).toEqual({
      kind: "night",
      anchor: `night:${DAY}`,
    });

    const morningNight = makeNight(DAY, [
      { at: at("18:00", DAY), price: 564.0 },
      { at: at("06:00", "2026-11-10"), price: 565.2 },
    ]);
    expect(resolveActiveFuturesSession(makeIntraday(DAY, dayPoints, morningNight))).toEqual({
      kind: "night",
      anchor: `night:${DAY}`,
    });

    const nextDayPoints = [
      { ...point("08:45", { futuresPrice: 565.5 }), at: at("08:45", "2026-11-10") },
    ];
    expect(resolveActiveFuturesSession(makeIntraday("2026-11-10", nextDayPoints, morningNight))).toEqual({
      kind: "day",
      anchor: "day:2026-11-10",
    });
  });
});

describe("futuresNightStatusAt", () => {
  it("익일 06:00 전에는 야간, 06:00부터는 야간 마감이다", () => {
    const night = makeNight(DAY, [{ at: at("18:00", DAY), price: 564.0 }]);
    expect(futuresNightStatusAt(at("18:00", DAY), night)).toBe("night");
    expect(futuresNightStatusAt(at("05:59", "2026-11-10"), night)).toBe("night");
    expect(futuresNightStatusAt(at("06:00", "2026-11-10"), night)).toBe("nightClosed");
    expect(futuresNightStatusAt(at("07:50", "2026-11-10"), night)).toBe("nightClosed");
    expect(FUTURES_DISPLAY_STATUS_LABEL.night).toBe("야간");
    expect(FUTURES_DISPLAY_STATUS_LABEL.nightClosed).toBe("야간 마감");
  });
});

describe("isWaitingForNightAt", () => {
  const emptyCalendar: NightCalendar = { closedDays: [], openOverrides: [], marketClosedToday: null };
  const dayPoints = [point("15:45", { futuresPrice: 563.1 })];

  it("월요일 18:00 야간 첫 체결 전에만 야간 대기이고 17:59·체결 후·금토일·휴장일은 거짓이다", () => {
    const dayIntraday = makeIntraday(DAY, dayPoints);
    const dayAuto = resolveActiveFuturesSession(dayIntraday);
    expect(isWaitingForNightAt(at("17:59", DAY), dayIntraday, dayAuto, emptyCalendar)).toBe(false);
    expect(isWaitingForNightAt(at("18:00", DAY), dayIntraday, dayAuto, emptyCalendar)).toBe(true);

    const nightIntraday = makeIntraday(DAY, dayPoints, makeNight(DAY, [{ at: at("18:00", DAY), price: 564.0 }]));
    const nightAuto = resolveActiveFuturesSession(nightIntraday);
    expect(isWaitingForNightAt(at("18:01", DAY), nightIntraday, nightAuto, emptyCalendar)).toBe(false);

    expect(isWaitingForNightAt(at("18:00", "2026-11-13"), dayIntraday, dayAuto, emptyCalendar)).toBe(false);
    expect(isWaitingForNightAt(at("18:00", "2026-11-14"), dayIntraday, dayAuto, emptyCalendar)).toBe(false);
    expect(isWaitingForNightAt(at("18:00", "2026-11-15"), dayIntraday, dayAuto, emptyCalendar)).toBe(false);

    const holidayCalendar: NightCalendar = { closedDays: ["20261109"], openOverrides: [], marketClosedToday: true };
    expect(isWaitingForNightAt(at("18:00", DAY), dayIntraday, dayAuto, holidayCalendar)).toBe(false);
  });
});

describe("futuresNightSpark", () => {
  it("18:00~익일 06:00 가격을 스파크라인으로 만들고 60초를 넘는 공백은 새 M 구간으로 끊는다", () => {
    const night = makeNight(
      DAY,
      [
        { at: at("18:00", DAY), price: 562.0 },
        { at: at("18:01", DAY), price: 563.0 },
        { at: at("00:00", "2026-11-10"), price: 564.0 },
        { at: at("00:01", "2026-11-10"), price: 566.0 },
      ],
      564.0,
    );
    const spark = futuresNightSpark(night, 88, 36)!;
    const moves = spark.path.match(/M/g) ?? [];
    expect(moves).toHaveLength(2);
    expect(spark.path).toMatch(/^M0\.0 36\.0 L[0-9.]+ [0-9.]+ M44\.0 18\.0 L[0-9.]+ 0\.0$/);
    expect(spark.baseY).toBeCloseTo(18);
  });
});
