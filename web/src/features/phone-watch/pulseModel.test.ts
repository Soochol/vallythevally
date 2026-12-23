import { expect, test } from "vitest";
import { tableTintStrength } from "./model";
import { layoutPulse, type PulseQuote, pulseLeadOf } from "./pulseModel";

const quoteOf = (code: string, changeRate: number, tradedMillionWon: number): PulseQuote => ({ code, name: code, changeRate, tradedMillionWon });

test("많은 쪽을 문장으로 말하고 모두 같은 방향이면 모두라고 말한다", () => {
  const lead = (...rates: number[]) => pulseLeadOf(rates.map((changeRate) => ({ changeRate })));
  expect(lead(1, 2, -1)).toBe("3종목 가운데 2종목이 올랐습니다");
  expect(lead(1, -2, -1, 0)).toBe("4종목 가운데 2종목이 내렸습니다");
  expect(lead(1, 2)).toBe("2종목이 모두 올랐습니다");
  expect(lead(-1, -2)).toBe("2종목이 모두 내렸습니다");
  expect(lead(0, 0)).toBe("2종목이 모두 보합입니다");
});

test("오른 종목은 오른쪽, 내린 종목은 왼쪽에 놓고 거래대금이 클수록 크게 그린다", () => {
  const dots = layoutPulse([quoteOf("up", 5, 900), quoteOf("down", -5, 100), quoteOf("flat", 0, 400)], 360, 148);
  const at = (code: string) => dots.find((dot) => dot.code === code)!;
  expect(at("up").x).toBeGreaterThan(180);
  expect(at("down").x).toBeLessThan(180);
  expect(at("flat").x).toBe(180);
  expect(at("up").radius).toBeGreaterThan(at("flat").radius);
  expect(at("flat").radius).toBeGreaterThan(at("down").radius);
});

test("원은 그림 밖으로 나가지 않고 서로 겹치지 않는다", () => {
  const dots = layoutPulse(Array.from({ length: 28 }, (_, index) => quoteOf(String(index), (index % 7) - 1, 100 + index)), 336, 148);
  for (const [index, dot] of dots.entries()) {
    expect(dot.x - dot.radius).toBeGreaterThanOrEqual(0);
    expect(dot.x + dot.radius).toBeLessThanOrEqual(336);
    if (dot.changeRate > 0) expect(dot.x).toBeGreaterThan(168);
    if (dot.changeRate < 0) expect(dot.x).toBeLessThan(168);
    for (const other of dots.slice(index + 1)) expect(Math.hypot(dot.x - other.x, dot.y - other.y)).toBeGreaterThanOrEqual(dot.radius + other.radius);
  }
});

test("표의 바탕색은 등락률이 클수록 짙고 10%에서 멈춘다", () => {
  expect(tableTintStrength(0)).toBe(0);
  expect(tableTintStrength(-1)).toBe(tableTintStrength(1));
  expect(tableTintStrength(5)).toBeGreaterThan(tableTintStrength(1));
  expect(tableTintStrength(29)).toBe(tableTintStrength(10));
});
