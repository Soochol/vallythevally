import { describe, expect, test } from "vitest";
import { formatDelayAge, formatPhoneHeatmapStatus } from "./phoneStatus";

const KST_10_00 = Date.UTC(2026, 10, 9, 1, 0, 0) / 1000;
const KST_13_24 = Date.UTC(2026, 10, 9, 4, 24, 0) / 1000;
const KST_15_30 = Date.UTC(2026, 10, 9, 6, 30, 0) / 1000;

function countClockMatches(text: string): number {
  return text.match(/\b\d{2}:\d{2}\b/g)?.length ?? 0;
}

describe("formatDelayAge", () => {
  test("분·시간·일 단위로 지연 경과를 표현한다", () => {
    expect(formatDelayAge(61)).toBe("1분 전");
    expect(formatDelayAge(1800)).toBe("30분 전");
    expect(formatDelayAge(3599)).toBe("59분 전");
    expect(formatDelayAge(3600)).toBe("1시간 전");
    expect(formatDelayAge(7200)).toBe("2시간 전");
    expect(formatDelayAge(86_400)).toBe("1일 전");
  });
});

describe("formatPhoneHeatmapStatus", () => {
  test("신선한 장중 시세는 ok 톤과 KST 시각 한 번만 표시한다", () => {
    const result = formatPhoneHeatmapStatus({
      receivedAt: KST_13_24,
      now: KST_13_24 + 60,
      failed: false,
      marketClosed: false,
    });
    expect(result).toEqual({ tone: "ok", text: "13:24" });
    expect(countClockMatches(result!.text)).toBe(1);
  });

  test("지연된 장중 시세(분 단위)는 warn 톤과 시각·지연 상태를 띄어 한 번씩만 표시한다", () => {
    const result = formatPhoneHeatmapStatus({
      receivedAt: KST_10_00,
      now: KST_10_00 + 30 * 60,
      failed: false,
      marketClosed: false,
    });
    expect(result).toEqual({ tone: "warn", text: "10:00 · 30분 전" });
    expect(countClockMatches(result!.text)).toBe(1);
  });

  test("지연된 장중 시세(시간 단위)는 warn 톤과 시각·시간 경과를 표시한다", () => {
    const result = formatPhoneHeatmapStatus({
      receivedAt: KST_10_00,
      now: KST_10_00 + 60 * 60,
      failed: false,
      marketClosed: false,
    });
    expect(result).toEqual({ tone: "warn", text: "10:00 · 1시간 전" });
    expect(countClockMatches(result!.text)).toBe(1);
  });

  test("실패 상태에서 마지막 시각이 있으면 받기 실패와 시각을 띄어 한 번씩만 표시한다", () => {
    const result = formatPhoneHeatmapStatus({
      receivedAt: KST_10_00,
      now: KST_10_00 + 1800,
      failed: true,
      marketClosed: false,
    });
    expect(result).toEqual({ tone: "warn", text: "받지 못함 · 10:00" });
    expect(countClockMatches(result!.text)).toBe(1);
  });

  test("실패 상태에서 받은 시각이 없으면 받기 실패만 표시한다", () => {
    expect(
      formatPhoneHeatmapStatus({
        receivedAt: null,
        now: KST_10_00,
        failed: true,
        marketClosed: false,
      }),
    ).toEqual({ tone: "warn", text: "받지 못함" });
  });

  test("장 마감 상태는 closed 톤으로 시각 유무에 따라 표시한다", () => {
    const withTime = formatPhoneHeatmapStatus({
      receivedAt: KST_15_30,
      now: KST_15_30 + 3600,
      failed: false,
      marketClosed: true,
    });
    expect(withTime).toEqual({ tone: "closed", text: "장 마감 15:30" });
    expect(countClockMatches(withTime!.text)).toBe(1);

    expect(
      formatPhoneHeatmapStatus({
        receivedAt: null,
        now: KST_15_30,
        failed: false,
        marketClosed: true,
      }),
    ).toEqual({ tone: "closed", text: "장 마감" });
  });

  test("장중 아직 받은 시각이 없고 실패도 아니면 null을 돌려 빈 상태를 그리지 않는다", () => {
    expect(
      formatPhoneHeatmapStatus({
        receivedAt: null,
        now: KST_13_24,
        failed: false,
        marketClosed: false,
      }),
    ).toBeNull();
  });
});
