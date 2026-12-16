// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { barInterval, type BarInterval } from "../chart/crosshairSync";
import { windowId } from "../layout/kinds";
import { type PointedReplay, type ReplayScopeKey, useReplayStore } from "../stores/replay";
import { createReplayPointScheduler, type PointSchedulerTimers } from "./pointScheduler";

const NINE = Date.UTC(2026, 10, 23, 0, 0, 0) / 1000;
const barAt = (minuteOffset: number): BarInterval => barInterval(NINE + minuteOffset * 60, "1m");

function fakeTimers() {
  let nowMs = 1000;
  let nextId = 1;
  const frames = new Map<number, () => void>();
  const timeouts = new Map<number, { at: number; cb: () => void }>();

  const timers: PointSchedulerTimers = {
    now: () => nowMs,
    requestFrame: (cb) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    },
    cancelFrame: (id) => {
      frames.delete(id);
    },
    setTimeout: (cb, ms) => {
      const id = nextId++;
      timeouts.set(id, { at: nowMs + ms, cb });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (id) => {
      timeouts.delete(id as unknown as number);
    },
  };

  const stepFrame = (deltaMs = 16) => {
    nowMs += deltaMs;
    const due = [...timeouts.entries()].filter(([, item]) => item.at <= nowMs);
    for (const [id, item] of due) {
      timeouts.delete(id);
      item.cb();
    }
    const batch = [...frames.entries()];
    frames.clear();
    for (const [, cb] of batch) cb();
  };

  return { timers, stepFrame };
}

describe("createReplayPointScheduler", () => {
  test("commits the first hover on the next animation frame without waiting for the throttle interval", () => {
    const clock = fakeTimers();
    let pointed: PointedReplay | null = null;
    const calls: PointedReplay[] = [];
    const scheduler = createReplayPointScheduler(
      (symbol, bar, close) => {
        pointed = { symbol, bar, close };
        calls.push(pointed);
      },
      () => pointed,
      80,
      clock.timers,
    );

    scheduler.push("005930", barAt(0), 71_200);
    expect(calls).toEqual([]);

    clock.stepFrame(16);
    expect(calls).toEqual([{ symbol: "005930", bar: barAt(0), close: 71_200 }]);
  });

  test("coalesces rapid sweeps across bars and cells so only the latest target commits at the trailing edge", () => {
    const clock = fakeTimers();
    let pointed: PointedReplay | null = null;
    const calls: { symbol: string; start: number; close: number | null }[] = [];
    const scheduler = createReplayPointScheduler(
      (symbol, bar, close) => {
        pointed = { symbol, bar, close };
        calls.push({ symbol, start: bar.start, close });
      },
      () => pointed,
      80,
      clock.timers,
    );

    scheduler.push("005930", barAt(0), 70_000);
    clock.stepFrame(16);
    expect(calls).toEqual([{ symbol: "005930", start: barAt(0).start, close: 70_000 }]);

    scheduler.push("005930", barAt(1), 70_100);
    clock.stepFrame(16);
    scheduler.push("005930", barAt(2), 70_200);
    clock.stepFrame(16);
    scheduler.push("000660", barAt(3), 190_000);
    clock.stepFrame(16);
    expect(calls).toEqual([{ symbol: "005930", start: barAt(0).start, close: 70_000 }]);

    clock.stepFrame(40);
    expect(calls).toEqual([
      { symbol: "005930", start: barAt(0).start, close: 70_000 },
      { symbol: "000660", start: barAt(3).start, close: 190_000 },
    ]);
  });

  test("allows re-hovering the same bar after store clear and skips duplicates while store holds the same bar", () => {
    const clock = fakeTimers();
    let pointed: PointedReplay | null = null;
    const calls: number[] = [];
    const scheduler = createReplayPointScheduler(
      (symbol, bar, close) => {
        pointed = { symbol, bar, close };
        calls.push(bar.start);
      },
      () => pointed,
      80,
      clock.timers,
    );

    scheduler.push("005930", barAt(0));
    clock.stepFrame(16);
    scheduler.push("005930", barAt(0));
    clock.stepFrame(100);
    expect(calls).toEqual([barAt(0).start]);

    pointed = null;
    scheduler.push("005930", barAt(0));
    clock.stepFrame(16);
    expect(calls).toEqual([barAt(0).start, barAt(0).start]);

    scheduler.push("005930", barAt(4));
    scheduler.cancel();
    clock.stepFrame(100);
    expect(calls).toEqual([barAt(0).start, barAt(0).start]);
  });
});

describe("차트마다 따로 두는 포인터 스케줄러", () => {
  const GROUP_A: ReplayScopeKey = "link:a";
  const GROUP_B: ReplayScopeKey = "link:b";

  function schedulerFor(key: ReplayScopeKey) {
    return createReplayPointScheduler(
      (symbol, bar, close) => useReplayStore.getState().point(key, { symbol, bar, close }),
      () => {
        const phase = useReplayStore.getState().replays.get(key)?.phase;
        return phase !== undefined && phase.kind === "explore" ? phase.pointed : null;
      },
    );
  }

  const pointedOf = (key: ReplayScopeKey) => {
    const phase = useReplayStore.getState().replays.get(key)?.phase;
    return phase !== undefined && phase.kind === "explore" ? phase.pointed : null;
  };

  afterEach(() => {
    useReplayStore.getState().closeAll();
    vi.useRealTimers();
  });

  test("두 차트의 포인터는 서로의 대기 중 커밋을 지우지 않고 각자의 그룹에만 쓴다", () => {
    vi.useFakeTimers();
    useReplayStore.getState().open(GROUP_A, windowId("cell-a"), "005930");
    useReplayStore.getState().open(GROUP_B, windowId("cell-b"), "000660");
    const first = schedulerFor(GROUP_A);
    const second = schedulerFor(GROUP_B);

    first.push("005930", barAt(1), 71_000);
    second.push("000660", barAt(2), 190_000);
    second.cancel();
    vi.advanceTimersByTime(100);

    expect(pointedOf(GROUP_A)).toEqual({ symbol: "005930", bar: barAt(1), close: 71_000 });
    expect(pointedOf(GROUP_B)).toBeNull();
  });

  test("cancel하면 대기 중인 push가 커밋되지 않는다", () => {
    vi.useFakeTimers();
    useReplayStore.getState().open(GROUP_A, windowId("cell-a"), "005930");
    const scheduler = schedulerFor(GROUP_A);
    scheduler.push("005930", barAt(0), 71_200);
    scheduler.cancel();
    vi.advanceTimersByTime(200);
    expect(pointedOf(GROUP_A)).toBeNull();
  });
});
