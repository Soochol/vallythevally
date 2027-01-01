import { describe, expect, it } from "vitest";
import { WEEKDAY_CALENDAR } from "../../lib/tradingCalendar";
import { regularOrderBlock } from "./regularOrderBlock";

const kst = (stamp: string): number => Date.parse(`${stamp}+09:00`) / 1000;
const ETF = { kind: "etf", nxtEnabled: false } as const;
const ETN = { kind: "etn", nxtEnabled: false } as const;
const BLOCKED = "ETF·ETN은 15:30 뒤 거래되지 않습니다";

describe("정규장 신규 주문을 막는 이유", () => {
  it.each([
    ["15:29:59", null],
    ["15:30:00", BLOCKED],
    ["19:59:59", BLOCKED],
    ["20:00:00", null],
  ])("NXT에서 거래되지 않는 ETF·ETN은 %s에 %s", (clock, block) => {
    expect(regularOrderBlock(kst(`2026-11-18T${clock}`), ETF, WEEKDAY_CALENDAR)).toBe(block);
    expect(regularOrderBlock(kst(`2026-11-18T${clock}`), ETN, WEEKDAY_CALENDAR)).toBe(block);
  });

  it.each([
    ["보통주", { kind: "common", nxtEnabled: false }],
    ["NXT 거래 ETF", { kind: "etf", nxtEnabled: true }],
    ["인프라투자금융", { kind: "infrastructure", nxtEnabled: false }],
    ["뮤추얼펀드", { kind: "mutualFund", nxtEnabled: false }],
    ["종목 정보 없음", undefined],
  ] as const)("%s은 16:30에도 막지 않는다", (_, symbol) => {
    expect(regularOrderBlock(kst("2026-11-18T16:30:00"), symbol, WEEKDAY_CALENDAR)).toBeNull();
  });

  it("개장 지연일에는 그날 마감 시각부터 막는다", () => {
    const csat = { ...WEEKDAY_CALENDAR, tradingHours: { "20261119": { openMinute: 600, closeMinute: 990 } } };
    expect(regularOrderBlock(kst("2026-11-19T16:29:59"), ETF, csat)).toBeNull();
    expect(regularOrderBlock(kst("2026-11-19T16:30:00"), ETF, csat)).toBe("ETF·ETN은 16:30 뒤 거래되지 않습니다");
  });

  it("평일 휴장일에는 마감 문구로 막지 않는다", () => {
    expect(regularOrderBlock(kst("2026-11-18T16:30:00"), ETF, { closedDays: ["20261118"], openOverrides: [] })).toBeNull();
  });
});
