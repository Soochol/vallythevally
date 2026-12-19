import { describe, expect, it } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import { sparkOf } from "./indexSpark";

const DAY = "2026-11-09";
const OPEN = Date.parse(`${DAY}T09:00:00+09:00`) / 1000;
const bar = (minutes: number, c: number): Bar => ({ t: OPEN + minutes * 60, o: c, h: c, l: c, c, v: 0 }) as Bar;

describe("sparkOf", () => {
  it("봉이 없으면 선이 없다", () => {
    expect(sparkOf([], DAY, 100, 88, 36)).toBeNull();
  });

  it("장 시간 밖의 봉은 버리고 기준선 위치를 함께 준다", () => {
    const spark = sparkOf([bar(-30, 50), bar(0, 100), bar(195, 110)], DAY, 100, 90, 40)!;
    expect(spark.path).toBe("M0.0 40.0 L45.0 0.0");
    expect(spark.baseY).toBe(40);
  });

  it("값이 모두 같으면 가운데 가로선이다", () => {
    const spark = sparkOf([bar(0, 100), bar(390, 100)], DAY, 100, 90, 40)!;
    expect(spark.path).toBe("M0.0 20.0 L90.0 20.0");
  });
});
