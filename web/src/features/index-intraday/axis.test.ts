import { expect, test } from "vitest";
import { clampLabelX, computeTimeDomain, computeTimeTicks, computeYDomain, computeYTicks, decimatePoints, formatYTicks, REGULAR_END, REGULAR_START, TIME_LABEL_WIDTH, timeLabelsOverlap } from "./axis";

test("시간축은 기본 범위와 실제 자료 범위의 합집합을 써 수능일 연장 시간도 담는다", () => {
  expect(computeTimeDomain([540, 600, 930])).toEqual({ min: REGULAR_START, max: REGULAR_END });
  expect(computeTimeDomain([600, 990])).toEqual({ min: REGULAR_START, max: 990 });
});

const PLOT_LEFT = 46;
const RIGHT_RESERVE = 62;

function ticksFor(domain: { min: number; max: number }, canvasWidth: number, plotLeft = PLOT_LEFT) {
  const plotWidth = canvasWidth - plotLeft - RIGHT_RESERVE;
  return computeTimeTicks(domain, plotLeft, plotWidth, canvasWidth);
}

const WIDTHS = [280, 320, 360, 420, 520, 720, 1000] as const;
const DOMAINS = [
  { name: "정규", domain: { min: REGULAR_START, max: REGULAR_END } },
  { name: "수능일", domain: { min: REGULAR_START, max: 990 } },
  { name: "수능일", domain: { min: REGULAR_START, max: 990 } },
] as const;

for (const width of WIDTHS) {
  for (const { name, domain } of DOMAINS) {
    test(`${name} 시간축 눈금은 ${width}px 캔버스에서 라벨이 서로 겹치지 않고 캔버스 밖으로 잘리지 않는다`, () => {
      const ticks = ticksFor(domain, width, width >= 420 ? PLOT_LEFT : 6);
      const half = TIME_LABEL_WIDTH / 2;
      for (let i = 1; i < ticks.length; i++) {
        expect(timeLabelsOverlap(ticks[i - 1]!.labelX, ticks[i]!.labelX)).toBe(false);
      }
      for (const tick of ticks) {
        expect(tick.labelX - half).toBeGreaterThanOrEqual(0);
        expect(tick.labelX + half).toBeLessThanOrEqual(width);
      }
    });
  }
}

test("주요 기준 시각 09:00·12:00·15:30은 모든 폭에서 항상 포함한다", () => {
  for (const width of WIDTHS) {
    const minutes = ticksFor({ min: REGULAR_START, max: REGULAR_END }, width).map((tick) => tick.minute);
    expect(minutes).toContain(REGULAR_START);
    expect(minutes).toContain(720);
    expect(minutes).toContain(REGULAR_END);
  }
});

test("넓어지면 더 많은 시간 눈금을 보인다", () => {
  const domain = { min: REGULAR_START, max: REGULAR_END };
  expect(ticksFor(domain, 1000).length).toBeGreaterThan(ticksFor(domain, 360).length);
});

test("호버 시간 배지와 겹치는 눈금은 걸러낼 수 있다", () => {
  const ticks = ticksFor({ min: REGULAR_START, max: REGULAR_END }, 520);
  const badgeX = clampLabelX(ticks[1]!.x + 5, 520);
  const kept = ticks.filter((tick) => !timeLabelsOverlap(tick.labelX, badgeX));
  expect(kept).not.toContain(ticks[1]);
  for (const tick of kept) expect(Math.abs(tick.labelX - badgeX)).toBeGreaterThanOrEqual(TIME_LABEL_WIDTH);
});

test("Y축은 0%를 포함해 자료에 맞추고 한쪽으로 치우친 날 0%선을 반대쪽 끝 20% 안에 둔다", () => {
  const zeroFromBottom = (values: number[]) => {
    const { min, max } = computeYDomain(values);
    return (0 - min) / (max - min);
  };
  expect(zeroFromBottom([1.0, 2.0])).toBeGreaterThan(0);
  expect(zeroFromBottom([1.0, 2.0])).toBeLessThan(0.2);
  expect(zeroFromBottom([-1.0, -2.0])).toBeGreaterThan(0.8);
  expect(zeroFromBottom([-1.0, -2.0])).toBeLessThan(1);
  const mixed = computeYDomain([-0.7, 1.0]);
  expect(mixed.min).toBeLessThan(-0.7);
  expect(mixed.max).toBeGreaterThan(1.0);
});

test("Y축 눈금 글자는 간격에 필요한 소수 자릿수를 함께 쓴다", () => {
  expect(formatYTicks([-0.25, 0, 0.25, 0.5])).toEqual(["-0.25", "0%", "+0.25", "+0.50"]);
  expect(formatYTicks([-0.5, 0, 0.5, 1])).toEqual(["-0.5", "0%", "+0.5", "+1.0"]);
  expect(formatYTicks([0, 1, 2])).toEqual(["0%", "+1", "+2"]);
});

test("Y축 눈금은 0을 포함하고 6개 이하 간격을 고른다", () => {
  const ticks = computeYTicks({ min: -1.1, max: 1.1 });
  expect(ticks).toContain(0);
  expect(ticks.length).toBeLessThanOrEqual(6);
  expect(ticks.length).toBeGreaterThanOrEqual(3);
});

test("1000점을 넘으면 열마다 최소·최대를 유지해 간추린다", () => {
  const many = Array.from({ length: 1200 }, (_, i) => ({
    minute: 540 + i,
    close: 2600 + Math.sin(i / 20) * 10,
    change: Math.sin(i / 20) * 10,
    pct: Math.sin(i / 20),
  }));
  const slim = decimatePoints(many, 200);
  expect(slim.length).toBeLessThanOrEqual(400);
  expect(slim.length).toBeGreaterThan(200);
});
