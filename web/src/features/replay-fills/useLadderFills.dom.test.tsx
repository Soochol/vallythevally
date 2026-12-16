// @vitest-environment happy-dom
import { renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { ReplayFill } from "../../journal/replayFills";
import { useLadderFills } from "./useLadderFills";
import type { FillAccount, ReplayMoment } from "./useReplayFills";

const day = vi.hoisted(() => ({ fills: [] as readonly ReplayFill[] }));

vi.mock("./useReplayFills", () => ({
  useReplayDayFills: () => ({ fills: day.fills, clock: "fill" as const }),
  useReplayHolding: () => null,
}));

const CODE = "005930" as SymbolCode;
const ACCOUNT: FillAccount = { ref: "a", broker: "kiwoom" };
const at = (secondOfDay: number): ReplayMoment => ({ date: "20261109", today: "20261109", secondOfDay });
const fill = (secondOfDay: number, quantity: number): ReplayFill => ({ side: "buy", price: 70_000, quantity, secondOfDay });

test("틱 재생으로 시각이 나아가도 체결 집합이 같으면 같은 참조를 돌려주고 체결이 늘면 새 값이다", () => {
  day.fills = [fill(33_000, 5), fill(34_000, 2)];
  const { result, rerender } = renderHook(({ moment }) => useLadderFills(CODE, moment, ACCOUNT, "stock"), { initialProps: { moment: at(33_500) as ReplayMoment | null } });
  const first = result.current;
  expect(first?.byPrice.get(70_000)).toEqual({ buy: 5, sell: 0 });
  for (const second of [33_600, 33_700, 33_999]) {
    rerender({ moment: at(second) });
    expect(result.current).toBe(first);
  }
  rerender({ moment: at(34_000) });
  expect(result.current).not.toBe(first);
  expect(result.current?.byPrice.get(70_000)).toEqual({ buy: 7, sell: 0 });
});

test("시각이 체결 앞이거나 복기가 아니면 null이다", () => {
  day.fills = [fill(33_000, 5)];
  const { result, rerender } = renderHook(({ moment }) => useLadderFills(CODE, moment, ACCOUNT, "stock"), { initialProps: { moment: at(32_999) as ReplayMoment | null } });
  expect(result.current).toBeNull();
  rerender({ moment: at(33_000) });
  expect(result.current).not.toBeNull();
  rerender({ moment: null });
  expect(result.current).toBeNull();
});
