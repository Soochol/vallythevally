import { expect, test } from "vitest";
import type { EtfPremiumRow } from "../../../api/generated/EtfPremiumRow";
import { inScope, placePremiumDots, premiumText } from "./premiumPlot";

const row = (code: string, name: string, premiumBps: number, marketCapWon = 1e11): EtfPremiumRow => ({ code, name, premiumBps, marketCapWon, closePrice: 10_000, nav: 10_000 });

test("해외 자산과 합성 ETF를 국내와 가른다", () => {
  const rows = [row("1", "KODEX 200", 0), row("2", "TIGER 미국S&P500", 10), row("3", "KODEX CD금리액티브(합성)", 1)];
  expect(inScope(rows, "abroad").map(({ code }) => code)).toEqual(["2", "3"]);
  expect(inScope(rows, "domestic").map(({ code }) => code)).toEqual(["1"]);
  expect(inScope(rows, "all")).toHaveLength(3);
});

test("동그라미는 서로 겹치지 않고 비싼 ETF가 오른쪽에 있다", () => {
  const rows = [row("큰 ETF", "KODEX 200", 0, 2e13), ...Array.from({ length: 120 }, (_, index) => row(String(index), "KODEX 200", (index % 40) - 20, 1e11 * (1 + (index % 7))))];
  const dots = placePremiumDots(rows, 1200, 380);
  for (const [index, dot] of dots.entries()) {
    for (const other of dots.slice(index + 1)) expect(Math.hypot(dot.x - other.x, dot.y - other.y)).toBeGreaterThanOrEqual(dot.radius + other.radius);
  }
  const placed = new Map(dots.map((dot) => [dot.row.code, dot.x]));
  expect(placed.get("39")!).toBeGreaterThan(placed.get("0")!);
});

test("한곳에 몰려 자리가 모자라면 겹치는 대신 모두 작아진다", () => {
  const crowd = Array.from({ length: 400 }, (_, index) => row(String(index), "KODEX 200", index % 5));
  const dots = placePremiumDots(crowd, 1200, 380);
  expect(dots).toHaveLength(400);
  expect(dots.every(({ y, radius }) => Math.abs(y) + radius <= 190)).toBe(true);
  expect(dots[0]!.radius).toBeLessThan(22);
});

test("벌어진 정도를 말로 적는다", () => {
  expect([125, -40, 0].map(premiumText)).toEqual(["순자산가치보다 1.25% 비쌈", "순자산가치보다 0.40% 쌈", "순자산가치와 같음"]);
});
