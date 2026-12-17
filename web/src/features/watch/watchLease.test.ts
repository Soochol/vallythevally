import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { LeaseOptions } from "../../stores/quoteBook";
import { capWatchLeases, WATCH_LEASE_DEBOUNCE_MS, WatchLeaseCoordinator, type WatchLeaseTarget } from "./watchLease";

function createFakeTarget() {
  const calls: (readonly SymbolCode[])[] = [];
  const optionsCalls: (LeaseOptions | undefined)[] = [];
  let active = 0;
  const target: WatchLeaseTarget = {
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
    expect(coordinator.snapshot().leased).toEqual([]);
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

    expect(coordinator.snapshot().leased).toEqual([...codesA, ...codesB]);
    expect(coordinator.snapshot().overflow).toEqual([]);
    expect(coordinator.snapshot().microLeased).toEqual(codesB);
    expect(quotes.optionsCalls.at(-1)).toEqual({ tier: "watch" });

    coordinator.unregister(winA);
    coordinator.unregister(winB);
  });

  test("명시한 cap을 주면 여러 관심종목 창의 합을 그 개수로 자르고 초과 종목만 overflow 구독자에게 알린다", () => {
    const quotes = createFakeTarget();
    const micro = createFakeTarget();
    const coordinator = new WatchLeaseCoordinator(quotes.target, micro.target, 120);
    const winA = Symbol("winA");
    const winB = Symbol("winB");

    const codesA = makeCodes(80, 100_000);
    const codesB = makeCodes(70, 200_000);
    const notified: Record<string, number> = {};
    const watchCode = (code: SymbolCode) =>
      coordinator.subscribeOverflow(code, () => {
        notified[code] = (notified[code] ?? 0) + 1;
      });
    const unsubInside = watchCode(codesB[39]!);
    const unsubOver = watchCode(codesB[40]!);

    coordinator.register(winA, codesA, false);
    coordinator.register(winB, codesB, true);

    expect(coordinator.snapshot().leased).toHaveLength(120);
    expect(coordinator.snapshot().overflow).toEqual(codesB.slice(40));
    expect(coordinator.snapshot().microLeased).toEqual(codesB.slice(0, 40));
    expect(coordinator.isOverflow(codesB[39]!)).toBe(false);
    expect(coordinator.isOverflow(codesB[40]!)).toBe(true);
    expect(notified).toEqual({ [codesB[40]!]: 1 });

    coordinator.unregister(winA);
    expect(coordinator.snapshot().leased).toEqual(codesB);
    expect(coordinator.snapshot().overflow).toEqual([]);
    expect(coordinator.isOverflow(codesB[40]!)).toBe(false);
    expect(notified).toEqual({ [codesB[40]!]: 2 });

    unsubInside();
    unsubOver();
    coordinator.unregister(winB);
  });
});

test("여러 칸과 창의 구독을 합칠 때 중복을 빼고, 상한이 있으면 앞쪽만 남긴다", () => {
  const winA = makeCodes(90, 100_000);
  const winB = [...winA.slice(0, 20), ...makeCodes(60, 200_000)];
  expect(capWatchLeases([winA, winB])).toEqual({ leased: [...winA, ...makeCodes(60, 200_000)], overflow: [] });
  expect(capWatchLeases([winA, winB], 120)).toEqual({ leased: [...winA, ...makeCodes(30, 200_000)], overflow: makeCodes(30, 200_030) });
});
