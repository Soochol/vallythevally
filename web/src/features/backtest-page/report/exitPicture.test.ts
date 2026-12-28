import { expect, test } from "vitest";
import { domainOf, dotPath, exitScale, reasonCounts, snapped, tradeDots } from "./exitPicture";

const domain = { gainMax: 200, lossMax: 50, barsMax: 250 };
const size = { width: 620, height: 212 };

test.each([0, 0.5, 8, 20, 200, -0.5, -8, -50])("높이와 수익률은 서로 되돌린다: %s%", (pct) => {
  const scale = exitScale(domain, size);
  expect(scale.pctAt(scale.y(pct))).toBeCloseTo(pct, 8);
});

test.each([0, 1, 40, 250])("폭과 보유 봉 수는 서로 되돌린다: %s", (bars) => {
  const scale = exitScale(domain, size);
  expect(scale.barsAt(scale.x(bars))).toBeCloseTo(bars, 8);
});

test("허용 값의 끝은 그림 안에 있고 이익은 위, 손실은 아래다", () => {
  const scale = exitScale(domain, size);
  expect([scale.x(0), scale.y(0)]).toEqual([scale.left, scale.mid]);
  expect(scale.x(250)).toBe(scale.right);
  expect(scale.y(200)).toBeGreaterThan(0);
  expect(scale.y(-50)).toBeLessThan(size.height);
  expect(scale.y(8)).toBeLessThan(scale.mid);
  expect(scale.y(-8)).toBeGreaterThan(scale.mid);
});

test("자료가 허용 값보다 크면 눈금을 넓혀 점을 잘라 붙이지 않는다", () => {
  const dots = tradeDots({ returnPct: [640, -83.5, 3], barsHeld: [400, 2, 0] });
  const wide = domainOf(dots, domain);
  expect(wide).toEqual({ gainMax: 640, lossMax: 83.5, barsMax: 400 });
  const scale = exitScale(wide, size);
  for (const dot of dots) {
    expect(scale.pctAt(scale.y(dot.pct))).toBeCloseTo(dot.pct, 8);
    expect(scale.barsAt(scale.x(dot.bars))).toBeCloseTo(dot.bars, 8);
    expect(scale.y(dot.pct)).toBeGreaterThan(0);
    expect(scale.y(dot.pct)).toBeLessThan(size.height);
  }
});

test("점은 모든 매매의 수익률과 보유 봉 수 그대로다", () => {
  const columns = { returnPct: [1.25, -3, 1.25], barsHeld: [4, 7, 4] };
  expect(tradeDots(columns)).toEqual([{ pct: 1.25, bars: 4 }, { pct: -3, bars: 7 }, { pct: 1.25, bars: 4 }]);
  expect(dotPath(tradeDots(columns), exitScale(domain, size)).match(/M/g)).toHaveLength(3);
});

test("판 이유는 종류마다 센다", () => {
  expect(reasonCounts({ reasons: ["signal", "stop_loss", "take_profit"], reason: [0, 1, 1, 2, 0, 0] })).toEqual({ signal: 3, stop_loss: 2, take_profit: 1 });
});

test("끌어 놓은 값은 칸에 맞추고 범위를 넘지 않는다", () => {
  const stop = { low: 0.5, high: 50, step: 0.5 };
  expect([snapped(8.26, stop), snapped(-3, stop), snapped(900, stop)]).toEqual([8.5, 0.5, 50]);
});
