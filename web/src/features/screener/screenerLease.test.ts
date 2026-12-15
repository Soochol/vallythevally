import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { LeaseOptions } from "../../stores/quoteBook";
import {
  SCREENER_LEASE_DEBOUNCE_MS,
  ScreenerLeaseCoordinator,
  type ScreenerLeaseTarget,
} from "./screenerLease";

function createFakeTarget() {
  const calls: (readonly SymbolCode[])[] = [];
  const optionsCalls: (LeaseOptions | undefined)[] = [];
  let active = 0;
  const target: ScreenerLeaseTarget = {
    lease(symbols, options) {
      calls.push(symbols);
      optionsCalls.push(options);
      active += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        active -= 1;
      };
    },
  };
  return { target, calls, optionsCalls, activeCount: () => active };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ScreenerLeaseCoordinator", () => {
  test("최초 등록은 즉시 screener tier로 lease하고 이후 스크롤 갱신은 120ms 디바운스한다", () => {
    const quotes = createFakeTarget();
    const coordinator = new ScreenerLeaseCoordinator(quotes.target);
    const win = Symbol("screener-win");

    coordinator.register(win, ["005930", "000660"]);
    expect(quotes.calls).toEqual([["005930", "000660"]]);
    expect(quotes.optionsCalls).toEqual([{ tier: "screener" }]);
    expect(quotes.activeCount()).toBe(1);
    expect(coordinator.snapshot().leased).toEqual(["005930", "000660"]);

    coordinator.register(win, ["005930", "035420"]);
    coordinator.register(win, ["005930", "035720"]);
    expect(quotes.calls).toHaveLength(1);

    vi.advanceTimersByTime(SCREENER_LEASE_DEBOUNCE_MS - 1);
    expect(quotes.calls).toHaveLength(1);

    vi.advanceTimersByTime(1);
    expect(quotes.calls).toEqual([["005930", "000660"], ["005930", "035720"]]);
    expect(quotes.optionsCalls).toEqual([{ tier: "screener" }, { tier: "screener" }]);
    expect(quotes.activeCount()).toBe(1);
    expect(coordinator.snapshot().leased).toEqual(["005930", "035720"]);

    coordinator.unregister(win);
    expect(quotes.activeCount()).toBe(0);
    expect(coordinator.snapshot().leased).toEqual([]);
  });

  test("여러 조건식 창의 보이는 종목을 중복 제거해 합치고 해제 시 정리한다", () => {
    const quotes = createFakeTarget();
    const coordinator = new ScreenerLeaseCoordinator(quotes.target);
    const winA = Symbol("winA");
    const winB = Symbol("winB");

    coordinator.register(winA, ["005930", "000660"]);
    coordinator.register(winB, ["000660", "035420", "035720"]);

    expect(coordinator.snapshot().leased).toEqual(["005930", "000660", "035420", "035720"]);
    expect(quotes.optionsCalls).toEqual([{ tier: "screener" }, { tier: "screener" }]);
    expect(quotes.activeCount()).toBe(1);

    coordinator.unregister(winA);
    expect(coordinator.snapshot().leased).toEqual(["000660", "035420", "035720"]);
    expect(quotes.activeCount()).toBe(1);

    coordinator.reset();
    expect(coordinator.snapshot().leased).toEqual([]);
    expect(quotes.activeCount()).toBe(0);
  });
});
