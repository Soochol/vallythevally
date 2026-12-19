// @vitest-environment happy-dom
import { renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { FillClock, ReplayFill } from "../../journal/replayFills";
import { windowId } from "../../layout/kinds";
import { DEFAULT_PLAYBACK_PREFS, type GroupReplay } from "../../stores/replay";
import { replaySpeedOf } from "../tick-replay/scope";
import { useLadderFills, useLadderFillSummary, useLadderFillsWithSummary } from "./useLadderFills";
import type { FillAccount, ReplayMoment } from "./useReplayFills";

const day = vi.hoisted(() => ({ fills: [] as readonly ReplayFill[], clock: "fill" as FillClock, calls: 0 }));

vi.mock("./useReplayFills", () => ({
  useReplayDayFills: () => {
    day.calls += 1;
    return { fills: day.fills, clock: day.clock };
  },
  useReplayHolding: () => null,
}));

const CODE = "005930" as SymbolCode;
const ACCOUNT: FillAccount = { ref: "a", broker: "kiwoom" };
const at = (secondOfDay: number): ReplayMoment => ({ date: "20261109", today: "20261109", secondOfDay });
const fill = (secondOfDay: number, quantity: number, side: "buy" | "sell" = "buy"): ReplayFill => ({ side, price: 70_000, quantity, secondOfDay });

test("체결 시각 t에서 보이고 t + window에는 사라지며 앞뒤로 같은 시각으로 돌아오면 같은 값이다", () => {
  day.clock = "fill";
  day.fills = [fill(33_000, 5), fill(34_000, 2)];
  const { result, rerender } = renderHook(({ moment, speed }) => useLadderFills(CODE, moment, ACCOUNT, "stock", speed), {
    initialProps: { moment: at(32_999) as ReplayMoment | null, speed: 1 },
  });
  expect(result.current).toBeNull();

  rerender({ moment: at(33_000), speed: 1 });
  expect(result.current?.byPrice.get(70_000)).toEqual({ buy: { quantity: 5, opacity: 1 }, sell: null });

  rerender({ moment: at(33_001), speed: 1 });
  const atPlusOne = result.current;
  expect(atPlusOne?.byPrice.get(70_000)).toEqual({ buy: { quantity: 5, opacity: 0.75 }, sell: null });

  rerender({ moment: at(33_003), speed: 1 });
  expect(result.current).toBeNull();

  rerender({ moment: at(33_001), speed: 1 });
  expect(result.current).toEqual(atPlusOne);

  rerender({ moment: at(33_008), speed: 10 });
  expect(result.current?.byPrice.get(70_000)).toEqual({ buy: { quantity: 5, opacity: 0.333 }, sell: null });
  rerender({ moment: at(33_009), speed: 10 });
  expect(result.current).toBeNull();

  rerender({ moment: null, speed: 1 });
  expect(result.current).toBeNull();
});

test("useLadderFillSummary는 복기 시각까지의 당일 누적 수량·건수를 안정된 참조로 돌려준다", () => {
  day.clock = "fill";
  day.fills = [fill(33_000, 5, "buy"), fill(33_010, 3, "sell"), fill(33_020, 4, "sell")];
  const { result, rerender } = renderHook(({ moment }) => useLadderFillSummary(CODE, moment, ACCOUNT), {
    initialProps: { moment: at(32_999) as ReplayMoment | null },
  });
  expect(result.current).toBeNull();

  rerender({ moment: at(33_000) });
  const first = result.current;
  expect(first).toEqual({ buy: { quantity: 5, count: 1 }, sell: { quantity: 0, count: 0 }, note: null });

  rerender({ moment: at(33_005) });
  expect(result.current).toBe(first);

  rerender({ moment: at(33_020) });
  expect(result.current).toEqual({ buy: { quantity: 5, count: 1 }, sell: { quantity: 7, count: 2 }, note: null });

  day.clock = "order";
  rerender({ moment: at(33_021) });
  expect(result.current?.note).toBe("주문 시각 기준");

  rerender({ moment: null });
  expect(result.current).toBeNull();
});

test("useLadderFillsWithSummary는 하루 체결을 한 번만 구독해 잔상과 누적을 안정된 참조로 돌려준다", () => {
  day.clock = "fill";
  day.fills = [fill(33_000, 5, "buy"), fill(33_010, 3, "sell")];
  day.calls = 0;
  const { result, rerender } = renderHook(
    ({ ladderMoment, summaryMoment, speed }) => useLadderFillsWithSummary(CODE, ladderMoment, summaryMoment, ACCOUNT, "stock", speed),
    { initialProps: { ladderMoment: at(33_001) as ReplayMoment | null, summaryMoment: at(33_001) as ReplayMoment | null, speed: 1 } },
  );
  expect(day.calls).toBe(1);
  const first = result.current;
  expect(first.fills?.byPrice.get(70_000)).toEqual({ buy: { quantity: 5, opacity: 0.75 }, sell: null });
  expect(first.summary).toEqual({ buy: { quantity: 5, count: 1 }, sell: { quantity: 0, count: 0 }, note: null });

  rerender({ ladderMoment: null, summaryMoment: at(33_002), speed: 1 });
  expect(day.calls).toBe(2);
  expect(result.current.fills).toBeNull();
  expect(result.current.summary).toBe(first.summary);
});

test("replaySpeedOf는 시간 배속 틱 복기에서만 배속을 읽고 나머지는 1이다", () => {
  const base: GroupReplay = {
    key: "link:a",
    barCellId: windowId("cell-0"),
    symbol: CODE,
    prefs: DEFAULT_PLAYBACK_PREFS,
    touched: 1,
    phase: { kind: "explore", pointed: null },
  };
  expect(replaySpeedOf(null)).toBe(1);
  expect(replaySpeedOf(base)).toBe(1);
  expect(
    replaySpeedOf({
      ...base,
      phase: {
        kind: "tick",
        runId: 1,
        target: { date: "20261109", start: { kind: "dayStart" }, autoPlay: false },
        load: { kind: "ready" },
        session: null,
        engine: null,
        isArchive: false,
        control: { playing: true, buffering: false, mode: { kind: "time", speed: 10, skipIdleMs: null }, activeSecond: 33_000, loadedSpanCount: 1 },
      },
    }),
  ).toBe(10);
  expect(
    replaySpeedOf({
      ...base,
      phase: {
        kind: "tick",
        runId: 2,
        target: { date: "20261109", start: { kind: "dayStart" }, autoPlay: false },
        load: { kind: "ready" },
        session: null,
        engine: null,
        isArchive: false,
        control: { playing: true, buffering: false, mode: { kind: "tick", rateHz: 5, filter: "all" }, activeSecond: 33_000, loadedSpanCount: 1 },
      },
    }),
  ).toBe(1);
});
