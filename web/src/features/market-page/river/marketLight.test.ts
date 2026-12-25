import { describe, expect, it } from "vitest";
import { marketLightShape } from "./marketLight";

const pointsOf = (shape: string) => shape.slice("polygon(".length, -1).split(", ");

describe("marketLightShape", () => {
  it("고른 지수 아래에서 시작해 업종 기둥의 양 끝에서 끝난다", () => {
    const points = pointsOf(marketLightShape("kospi"));
    expect(points[0]).toBe("calc(4% + (50% - var(--rv-column) / 2) * 0) 0%");
    expect(points[points.length - 1]).toBe("calc(46% + (50% + var(--rv-column) / 2) * 0) 0%");
    expect(points).toContain("calc(0% + (50% - var(--rv-column) / 2) * 1) 100%");
    expect(points).toContain("calc(0% + (50% + var(--rv-column) / 2) * 1) 100%");
  });

  it("두 시장의 꼭짓점 수가 같아 한 모양에서 다른 모양으로 이어서 움직인다", () => {
    expect(pointsOf(marketLightShape("kosdaq"))).toHaveLength(pointsOf(marketLightShape("kospi")).length);
  });
});
