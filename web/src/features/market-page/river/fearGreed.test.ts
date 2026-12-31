import { describe, expect, test } from "vitest";
import type { MarketFearGreedReadings } from "../../../api/generated/MarketFearGreedReadings";
import { bandOf, dayBefore, gaugeSpot, moodColor, GAUGE, MOOD_READINGS, moodStory, oddMonthTicks } from "./fearGreed";

const readings: MarketFearGreedReadings = {
  trendPct: { score: 20, value: -16 },
  newExtremes: { score: 59, highs: 17.2, lows: 25.8 },
  risingMoneyPct: { score: 46, value: 57.1 },
  volatilityPct: { score: 80, value: 38.4 },
  leverageTimes: { score: 62, value: 2.5 },
  overTreasuryPct: { score: 32, value: -3.4 },
  creditGrowthPct: { score: 80, value: 7.2 },
};

describe("공포와 탐욕", () => {
  test("보이는 숫자와 이름이 서로 맞는다", () => {
    expect([0, 24.4, 24.6, 44.9, 54.4, 55, 74.6, 100].map((score) => bandOf(score).label)).toEqual(["극단적 공포", "극단적 공포", "공포", "중립", "중립", "탐욕", "극단적 탐욕", "극단적 탐욕"]);
  });

  test("공포 쪽은 내림 색, 탐욕 쪽은 오름 색으로 짙어진다", () => {
    expect(moodColor(10)).toContain("var(--down) 100%");
    expect(moodColor(66)).toContain("var(--up) 50%");
    expect(moodColor(50)).toContain(" 0%");
  });

  test("지난 점수는 그날이나 그 앞 거래일의 것이고, 그만큼 오래된 날이 없으면 비운다", () => {
    const days = ["2026-11-27", "2026-11-30", "2026-12-29", "2026-12-30"].map((date, at) => ({ date, score: at, kospi: 1, readings }));
    expect(dayBefore(days, 1)?.date).toBe("2026-12-29");
    expect(dayBefore(days, 31)?.date).toBe("2026-11-27");
    expect(dayBefore(days, 365)).toBeNull();
    expect(dayBefore([], 1)).toBeNull();
  });

  test("한 문장은 오늘과 한 달 전을 견주어 말한다", () => {
    expect([[54, 23], [50, 70], [50, 50], [20, 30], [30, 60], [80, 70], [60, 40], [50, null]].map(([now, before]) => moodStory(now!, before!))).toEqual([
      "한 달 만에 공포에서 벗어났습니다", "한 달 만에 탐욕이 식었습니다", "공포도 탐욕도 아닙니다", "공포가 이어지고 있습니다",
      "시장이 겁을 먹었습니다", "탐욕이 이어지고 있습니다", "시장이 욕심을 내고 있습니다", "공포도 탐욕도 아닙니다",
    ]);
  });

  test("재료마다 순위를 매긴 값을 읽어 준다", () => {
    expect(MOOD_READINGS.map(({ detail }) => detail(readings))).toEqual([
      "코스피가 125일 평균보다 16.0% 낮음", "5일 평균 신고가 17 · 신저가 26", "최근 거래대금의 57%가 오른 종목", "20일 변동성 연 38% · 1년 중 낮은 편",
      "레버리지 거래대금이 2.5배", "20일 동안 주식이 3.4%p 뒤짐", "신용융자 20일 동안 +7.2%",
    ]);
  });

  test("홀수 달이 시작하는 날에만 달 이름을 단다", () => {
    const days = ["2026-01-30", "2026-02-02", "2026-03-02", "2026-03-03", "2026-04-01", "2026-05-04"].map((date) => ({ date, score: 1, kospi: 1, readings }));
    expect(oddMonthTicks(days)).toEqual([{ month: 3, at: 2 }, { month: 5, at: 5 }]);
  });

  test("0점은 왼쪽 끝, 50점은 꼭대기, 100점은 오른쪽 끝에 놓인다", () => {
    expect(gaugeSpot(0, GAUGE.radius).x).toBeCloseTo(GAUGE.centerX - GAUGE.radius);
    expect(gaugeSpot(50, GAUGE.radius).y).toBeCloseTo(GAUGE.centerY - GAUGE.radius);
    expect(gaugeSpot(100, GAUGE.radius).x).toBeCloseTo(GAUGE.centerX + GAUGE.radius);
  });
});
