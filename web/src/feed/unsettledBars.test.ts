import { describe, expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import { barSettledAtMs, samePrices } from "../lib/barClose";
import { officialStands, UnsettledBars } from "./unsettledBars";

const T = 1_798_416_000;
const bar = (t: number, c = 100): Bar => ({ t, o: 100, h: 110, l: 90, c, v: 10 });
const page = (bars: readonly Bar[]): BarsPage => ({ bars: [...bars], current: null }) as unknown as BarsPage;
const settledAt = barSettledAtMs(T, "1m");
const ledger = () => new UnsettledBars("1m", { same: samePrices, leftBehind: ({ bars }, t) => (bars.at(-1)?.t ?? 0) > t });

describe("확정을 기다리는 봉", () => {
  test("정산 시각 전에 물은 답으로는 판정하지 않는다", () => {
    const bars = ledger();
    expect(bars.holdUnlessSettled(bar(T), settledAt - 1)).toBe(false);
    expect(bars.judge(page([bar(T)]), settledAt - 1, T)).toEqual([]);
    expect(bars.nextCheckAtMs).toBe(settledAt);
  });

  test("정산 시각 뒤에 온 봉은 기다리지 않는다", () => {
    const bars = ledger();
    expect(bars.holdUnlessSettled(bar(T), settledAt)).toBe(true);
    expect(bars.nextCheckAtMs).toBeNull();
  });

  test("가장 새 봉은 값이 달라도 공식 봉으로 확정하고 한 번만 판정한다", () => {
    const bars = ledger();
    bars.hold(T, bar(T));
    expect(bars.judge(page([bar(T, 105)]), settledAt, T)).toEqual([{ kind: "confirmed", bar: bar(T, 105) }]);
    expect(bars.judge(page([bar(T, 105)]), settledAt, T)).toEqual([]);
  });

  test("지난 봉은 값이 같으면 확정하고 다르면 바꾼다", () => {
    const bars = ledger();
    bars.hold(T, bar(T));
    bars.hold(T + 60, bar(T + 60));
    expect(bars.judge(page([bar(T), bar(T + 60, 105)]), settledAt + 60_000, T + 120)).toEqual([
      { kind: "confirmed", bar: bar(T) },
      { kind: "replaced", from: T + 60 },
    ]);
  });

  test("공식 봉이 없으면 그 봉을 지나친 답이 올 때까지 기다린다", () => {
    const bars = ledger();
    bars.hold(T, bar(T));
    expect(bars.judge(page([bar(T - 60)]), settledAt, T)).toEqual([]);
    expect(bars.judge(page([bar(T + 60)]), settledAt, T)).toEqual([{ kind: "replaced", from: T }]);
  });

  test("보여 준 봉이 없으면 가장 새 봉일 때만 공식 봉이 그대로 선다", () => {
    expect(officialStands(bar(T), null, T)).toBe(true);
    expect(officialStands(bar(T), null, T + 60)).toBe(false);
  });
});
