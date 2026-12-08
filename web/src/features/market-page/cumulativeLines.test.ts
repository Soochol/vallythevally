import { describe, expect, it } from "vitest";
import type { MarketOverviewIntradayPoint } from "../../api/generated/MarketOverviewIntradayPoint";
import {
  cumulativeLines,
  extendedBands,
  futuresLinePath,
  futuresValueAt,
  lastFuturesValue,
  lastValues,
  linePath,
  nearestTime,
  spreadLabels,
  valuesAt,
  yFraction,
  zeroY,
} from "./cumulativeLines";

const point = (
  at: number,
  individual: number | null,
  foreign: number | null,
  institution: number | null,
  program: number | null,
  futuresForeign?: number,
) =>
  ({
    at,
    individualEok: individual,
    foreignEok: foreign,
    institutionEok: institution,
    programEok: program,
    ...(futuresForeign === undefined ? {} : { futuresForeignEok: futuresForeign }),
  }) as unknown as MarketOverviewIntradayPoint;

const POINTS = [point(120, 100, -50, null, 10), point(0, 0, 0, 0, 0), point(60, 40, -20, 30, null), point(180, 300, -200, 80, 40)];

describe("cumulativeLines", () => {
  it("표본이 없으면 선이 없다", () => {
    expect(cumulativeLines([])).toBeNull();
  });
  it("시각 순으로 정렬하고 네 주체가 한 축을 쓴다", () => {
    const lines = cumulativeLines(POINTS)!;
    expect([lines.from, lines.to, lines.min, lines.max]).toEqual([0, 180, -200, 300]);
    expect(lines.series.individual[0]!.map((p) => p.at)).toEqual([0, 60, 120, 180]);
  });
  it("그 분에 실패한 값은 선을 끊는다", () => {
    const lines = cumulativeLines(POINTS)!;
    expect(lines.series.institution.map((segment) => segment.map((p) => p.at))).toEqual([[0, 60], [180]]);
    expect(lines.series.program.map((segment) => segment.map((p) => p.at))).toEqual([[0], [120, 180]]);
  });
  it("경로는 틀 안에서 위쪽이 큰 값이다", () => {
    const lines = cumulativeLines(POINTS)!;
    const frame = { width: 180, height: 100 };
    expect(linePath(lines, "individual", frame)).toBe("M0.0 60.0 L60.0 52.0 L120.0 40.0 L180.0 0.0");
    expect(zeroY(lines, frame)).toBeCloseTo(60, 5);
  });
  it("겹치기를 끄면 현물이 모두 null인 선물 전용 시각을 건너뛰어 x축을 유지한다", () => {
    const withFutures = [
      point(525 * 60, null, null, null, null, 80),
      point(540 * 60, 10, 50, -60, 20, 120),
      point(930 * 60, 30, 180, -210, 90, 400),
      point(970 * 60, null, null, null, null, 460),
    ];
    const spotOnly = cumulativeLines(withFutures)!;
    expect([spotOnly.from, spotOnly.to]).toEqual([540 * 60, 930 * 60]);
    expect(spotOnly.futuresForeign).toEqual([]);
    expect(spotOnly.max).toBe(180);

    const onlyFutures = [point(525 * 60, null, null, null, null, 80)];
    expect(cumulativeLines(onlyFutures)).toBeNull();
  });
  it("겹치기를 켜면 08:45~16:10으로 축을 넓히고 연장 띠와 선물 경로를 계산한다", () => {
    const withFutures = [
      point(525 * 60, null, null, null, null, 80),
      point(540 * 60, 10, 50, -60, 20, 120),
      point(930 * 60, 30, 180, -210, 90, 400),
      point(970 * 60, null, null, null, null, 460),
    ];
    const overlay = cumulativeLines(withFutures, { includeFutures: true })!;
    expect([overlay.from, overlay.to]).toEqual([525 * 60, 970 * 60]);
    expect(overlay.max).toBe(460);
    expect(lastFuturesValue(overlay)).toBe(460);
    expect(futuresValueAt(overlay, 525 * 60)).toBe(80);
    expect(nearestTime(overlay, 969 * 60)).toBe(970 * 60);
    expect(futuresLinePath(overlay, { width: 445, height: 100 })).toMatch(/^M0\.0 .+ L445\.0 0\.0$/);
    const bands = extendedBands(overlay, { width: 445, height: 100 });
    expect(bands).toEqual([
      { x: 0, width: 15 },
      { x: 405, width: 40 },
    ]);
  });
});

describe("선 끝 이름표와 포인터 값", () => {
  it("가장 가까운 시각의 네 값을 돌려준다", () => {
    const lines = cumulativeLines(POINTS)!;
    expect(nearestTime(lines, 70)).toBe(60);
    expect(valuesAt(lines, 60)).toEqual({ individual: 40, foreign: -20, institution: 30, program: null });
  });
  it("마지막 값과 세로 위치를 돌려준다", () => {
    const lines = cumulativeLines(POINTS)!;
    expect(lastValues(lines)).toEqual({ individual: 300, foreign: -200, institution: 80, program: 40 });
    expect(yFraction(lines, 300)).toBe(0);
    expect(yFraction(lines, -200)).toBe(1);
  });
  it("가까운 이름표는 간격을 벌리고 틀 안에 둔다", () => {
    expect(spreadLabels([0.5, 0.51, 0.9], 0.1)).toEqual([0.5, 0.6, 0.9]);
    const crowded = spreadLabels([0.98, 0.99, 1], 0.1);
    expect(crowded.every((value) => value >= 0 && value <= 1)).toBe(true);
    expect(Math.min(...crowded.slice(1).map((v, i) => v - crowded[i]!))).toBeGreaterThanOrEqual(0.0999);
  });
});
