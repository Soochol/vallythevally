import { describe, expect, it } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import { indexSparkOf } from "./indexBars";

const OPEN = Date.parse("2026-12-17T09:00:00+09:00") / 1000;
const bar = (t: number, c: number): Bar => ({ t, o: c, h: c, l: c, c, v: 0 });

describe("indexSparkOf", () => {
  it("마지막 봉이 있는 날의 정규장 분봉만 쓰고, 가로는 09:00~15:30, 세로는 전일 종가를 포함한 범위다", () => {
    const yesterday = bar(OPEN - 86_400 + 600, 1);
    const spark = indexSparkOf([yesterday, bar(OPEN, 100), bar(OPEN + 11_700, 110), bar(OPEN + 23_400, 105)], 90);
    expect(spark).toEqual({ points: "0,50 50,4 100,27", baseY: 96 });
  });

  it("분봉이 두 개보다 적으면 선을 그리지 않는다", () => {
    expect(indexSparkOf([], 100)).toBeNull();
    expect(indexSparkOf([bar(OPEN, 100)], 100)).toBeNull();
  });

  it("값이 모두 같으면 가운데가 아닌 위쪽 기준선에 눕는다", () => {
    expect(indexSparkOf([bar(OPEN, 100), bar(OPEN + 60, 100)], 100)).toEqual({ points: "0,4 0.26,4", baseY: 4 });
  });
});
