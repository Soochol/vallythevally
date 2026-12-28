import { expect, test } from "vitest";
import type { PriceAlert } from "../../stores/priceAlerts";
import { nearestFirst, remainingTo } from "./nearestFirst";

const waiting = (id: string, code: string, price: number, side: "up" | "down") => ({ id, code, name: code, price, side }) as unknown as PriceAlert;

test("지금 가격에서 가까운 순서로 놓고 이미 지난 것은 맨 앞, 시세가 없는 것은 맨 뒤에 둔다", () => {
  const last: Readonly<Record<string, number>> = { A: 100, B: 200 };
  const alerts = [waiting("none", "C", 10, "up"), waiting("far", "A", 120, "up"), waiting("near", "B", 196, "down"), waiting("passed", "A", 90, "up")];
  expect(nearestFirst(alerts, (code) => last[code] ?? null).map((alert) => alert.id)).toEqual(["passed", "near", "far", "none"]);
});

test("내림 알림은 내려야 할 비율을 양수로 센다", () => {
  expect(remainingTo({ side: "down", price: 98 }, 100)).toBeCloseTo(2);
  expect(remainingTo({ side: "up", price: 98 }, 100)).toBeCloseTo(-2);
  expect(remainingTo({ side: "up", price: 98 }, null)).toBeNull();
});
