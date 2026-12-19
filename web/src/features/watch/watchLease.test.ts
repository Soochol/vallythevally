import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { LeaseOptions } from "../../stores/quoteBook";
import { WATCH_LEASE_DEBOUNCE_MS, WatchLeaseCoordinator, type WatchLeaseTarget } from "./watchLease";

function createFakeTarget() {
  const calls: (readonly SymbolCode[])[] = [];
  const optionsCalls: (LeaseOptions | undefined)[] = [];
  const live = new Set<readonly SymbolCode[]>();
  const target: WatchLeaseTarget = {
    lease(symbols, options) {
      calls.push(symbols);
      optionsCalls.push(options);
      live.add(symbols);
      return () => {
        live.delete(symbols);
      };
    },
  };
  return { target, calls, optionsCalls, activeCount: () => live.size, liveSymbols: () => [...live].flat() };
}

const makeCodes = (count: number, base = 100_000): SymbolCode[] =>
  Array.from({ length: count }, (_, i) => String(base + i));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("WatchLeaseCoordinator", () => {
  test("최초 등록은 즉시 lease하고 이후 스크롤·크기 갱신은 120ms 디바운스한다", () => {
    const quotes = createFakeTarget();
    const micro = createFakeTarget();
    const coordinator = new WatchLeaseCoordinator(quotes.target, micro.target);
    const win = Symbol("win");

    coordinator.register(win, ["005930", "000660"], false);
    expect(quotes.calls).toEqual([["005930", "000660"]]);
    expect(quotes.optionsCalls).toEqual([{ tier: "watch" }]);
    expect(quotes.activeCount()).toBe(1);

    coordinator.register(win, ["005930", "035420"], false);
    coordinator.register(win, ["005930", "035720"], false);
    expect(quotes.calls).toHaveLength(1);

    vi.advanceTimersByTime(WATCH_LEASE_DEBOUNCE_MS - 1);
    expect(quotes.calls).toHaveLength(1);

    vi.advanceTimersByTime(1);
    expect(quotes.calls).toEqual([["005930", "000660"], ["005930", "035720"]]);
    expect(quotes.optionsCalls).toEqual([{ tier: "watch" }, { tier: "watch" }]);
    expect(quotes.activeCount()).toBe(1);

    coordinator.unregister(win);
    expect(quotes.activeCount()).toBe(0);
    expect(coordinator.leased()).toEqual([]);
  });

  test("기본 WatchLeaseCoordinator는 120종목을 넘어도 잘라내지 않고 watch tier로 전체를 lease한다", () => {
    const quotes = createFakeTarget();
    const micro = createFakeTarget();
    const coordinator = new WatchLeaseCoordinator(quotes.target, micro.target);
    const winA = Symbol("winA");
    const winB = Symbol("winB");

    const codesA = makeCodes(80, 100_000);
    const codesB = makeCodes(70, 200_000);
    coordinator.register(winA, codesA, false);
    coordinator.register(winB, codesB, true);

    expect(quotes.liveSymbols()).toEqual([...codesA, ...codesB]);
    expect(micro.liveSymbols()).toEqual(codesB);
    expect(quotes.optionsCalls.at(-1)).toEqual({ tier: "watch" });

    coordinator.unregister(winA);
    coordinator.unregister(winB);
    expect(quotes.activeCount()).toBe(0);
    expect(micro.activeCount()).toBe(0);
  });

  test("여러 창이 같은 종목을 담으면 한 번만 lease하고 micro는 필요한 창의 종목만 lease한다", () => {
    const quotes = createFakeTarget();
    const micro = createFakeTarget();
    const coordinator = new WatchLeaseCoordinator(quotes.target, micro.target);
    const winA = Symbol("winA");
    const winB = Symbol("winB");

    const codesA = makeCodes(90, 100_000);
    const codesB = [...codesA.slice(0, 20), ...makeCodes(60, 200_000)];
    coordinator.register(winA, codesA, true);
    coordinator.register(winB, codesB, false);

    expect(quotes.liveSymbols()).toEqual([...codesA, ...makeCodes(60, 200_000)]);
    expect(micro.liveSymbols()).toEqual(codesA);

    coordinator.unregister(winA);
    vi.advanceTimersByTime(WATCH_LEASE_DEBOUNCE_MS);
    expect(quotes.liveSymbols()).toEqual(codesB);
    expect(micro.activeCount()).toBe(0);

    coordinator.unregister(winB);
  });
});
