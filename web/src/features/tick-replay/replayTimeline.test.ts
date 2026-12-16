import { describe, expect, test } from "vitest";
import {
  clampSec,
  gapAt,
  gapRanges,
  ratioAtSec,
  secAtRatio,
  timelineRange,
  volumeMinutes,
} from "./replayTimeline";

const NINE = 9 * 60;

function meta(overrides: { covered?: [number, number][]; gapsMs?: [number, number][]; minutes?: { minute: number; volume: number }[] } = {}) {
  return {
    covered: overrides.covered ?? [[NINE, NINE + 30]],
    gapsMs: overrides.gapsMs ?? [],
    minutes: (overrides.minutes ?? []).map((m) => ({
      minute: m.minute,
      open: 1,
      high: 1,
      low: 1,
      close: 1,
      volume: m.volume,
      buyVol: 0,
      sellVol: 0,
    })),
  };
}

describe("timelineRange", () => {
  test("자료가 없으면 정규장 09:00~15:30을 보인다", () => {
    expect(timelineRange(undefined)).toEqual({ startSec: 9 * 3600, endSec: 15 * 3600 + 30 * 60 });
  });

  test("정규장 밖 수집 구간이 있으면 그만큼 넓히되 08:00 앞은 자르지 않는다", () => {
    const wide = timelineRange(meta({ covered: [[8 * 60 + 30, 16 * 60 + 10]] }));
    expect(wide).toEqual({ startSec: (8 * 60 + 30) * 60, endSec: (16 * 60 + 11) * 60 });
  });
});

describe("gapRanges와 gapAt", () => {
  test("gapsMs와 수집 구간 사이 빈틈을 합쳐 정렬한다", () => {
    const value = meta({ covered: [[NINE, NINE + 9], [NINE + 20, NINE + 40]], gapsMs: [[(NINE + 3) * 60_000, (NINE + 4) * 60_000]] });
    expect(gapRanges(value)).toEqual([
      { startSec: (NINE + 3) * 60, endSec: (NINE + 4) * 60 },
      { startSec: (NINE + 10) * 60, endSec: (NINE + 20) * 60 },
    ]);
  });

  test("겹치는 구간은 하나로 합친다", () => {
    const value = meta({ covered: [[NINE, NINE + 40]], gapsMs: [[100_000, 200_000], [150_000, 300_000]] });
    expect(gapRanges(value)).toEqual([{ startSec: 100, endSec: 300 }]);
  });

  test("gapAt은 끊긴 분 범위를 돌려주고 경계 끝은 포함하지 않는다", () => {
    const value = meta({ covered: [[NINE, NINE + 9], [NINE + 20, NINE + 40]] });
    expect(gapAt(value, (NINE + 10) * 60)).toEqual({ startMinute: NINE + 10, endMinute: NINE + 19 });
    expect(gapAt(value, (NINE + 20) * 60)).toBeNull();
    expect(gapAt(value, (NINE + 9) * 60 + 59)).toBeNull();
    expect(gapAt(undefined, 100)).toBeNull();
  });
});

describe("volumeMinutes", () => {
  const range = { startSec: NINE * 60, endSec: (NINE + 30) * 60 };
  const value = meta({
    minutes: [
      { minute: NINE, volume: 100 },
      { minute: NINE + 1, volume: 0 },
      { minute: NINE + 2, volume: 300 },
      { minute: NINE + 5, volume: 500 },
      { minute: NINE + 40, volume: 900 },
    ],
  });

  test("재생 시각이 없으면 구간 안 거래량 있는 분만 돌려준다", () => {
    expect(volumeMinutes(value, range, null).map((p) => p.minute)).toEqual([NINE, NINE + 2, NINE + 5]);
  });

  test("틱 재생 중에는 지금 분과 이후 분의 거래량을 내놓지 않는다", () => {
    expect(volumeMinutes(value, range, (NINE + 2) * 60 + 59).map((p) => p.minute)).toEqual([NINE]);
    expect(volumeMinutes(value, range, (NINE + 5) * 60).map((p) => p.minute)).toEqual([NINE, NINE + 2]);
    expect(volumeMinutes(value, range, (NINE + 6) * 60).map((p) => p.minute)).toEqual([NINE, NINE + 2, NINE + 5]);
    expect(volumeMinutes(value, range, NINE * 60)).toEqual([]);
  });

  test("meta가 없으면 빈 목록이다", () => {
    expect(volumeMinutes(undefined, range, null)).toEqual([]);
  });
});

describe("시각과 비율 변환", () => {
  const range = { startSec: 1000, endSec: 2000 };

  test("clampSec은 구간 안 마지막 초까지만 허용한다", () => {
    expect(clampSec(500, range)).toBe(1000);
    expect(clampSec(5000, range)).toBe(1999);
    expect(clampSec(1500, range)).toBe(1500);
  });

  test("secAtRatio와 ratioAtSec은 서로 되돌릴 수 있다", () => {
    expect(secAtRatio(0, range)).toBe(1000);
    expect(secAtRatio(0.5, range)).toBe(1500);
    expect(secAtRatio(1, range)).toBe(1999);
    expect(secAtRatio(-1, range)).toBe(1000);
    expect(ratioAtSec(1500, range)).toBe(0.5);
    expect(ratioAtSec(0, range)).toBe(0);
    expect(ratioAtSec(9999, range)).toBe(1);
  });
});
