import { afterEach, describe, expect, test, vi } from "vitest";
import type { BarsQuery, SeriesKey } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import { ApiRequestError } from "../api/http";
import type { SubEvent } from "../feed/marketSocket";
import { BarFeed, displayBars, type FetchedPage, filterRegularHistory, type History, prependOlder } from "./barFeed";
import { FILL_PARTIAL_MS, MAX_FILL_PAGES } from "./olderCover";

const key = (symbol: string, period: SeriesKey["period"], venue: SeriesKey["venue"] = "combined"): SeriesKey => ({
  symbol,
  venue,
  period,
});
const bar = (t: number, c = t): Bar => ({ t, o: c, h: c, l: c, c, v: 1 });
const page = (bars: Bar[], nextBefore: number | null, current: Bar | null = null): BarsPage => ({
  symbol: "005930",
  venue: "combined",
  period: "D",
  bars,
  current,
  nextBefore,
  seq: null,
});

describe("prependOlder", () => {
  test("과거 페이지를 앞에 붙이고 커서를 바꾼다", () => {
    const h: History = { bars: [bar(10), bar(11)], current: bar(12), nextBefore: 10 };
    const { history, added } = prependOlder(h, page([bar(8), bar(9)], 8));
    expect(history.bars.map((b) => b.t)).toEqual([8, 9, 10, 11]);
    expect(history.current?.t).toBe(12);
    expect(history.nextBefore).toBe(8);
    expect(added).toBe(2);
  });

  test("이미 가진 봉과 겹치거나 늦은 봉은 덮어쓰지 않는다(D1)", () => {
    const h: History = { bars: [bar(10, 100), bar(11, 110)], current: null, nextBefore: 10 };
    const { history, added } = prependOlder(h, page([bar(9, 90), bar(10, 999), bar(11, 999)], null));
    expect(history.bars.map((b) => [b.t, b.c])).toEqual([[9, 90], [10, 100], [11, 110]]);
    expect(added).toBe(1);
    expect(history.nextBefore).toBeNull();
  });
});

test("displayBars는 확정 봉 뒤에 현재 봉을 붙인다", () => {
  expect(displayBars({ bars: [bar(1)], current: bar(2), nextBefore: null }).map((b) => b.t)).toEqual([1, 2]);
  expect(displayBars({ bars: [bar(1)], current: null, nextBefore: null }).map((b) => b.t)).toEqual([1]);
});

describe("filterRegularHistory", () => {
  const kst = (h: number, m: number) => Date.UTC(2026, 10, 6) / 1000 - 32_400 + h * 3600 + m * 60;

  test("정규장(09:00~15:30) 봉과 현재 봉만 남기고 nextBefore는 그대로 둔다", () => {
    const pre = bar(kst(8, 57), 100);
    const open = bar(kst(9, 0), 110);
    const close = bar(kst(15, 30), 120);
    const after = bar(kst(15, 33), 130);
    const regularCurrent = bar(kst(14, 0), 115);

    expect(filterRegularHistory({ bars: [pre, open, close, after], current: regularCurrent, nextBefore: 12345 })).toEqual({
      bars: [open, close],
      current: regularCurrent,
      nextBefore: 12345,
    });
    expect(filterRegularHistory({ bars: [pre, open], current: after, nextBefore: 99 })).toEqual({
      bars: [open],
      current: null,
      nextBefore: 99,
    });
  });

  test("빈 히스토리와 시간외 봉만 있는 히스토리는 빈 bars와 null current를 돌려주고 nextBefore를 유지한다", () => {
    expect(filterRegularHistory({ bars: [], current: null, nextBefore: null })).toEqual({
      bars: [],
      current: null,
      nextBefore: null,
    });
    const onlyExtended: History = {
      bars: [bar(kst(8, 0), 100), bar(kst(8, 55), 105)],
      current: bar(kst(16, 0), 110),
      nextBefore: kst(8, 0),
    };
    expect(filterRegularHistory(onlyExtended)).toEqual({
      bars: [],
      current: null,
      nextBefore: kst(8, 0),
    });
  });

  test("filterRegularHistory는 확정 봉 배열이 같으면 재스캔·복사를 하지 않는다", () => {
    const day0 = Date.UTC(2026, 10, 4, 0, 0) / 1000;
    const bars = Array.from({ length: 1_000 }, (_, i) => {
      const day = Math.floor(i / 360);
      const min = i % 360;
      return bar(day0 + day * 86_400 + min * 60, 70_000 + i);
    });
    const curT = day0 + 2 * 86_400 + 300 * 60;
    let filterCalls = 0;
    const origFilter = Array.prototype.filter;
    const filterSpy = vi.spyOn(Array.prototype, "filter").mockImplementation(function (this: unknown[], ...args: unknown[]) {
      if (this.length >= 1_000) filterCalls++;
      return (origFilter as (...a: unknown[]) => unknown[]).apply(this, args);
    });
    try {
      let h: History = { bars, current: bar(curT, 71_000), nextBefore: null };
      const first = filterRegularHistory(h);
      for (let i = 1; i <= 180; i++) {
        h = { ...h, current: bar(curT, 71_000 + i) };
        const next = filterRegularHistory(h);
        expect(next.bars).toBe(first.bars);
      }
      expect(filterCalls).toBe(1);
    } finally {
      filterSpy.mockRestore();
    }
  });

  test("날짜별 tradingHours를 적용해 일반일과 개장 지연일을 함께 거르고 tradingHours 참조가 바뀌면 캐시를 무효화한다", () => {
    const kstAt = (date: string, hh: number, mm: number) =>
      Date.parse(`${date}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+09:00`) / 1000;
    const normalOpen = bar(kstAt("2026-11-18", 9, 0), 100);
    const normalClose = bar(kstAt("2026-11-18", 15, 30), 105);
    const normalAfter = bar(kstAt("2026-11-18", 16, 0), 106);
    const csatPre = bar(kstAt("2026-11-19", 9, 30), 110);
    const csatOpen = bar(kstAt("2026-11-19", 10, 0), 115);
    const csatClose = bar(kstAt("2026-11-19", 16, 30), 120);
    const csatAfter = bar(kstAt("2026-11-19", 16, 31), 125);
    const currentClose = bar(kstAt("2026-11-19", 16, 30), 121);
    const bars = [normalOpen, normalClose, normalAfter, csatPre, csatOpen, csatClose, csatAfter];
    const h: History = { bars, current: currentClose, nextBefore: 777 };

    const defaultHours = {};
    const before = filterRegularHistory(h, defaultHours);
    expect(before).toEqual({
      bars: [normalOpen, normalClose, csatPre, csatOpen],
      current: null,
      nextBefore: 777,
    });

    const csatHours = { "20261119": { openMinute: 600, closeMinute: 990 } };
    const after = filterRegularHistory(h, csatHours);
    expect(after).toEqual({
      bars: [normalOpen, normalClose, csatOpen, csatClose],
      current: currentClose,
      nextBefore: 777,
    });
    expect(filterRegularHistory(h, csatHours).bars).toBe(after.bars);
  });

  test("120분·240분 봉은 정규장과 겹치는 08시 봉을 유지하고 주기 분 수가 바뀌면 캐시를 무효화한다", () => {
    const kstAt = (date: string, hh: number, mm: number) =>
      Date.parse(`${date}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+09:00`) / 1000;
    const b08 = bar(kstAt("2026-11-18", 8, 0), 100);
    const b10 = bar(kstAt("2026-11-18", 10, 0), 105);
    const b12 = bar(kstAt("2026-11-18", 12, 0), 110);
    const b14 = bar(kstAt("2026-11-18", 14, 0), 115);
    const b16 = bar(kstAt("2026-11-18", 16, 0), 120);
    const normalBars = [b08, b10, b12, b14, b16];

    const h60 = filterRegularHistory({ bars: normalBars, current: b08, nextBefore: 1 }, undefined, 60);
    expect(h60).toEqual({ bars: [b10, b12, b14], current: null, nextBefore: 1 });

    const h120 = filterRegularHistory({ bars: normalBars, current: b08, nextBefore: 1 }, undefined, 120);
    expect(h120).toEqual({ bars: [b08, b10, b12, b14], current: b08, nextBefore: 1 });
    expect(filterRegularHistory({ bars: normalBars, current: b16, nextBefore: 1 }, undefined, 120).current).toBeNull();

    const bars240 = [b08, b12, b16];
    const h240 = filterRegularHistory({ bars: bars240, current: b08, nextBefore: 2 }, undefined, 240);
    expect(h240).toEqual({ bars: [b08, b12], current: b08, nextBefore: 2 });
    expect(filterRegularHistory({ bars: bars240, current: b16, nextBefore: 2 }, undefined, 240).current).toBeNull();

    const csatHours = { "20261119": { openMinute: 600, closeMinute: 990 } };
    const c08 = bar(kstAt("2026-11-19", 8, 0), 200);
    const c12 = bar(kstAt("2026-11-19", 12, 0), 210);
    const c16 = bar(kstAt("2026-11-19", 16, 0), 220);
    const csatBars = [c08, c12, c16];
    expect(filterRegularHistory({ bars: csatBars, current: c08, nextBefore: 3 }, csatHours, 120)).toEqual({
      bars: [c12, c16],
      current: null,
      nextBefore: 3,
    });
    expect(filterRegularHistory({ bars: csatBars, current: c08, nextBefore: 3 }, csatHours, 240)).toEqual({
      bars: [c08, c12, c16],
      current: c08,
      nextBefore: 3,
    });
  });
});

function fakeSocket() {
  const subs = new Map<number, { key: SeriesKey; handler: (m: SubEvent) => void }>();
  let next = 0;
  return {
    socket: {
      subscribe(k: SeriesKey, handler: (m: SubEvent) => void) {
        const id = next++;
        subs.set(id, { key: k, handler });
        return () => subs.delete(id);
      },
    },
    subscribedKeys: () => [...subs.values()].map((s) => `${s.key.symbol}/${s.key.period}`),
    push(m: SubEvent) {
      for (const s of [...subs.values()]) s.handler(m);
    },
  };
}

/** 응답을 손으로 풀어 주는 가짜 fetch. */
function harness(
  socket?: ReturnType<typeof fakeSocket>["socket"],
  hooks?: {
    onPrepended?: (feed: BarFeed, more?: boolean) => void;
    onOlderFailed?: (feed: BarFeed) => void;
  },
) {
  const calls: { q: BarsQuery; resolve: (p: FetchedPage) => void; reject: (e: unknown) => void }[] = [];
  const events: string[] = [];
  let olderLoads = 0;
  let last: History | null = null;
  const feed = new BarFeed(
    (q) => new Promise((resolve, reject) => calls.push({ q, resolve, reject })),
    {
      reset: (h) => { last = h; events.push(`reset ${h.bars.length}`); },
      prepended: (h, added, more) => {
        last = h;
        events.push(`prepend ${added}${more ? " more" : ""}`);
        hooks?.onPrepended?.(feed, more);
      },
      failed: (e) => events.push(`failed ${e.code}`),
      olderFailed: (e) => {
        events.push(`olderFailed ${e.code}`);
        hooks?.onOlderFailed?.(feed);
      },
      olderLoading: () => { olderLoads++; },
      live: (h, b) => { last = h; events.push(`live ${b.t}:${b.c}`); },
      confirmed: (h, b) => { last = h; events.push(`confirmed ${b.t}:${b.c}`); },
      closing: (b) => events.push(`closing ${b.t}:${b.c}`),
      closed: (h, b) => { last = h; events.push(`closed ${b.t}:${b.c}`); },
      subError: (code) => events.push(`subError ${code}`),
    },
    socket,
  );
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { feed, calls, events, flush, history: () => last, olderLoads: () => olderLoads };
}

function realtime() {
  const s = fakeSocket();
  return { ...harness(s.socket), ...s };
}

const shown = (h: History | null) => (h ? displayBars(h).map((b) => `${b.t}:${b.c}`) : null);
const withSeq = (p: BarsPage, seq: number | null): BarsPage => ({ ...p, seq });

describe("BarFeed olderUntil", () => {
  test("앞서 과거 받기가 실패했어도 다시 부르면 새 요청을 보낸다", async () => {
    const { feed, calls, flush, history, events } = harness();
    feed.open(key("005930", "D"));
    calls[0]!.resolve(page([bar(100)], 100));
    await flush();
    feed.needOlder();
    calls[1]!.reject(new ApiRequestError("kiwoom_unavailable", "x"));
    await flush();
    expect(events.at(-1)).toBe("olderFailed kiwoom_unavailable");
    feed.needOlder();
    expect(calls).toHaveLength(2);
    const reached = feed.olderUntil((h) => h.bars[0]!.t <= 50);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.q.before).toBe(100);
    calls[2]!.resolve(page([bar(40), bar(60)], null));
    expect(await reached).toBe("reached");
    expect(history()?.bars.map((b) => b.t)).toEqual([40, 60, 100]);
  });

  test("요청 없이 조건을 이미 만족하면 앞선 과거 받기 실패는 그대로이고 스크롤은 다시 요청하지 않는다", async () => {
    const { feed, calls, flush } = harness();
    feed.open(key("005930", "D"));
    calls[0]!.resolve(page([bar(100)], 100));
    await flush();
    feed.needOlder();
    calls[1]!.reject(new ApiRequestError("kiwoom_unavailable", "x"));
    await flush();
    expect(await feed.olderUntil(() => true)).toBe("reached");
    feed.needOlder();
    expect(calls).toHaveLength(2);
  });

  test("이어 받는 중 다시 실패하면 failed를 알린다", async () => {
    const { feed, calls, flush } = harness();
    feed.open(key("005930", "D"));
    calls[0]!.resolve(page([bar(100)], 100));
    await flush();
    const reached = feed.olderUntil(() => false);
    calls[1]!.reject(new ApiRequestError("kiwoom_unavailable", "x"));
    expect(await reached).toBe("failed");
  });

  test("prepended 콜백 안에서 시작한 olderUntil은 같은 전달에서 중복 평가되지 않는다", async () => {
    const seenFirstTs: number[] = [];
    let nested: Promise<"reached" | "exhausted" | "failed" | "stale"> | null = null;
    const { feed, calls, flush } = harness(undefined, {
      onPrepended: (f) => {
        if (nested !== null) return;
        nested = f.olderUntil((h) => {
          seenFirstTs.push(h.bars[0]!.t);
          return h.bars[0]!.t <= 60;
        });
      },
    });

    feed.open(key("005930", "D"));
    calls[0]!.resolve(page([bar(100)], 100));
    await flush();

    feed.needOlder();
    calls[1]!.resolve(page([bar(80)], 80));
    await flush();

    expect(seenFirstTs).toEqual([80]);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.q.before).toBe(80);

    calls[2]!.resolve(page([bar(60)], 60));
    expect(await nested).toBe("reached");
    expect(seenFirstTs).toEqual([80, 60]);
  });

  test("기존 waiter는 깨우면서 prepended에서 새로 등록한 olderUntil은 중복 평가하지 않는다", async () => {
    const existingSeen: number[] = [];
    const nestedSeen: number[] = [];
    let nested: Promise<"reached" | "exhausted" | "failed" | "stale"> | null = null;
    const { feed, calls, flush } = harness(undefined, {
      onPrepended: (f) => {
        if (nested !== null) return;
        nested = f.olderUntil((h) => {
          nestedSeen.push(h.bars[0]!.t);
          return h.bars[0]!.t <= 60;
        });
      },
    });

    feed.open(key("005930", "D"));
    calls[0]!.resolve(page([bar(100)], 100));
    await flush();

    const existing = feed.olderUntil((h) => {
      existingSeen.push(h.bars[0]!.t);
      return h.bars[0]!.t <= 80;
    });
    expect(existingSeen).toEqual([100]);

    calls[1]!.resolve(page([bar(80)], 80));
    expect(await existing).toBe("reached");
    expect(existingSeen).toEqual([100, 80]);
    expect(nestedSeen).toEqual([80]);

    calls[2]!.resolve(page([bar(60)], 60));
    expect(await nested).toBe("reached");
    expect(nestedSeen).toEqual([80, 60]);
  });

  test("deliverPartial의 prepended에서 시작한 olderUntil은 같은 부분 전달에서 중복 평가되지 않는다", async () => {
    vi.useFakeTimers();
    try {
      const existingSeen: number[] = [];
      const nestedSeen: number[] = [];
      let nested: Promise<"reached" | "exhausted" | "failed" | "stale"> | null = null;
      const { feed, calls } = harness(undefined, {
        onPrepended: (f, more) => {
          if (!more || nested !== null) return;
          nested = f.olderUntil((h) => {
            nestedSeen.push(h.bars[0]!.t);
            return h.bars[0]!.t <= 8500;
          });
        },
      });
      const run = (from: number, count: number) => Array.from({ length: count }, (_, i) => bar(from + i));

      feed.open(key("005930", "D"));
      calls[0]!.resolve(page(run(10_000, 500), 10_000));
      await vi.advanceTimersByTimeAsync(0);

      feed.fillOlder(1500);
      const existing = feed.olderUntil((h) => {
        existingSeen.push(h.bars[0]!.t);
        return h.bars[0]!.t <= 9500;
      });
      expect(existingSeen).toEqual([10_000]);

      calls[1]!.resolve(page(run(9500, 500), 9500));
      await vi.advanceTimersByTimeAsync(FILL_PARTIAL_MS);

      expect(await existing).toBe("reached");
      expect(existingSeen).toEqual([10_000, 9500]);
      expect(nestedSeen).toEqual([9500]);

      calls[2]!.resolve(page(run(9000, 500), 9000));
      await vi.advanceTimersByTimeAsync(0);
      calls[3]!.resolve(page(run(8500, 500), 8500));
      await vi.advanceTimersByTimeAsync(0);

      expect(await nested).toBe("reached");
      expect(nestedSeen).toEqual([9500, 8500]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("olderFailed 콜백 안에서 시작한 olderUntil은 중복 평가되지 않고 기존 waiter는 failed로 끝난다", async () => {
    const existingSeen: number[] = [];
    const nestedSeen: number[] = [];
    let nested: Promise<"reached" | "exhausted" | "failed" | "stale"> | null = null;
    const { feed, calls, flush } = harness(undefined, {
      onOlderFailed: (f) => {
        if (nested !== null) return;
        nested = f.olderUntil((h) => {
          nestedSeen.push(h.bars[0]!.t);
          return h.bars[0]!.t <= 80;
        });
      },
    });

    feed.open(key("005930", "D"));
    calls[0]!.resolve(page([bar(100)], 100));
    await flush();

    const existing = feed.olderUntil((h) => {
      existingSeen.push(h.bars[0]!.t);
      return h.bars[0]!.t <= 60;
    });
    expect(existingSeen).toEqual([100]);

    calls[1]!.reject(new ApiRequestError("kiwoom_unavailable", "x"));
    expect(await existing).toBe("failed");
    expect(existingSeen).toEqual([100]);
    expect(nestedSeen).toEqual([100]);
    expect(calls).toHaveLength(3);

    calls[2]!.resolve(page([bar(80)], 80));
    expect(await nested).toBe("reached");
    expect(nestedSeen).toEqual([100, 80]);
  });

  test("부분 채우기 뒤 실패에서 prepended가 새 olderUntil을 시작해도 기존 waiter는 failed로 끝나고 새 waiter는 중복 평가되지 않는다", async () => {
    const existingSeen: number[] = [];
    const nestedSeen: number[] = [];
    let nested: Promise<"reached" | "exhausted" | "failed" | "stale"> | null = null;
    const { feed, calls, flush } = harness(undefined, {
      onPrepended: (f) => {
        if (nested !== null) return;
        nested = f.olderUntil((h) => {
          nestedSeen.push(h.bars[0]!.t);
          return h.bars[0]!.t <= 9000;
        });
      },
    });
    const run = (from: number, count: number) => Array.from({ length: count }, (_, i) => bar(from + i));

    feed.open(key("005930", "D"));
    calls[0]!.resolve(page(run(10_000, 500), 10_000));
    await flush();

    feed.fillOlder(1500);
    const existing = feed.olderUntil((h) => {
      existingSeen.push(h.bars[0]!.t);
      return h.bars[0]!.t <= 8500;
    });
    expect(existingSeen).toEqual([10_000]);

    calls[1]!.resolve(page(run(9500, 500), 9500));
    await flush();
    calls[2]!.reject(new ApiRequestError("kiwoom_unavailable", "x"));

    expect(await existing).toBe("failed");
    expect(existingSeen).toEqual([10_000]);
    expect(nestedSeen).toEqual([9500]);
    expect(calls).toHaveLength(4);

    calls[3]!.resolve(page(run(9000, 500), 9000));
    expect(await nested).toBe("reached");
    expect(nestedSeen).toEqual([9500, 9000]);
  });

  test("prepended 안에서 reload하면 기존 waiter는 stale로 끝나고 다시 호출되지 않는다", async () => {
    let reachedCalls = 0;
    const { feed, calls, flush } = harness(undefined, {
      onPrepended: (f) => f.reload(),
    });

    feed.open(key("005930", "D"));
    calls[0]!.resolve(page([bar(100)], 100));
    await flush();

    const existing = feed.olderUntil(() => {
      reachedCalls += 1;
      return false;
    });
    expect(reachedCalls).toBe(1);

    calls[1]!.resolve(page([bar(80)], 80));
    expect(await existing).toBe("stale");
    expect(reachedCalls).toBe(1);
  });
});

describe("BarFeed 실시간", () => {
  test("페이지를 받기 전에 온 메시지를 쌓았다가 seq > page.seq만 차례로 적용한다", async () => {
    const { feed, calls, events, flush, history, push } = realtime();
    feed.open(key("005930", "1m"));
    push({ type: "subscribed", sub: "s1", seq: 10, current: bar(60, 1) });
    push({ type: "bar", sub: "s1", seq: 11, bar: bar(60, 2) });
    push({ type: "confirmed", sub: "s1", seq: 12, bar: bar(60, 3) });
    push({ type: "bar", sub: "s1", seq: 13, bar: bar(120, 4) });
    expect(events).toEqual(["subError null"]);
    calls[0]!.resolve(withSeq(page([bar(0)], null, bar(60, 2)), 11));
    await flush();
    expect(events).toEqual(["subError null", "reset 1", "confirmed 60:3", "live 120:4"]);
    expect(shown(history())).toEqual(["0:0", "60:3", "120:4"]);
  });

  test("page.seq가 null이면 쌓인 메시지를 모두 적용한다", async () => {
    const { feed, calls, events, flush, push } = realtime();
    feed.open(key("005930", "1m"));
    push({ type: "subscribed", sub: "s1", seq: 1, current: bar(60, 1) });
    push({ type: "bar", sub: "s1", seq: 2, bar: bar(60, 2) });
    calls[0]!.resolve(page([bar(0)], null));
    await flush();
    expect(events).toEqual(["subError null", "reset 1", "live 60:1", "live 60:2"]);
  });

  test("페이지 뒤에는 도착 순서대로 바로 적용한다. 확정 다음의 bar는 새 현재 봉이다", async () => {
    const { feed, calls, events, flush, history, push } = realtime();
    feed.open(key("005930", "1m"));
    calls[0]!.resolve(withSeq(page([bar(0)], null, bar(60, 5)), 3));
    await flush();
    push({ type: "bar", sub: "s1", seq: 4, bar: bar(60, 6) });
    expect(shown(history())).toEqual(["0:0", "60:6"]);
    push({ type: "confirmed", sub: "s1", seq: 5, bar: bar(60, 7) });
    expect(history()?.current).toBeNull();
    push({ type: "bar", sub: "s1", seq: 6, bar: bar(120, 8) });
    expect(events).toEqual(["reset 1", "live 60:6", "confirmed 60:7", "live 120:8"]);
    expect(history()?.bars.map((b) => b.t)).toEqual([0, 60]);
    expect(shown(history())).toEqual(["0:0", "60:7", "120:8"]);
  });

  test("가진 봉보다 이른 bar와 confirmed는 버린다", async () => {
    const { feed, calls, events, flush, history, push } = realtime();
    feed.open(key("005930", "1m"));
    calls[0]!.resolve(page([bar(0), bar(60)], null, bar(120, 9)));
    await flush();
    push({ type: "bar", sub: "s1", seq: 1, bar: bar(60, 1) });
    push({ type: "confirmed", sub: "s1", seq: 2, bar: bar(0, 1) });
    expect(events).toEqual(["reset 2"]);
    expect(shown(history())).toEqual(["0:0", "60:60", "120:9"]);
  });

  test("확정 없이 다음 봉이 오면 앞 봉을 남기고 최신 쪽의 값으로 바로잡는다", async () => {
    const { feed, calls, events, flush, history, push } = realtime();
    feed.open(key("005930", "1m"));
    calls[0]!.resolve(page([bar(0)], null, bar(60, 5)));
    await flush();
    push({ type: "bar", sub: "s1", seq: 1, bar: bar(120, 8) });
    expect(shown(history())).toEqual(["0:0", "60:5", "120:8"]);
    push({ type: "bar", sub: "s1", seq: 2, bar: bar(120, 9) });
    expect(calls).toHaveLength(2);
    calls[1]!.resolve(page([bar(0), bar(60, 7)], null, bar(120, 8)));
    await flush();
    expect(events).toEqual(["reset 1", "confirmed 60:5", "live 120:8", "live 120:9", "confirmed 60:7"]);
    expect(shown(history())).toEqual(["0:0", "60:7", "120:9"]);
  });

  test("바로잡을 최신 쪽을 받지 못하면 남긴 봉을 그대로 두고 실패를 알리지 않는다", async () => {
    const { feed, calls, events, flush, history, push } = realtime();
    feed.open(key("005930", "1m"));
    calls[0]!.resolve(page([bar(0)], null, bar(60, 5)));
    await flush();
    push({ type: "bar", sub: "s1", seq: 1, bar: bar(120, 8) });
    calls[1]!.reject(new ApiRequestError("network", "서버에 연결하지 못했습니다"));
    await flush();
    expect(events).toEqual(["reset 1", "confirmed 60:5", "live 120:8"]);
    expect(shown(history())).toEqual(["0:0", "60:5", "120:8"]);
  });

  test("바로잡을 최신 쪽에 못 받은 봉이 더 있으면 처음부터 다시 받는다", async () => {
    const { feed, calls, flush, history, push } = realtime();
    feed.open(key("005930", "1m"));
    calls[0]!.resolve(page([bar(0)], null, bar(60, 5)));
    await flush();
    push({ type: "bar", sub: "s1", seq: 1, bar: bar(180, 8) });
    calls[1]!.resolve(page([bar(0), bar(60, 7), bar(120, 6)], null, bar(180, 8)));
    await flush();
    expect(calls).toHaveLength(3);
    calls[2]!.resolve(page([bar(0), bar(60, 7), bar(120, 6)], null, bar(180, 8)));
    await flush();
    expect(shown(history())).toEqual(["0:0", "60:7", "120:6", "180:8"]);
    expect(calls).toHaveLength(3);
  });

  test("바로잡을 최신 쪽이 오기 전에 종목을 바꾸면 버린다", async () => {
    const { feed, calls, flush, history, push } = realtime();
    feed.open(key("005930", "1m"));
    calls[0]!.resolve(page([bar(0)], null, bar(60, 5)));
    await flush();
    push({ type: "bar", sub: "s1", seq: 1, bar: bar(120, 8) });
    feed.open(key("000660", "1m"));
    calls[2]!.resolve(page([bar(0, 1)], null, bar(60, 2)));
    calls[1]!.resolve(page([bar(0), bar(60, 7)], null));
    await flush();
    expect(shown(history())).toEqual(["0:1", "60:2"]);
  });

  test("새 봉이 열린 뒤 온 바로 앞 봉의 confirmed는 그 봉만 바꾸고 현재 봉을 지킨다", async () => {
    const { feed, calls, events, flush, history, push } = realtime();
    feed.open(key("005930", "1m"));
    calls[0]!.resolve(page([bar(0), bar(60)], null, bar(120, 9)));
    await flush();
    push({ type: "confirmed", sub: "s1", seq: 1, bar: bar(60, 7) });
    expect(events).toEqual(["reset 2", "confirmed 60:7"]);
    expect(shown(history())).toEqual(["0:0", "60:7", "120:9"]);
  });

  test("마지막 확정 봉과 같은 t의 bar는 그 확정 봉을 바꾼다", async () => {
    const { feed, calls, flush, history, push } = realtime();
    feed.open(key("005930", "1m"));
    calls[0]!.resolve(page([bar(0), bar(60)], null));
    await flush();
    push({ type: "bar", sub: "s1", seq: 1, bar: bar(60, 99) });
    expect(history()?.bars.map((b) => `${b.t}:${b.c}`)).toEqual(["0:0", "60:99"]);
    expect(history()?.current).toBeNull();
  });

  test("reload 메시지는 새 세대로 다시 받는다. 구독은 그대로이고 이전 페이지는 버린다", async () => {
    const { feed, calls, events, flush, history, push, subscribedKeys } = realtime();
    feed.open(key("005930", "1m"));
    calls[0]!.resolve(withSeq(page([bar(0)], null), 1));
    await flush();
    push({ type: "reload", sub: "s1", seq: 2, reason: "gap_filled", from: 0 });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.q.before).toBeUndefined();
    push({ type: "bar", sub: "s1", seq: 3, bar: bar(60, 1) });
    calls[1]!.resolve(withSeq(page([bar(0), bar(60)], null), 2));
    await flush();
    expect(events).toEqual(["reset 1", "reset 2", "live 60:1"]);
    expect(shown(history())).toEqual(["0:0", "60:1"]);
    expect(subscribedKeys()).toEqual(["005930/1m"]);
  });

  test("쌓아 둔 reload도 seq로 거른다. 페이지가 이미 반영했으면 버린다", async () => {
    const { feed, calls, flush, push } = realtime();
    feed.open(key("005930", "1m"));
    push({ type: "reload", sub: "s1", seq: 2, reason: "daily_reset", from: null });
    calls[0]!.resolve(withSeq(page([bar(0)], null), 2));
    await flush();
    expect(calls).toHaveLength(1);
  });

  test("resync는 페이지를 받는 중이어도 처음부터 다시 받는다", async () => {
    const { feed, calls, events, flush, push } = realtime();
    feed.open(key("005930", "1m"));
    push({ type: "bar", sub: "s1", seq: 1, bar: bar(60, 1) });
    push({ type: "resync" });
    calls[0]!.resolve(page([bar(0)], null));
    calls[1]!.resolve(page([bar(0), bar(60)], null));
    await flush();
    expect(calls).toHaveLength(2);
    expect(events).toEqual(["reset 2"]);
  });

  test("sub_error와 이어지는 subscribed를 알린다", () => {
    const { feed, events, push } = realtime();
    feed.open(key("005930", "1m"));
    push({ type: "sub_error", sub: "s1", code: "realtime_limit" });
    push({ type: "subscribed", sub: "s1", seq: 1, current: null });
    expect(events).toEqual(["subError realtime_limit", "subError null"]);
  });

  test("다시 열면 이전 구독을 풀고, dispose하면 구독이 남지 않는다", () => {
    const { feed, subscribedKeys } = realtime();
    feed.open(key("005930", "1m"));
    feed.reload();
    expect(subscribedKeys()).toEqual(["005930/1m"]);
    feed.open(key("005930", "5m"));
    expect(subscribedKeys()).toEqual(["005930/5m"]);
    feed.dispose();
    expect(subscribedKeys()).toEqual([]);
  });

  test("최신 페이지를 받지 못하면 쌓은 메시지를 버린다", async () => {
    const { feed, calls, events, flush, push } = realtime();
    feed.open(key("005930", "1m"));
    calls[0]!.reject(new ApiRequestError("network", "서버에 연결하지 못했습니다"));
    await flush();
    push({ type: "bar", sub: "s1", seq: 1, bar: bar(60, 1) });
    feed.reload();
    calls[1]!.resolve(page([bar(0)], null));
    await flush();
    expect(events).toEqual(["failed network", "reset 1"]);
  });
});

describe("BarFeed", () => {
  test("이전 세대의 응답은 버린다", async () => {
    const { feed, calls, events, flush, history } = harness();
    feed.open(key("005930", "D"));
    feed.open(key("005930", "W"));
    calls[0]!.resolve(page([bar(1)], null));
    calls[1]!.resolve(page([bar(5), bar(6)], null));
    await flush();
    expect(events).toEqual(["reset 2"]);
    expect(history()?.bars.map((b) => b.t)).toEqual([5, 6]);
  });

  test("거래소를 바꾸면 새 세대다. 이전 거래소의 늦은 최신·과거 페이지는 버린다", async () => {
    const { feed, calls, events, flush, history } = harness();
    feed.open(key("005930", "D", "krx"));
    calls[0]!.resolve(page([bar(10), bar(11)], 10));
    await flush();
    feed.needOlder();
    feed.open(key("005930", "D", "nxt"));
    expect(calls.map((c) => [c.q.venue, c.q.before])).toEqual([["krx", undefined], ["krx", 10], ["nxt", undefined]]);
    calls[1]!.resolve(page([bar(8), bar(9)], null));
    calls[2]!.resolve(page([bar(20)], null));
    await flush();
    expect(events).toEqual(["reset 2", "reset 1"]);
    expect(history()?.bars.map((b) => b.t)).toEqual([20]);
  });

  test("과거 페이지 요청은 한 번에 하나, nextBefore를 before로 보낸다", async () => {
    const { feed, calls, events, flush } = harness();
    feed.open(key("005930", "D"));
    feed.needOlder(); // 최신 페이지가 오기 전에는 받지 않는다
    calls[0]!.resolve(page([bar(10), bar(11)], 10, bar(12)));
    await flush();
    feed.needOlder();
    feed.needOlder();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.q.before).toBe(10);
    calls[1]!.resolve(page([bar(8), bar(9)], 8));
    await flush();
    expect(events).toEqual(["reset 2", "prepend 2"]);
    feed.needOlder();
    expect(calls[2]!.q.before).toBe(8);
  });

  test("nextBefore가 null이면 더 받지 않는다", async () => {
    const { feed, calls, flush } = harness();
    feed.open(key("005930", "D"));
    calls[0]!.resolve(page([bar(10)], 10));
    await flush();
    feed.needOlder();
    calls[1]!.resolve(page([bar(9)], null));
    await flush();
    feed.needOlder();
    feed.needOlder();
    expect(calls).toHaveLength(2);
  });

  test("봉 주기를 바꾼 뒤 도착한 과거 페이지는 버린다", async () => {
    const { feed, calls, events, flush } = harness();
    feed.open(key("005930", "D"));
    calls[0]!.resolve(page([bar(10)], 10));
    await flush();
    feed.needOlder();
    feed.open(key("005930", "W"));
    calls[1]!.resolve(page([bar(9)], null));
    calls[2]!.resolve(page([bar(20)], null));
    await flush();
    expect(events).toEqual(["reset 1", "reset 1"]);
    expect(calls[1]!.q.period).toBe("D");
  });

  test("최신 페이지 실패를 알린다", async () => {
    const { feed, calls, events, flush } = harness();
    feed.open(key("999999", "D"));
    calls[0]!.reject(new ApiRequestError("unknown_symbol", "없음"));
    await flush();
    expect(events).toEqual(["failed unknown_symbol"]);
  });

  test("과거 페이지 실패를 알리고, 가진 봉은 그대로 두고, 스크롤로는 다시 보내지 않는다", async () => {
    const { feed, calls, events, flush, history } = harness();
    feed.open(key("005930", "D"));
    calls[0]!.resolve(page([bar(10), bar(11)], 10));
    await flush();
    feed.needOlder();
    calls[1]!.reject(new ApiRequestError("kiwoom_auth_failed", "키움 인증에 실패했습니다"));
    await flush();
    expect(events).toEqual(["reset 2", "olderFailed kiwoom_auth_failed"]);
    expect(history()?.bars.map((b) => b.t)).toEqual([10, 11]);
    feed.needOlder();
    feed.needOlder();
    expect(calls).toHaveLength(2);
  });

  test("retryOlder는 실패한 과거 페이지를 다시 받는다", async () => {
    const { feed, calls, events, flush, olderLoads } = harness();
    feed.open(key("005930", "D"));
    calls[0]!.resolve(page([bar(10)], 10));
    await flush();
    feed.needOlder();
    expect(olderLoads()).toBe(1);
    feed.needOlder();
    expect(olderLoads()).toBe(1);
    calls[1]!.reject(new ApiRequestError("kiwoom_unavailable", "잠시 뒤 다시 시도하세요"));
    await flush();
    feed.needOlder();
    expect(olderLoads()).toBe(1);
    feed.retryOlder();
    expect(olderLoads()).toBe(2);
    expect(calls).toHaveLength(3);
    expect(calls[2]!.q.before).toBe(10);
    calls[2]!.resolve(page([bar(9)], null));
    await flush();
    expect(events).toEqual(["reset 1", "olderFailed kiwoom_unavailable", "prepend 1"]);
  });

  test("다시 열면 과거 페이지 실패 상태를 지운다", async () => {
    const { feed, calls, flush } = harness();
    feed.open(key("005930", "D"));
    calls[0]!.resolve(page([bar(10)], 10));
    await flush();
    feed.needOlder();
    calls[1]!.reject(new ApiRequestError("network", "서버에 연결하지 못했습니다"));
    await flush();
    feed.reload();
    calls[2]!.resolve(page([bar(10)], 10));
    await flush();
    feed.needOlder();
    expect(calls).toHaveLength(4);
  });

  test("dispose 뒤 도착한 응답은 버린다", async () => {
    const { feed, calls, events, flush } = harness();
    feed.open(key("005930", "D"));
    feed.dispose();
    calls[0]!.resolve(page([bar(1)], null));
    await flush();
    expect(events).toEqual([]);
  });
});

test("HTTP 페이지보다 늦게 온 옛 subscribed는 봉을 되돌리지 않는다", async () => {
  const { feed, calls, flush, history, push } = realtime();
  feed.open(key("005930", "1m"));
  calls[0]!.resolve(withSeq(page([bar(0)], null, bar(60, 200)), 12));
  await flush();
  push({ type: "subscribed", sub: "s1", seq: 10, current: bar(60, 100) });
  expect(shown(history())).toEqual(["0:0", "60:200"]);
});

test("다시 받은 페이지보다 옛 bar는 봉을 되돌리지 않는다", async () => {
  const { feed, calls, flush, history, push } = realtime();
  feed.open(key("005930", "1m"));
  calls[0]!.resolve(withSeq(page([bar(0)], null, bar(60, 100)), 10));
  await flush();
  push({ type: "reload", sub: "s1", seq: 11, reason: "gap_filled", from: 0 });
  calls[1]!.resolve(withSeq(page([bar(0)], null, bar(60, 200)), 13));
  await flush();
  push({ type: "bar", sub: "s1", seq: 12, bar: bar(60, 150) });
  expect(shown(history())).toEqual(["0:0", "60:200"]);
});

test("페이지보다 옛 confirmed와 reload는 버린다", async () => {
  const { feed, calls, flush, history, push } = realtime();
  feed.open(key("005930", "1m"));
  calls[0]!.resolve(withSeq(page([bar(0)], null, bar(60, 200)), 12));
  await flush();
  push({ type: "confirmed", sub: "s1", seq: 11, bar: bar(60, 100) });
  push({ type: "reload", sub: "s1", seq: 12, reason: "gap_filled", from: 0 });
  expect(shown(history())).toEqual(["0:0", "60:200"]);
  expect(calls).toHaveLength(1);
  push({ type: "bar", sub: "s1", seq: 13, bar: bar(60, 210) });
  expect(shown(history())).toEqual(["0:0", "60:210"]);
});

describe("BarFeed fillOlder", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const run = (from: number, count: number) => Array.from({ length: count }, (_, i) => bar(from + i));

  async function opened() {
    const h = harness();
    h.feed.open(key("005930", "D"));
    h.calls[0]!.resolve(page(run(10_000, 500), 10_000));
    await h.flush();
    return h;
  }

  test("남은 봉 수에 맞춘 limit으로 이어 받고 한 번만 붙인다", async () => {
    const { feed, calls, events, flush, history, olderLoads } = await opened();
    feed.fillOlder(1700);
    expect(calls[1]!.q).toMatchObject({ before: 10_000, limit: 1000 });
    calls[1]!.resolve(page(run(9000, 1000), 9000));
    await flush();
    expect(calls[2]!.q).toMatchObject({ before: 9000, limit: 700 });
    calls[2]!.resolve(page(run(8300, 700), 8300));
    await flush();
    expect(events).toEqual(["reset 500", "prepend 1700"]);
    expect(calls).toHaveLength(3);
    expect(olderLoads()).toBe(1);
    expect(history()?.bars.length).toBe(2200);
    expect(history()?.nextBefore).toBe(8300);
  });

  test("받는 중 더 큰 목표가 오면 목표만 올리고 요청은 직렬이다", async () => {
    const { feed, calls, events, flush } = await opened();
    feed.fillOlder(100);
    feed.fillOlder(900);
    feed.needOlder();
    expect(calls).toHaveLength(2);
    calls[1]!.resolve(page(run(9500, 500), 9500));
    await flush();
    expect(calls[2]!.q).toMatchObject({ before: 9500, limit: 500 });
    calls[2]!.resolve(page(run(9000, 500), 9000));
    await flush();
    expect(events.at(-1)).toBe("prepend 1000");
  });

  test("첫 응답 뒤 400ms가 지나면 모은 것을 한 번 먼저 붙인다", async () => {
    const { feed, calls, events, history } = await opened();
    vi.useFakeTimers();
    feed.fillOlder(1500);
    calls[1]!.resolve(page(run(9500, 500), 9500));
    await vi.advanceTimersByTimeAsync(FILL_PARTIAL_MS);
    expect(events.at(-1)).toBe("prepend 500 more");
    expect(history()?.nextBefore).toBe(9500);
    calls[2]!.resolve(page(run(9000, 500), 9000));
    await vi.advanceTimersByTimeAsync(FILL_PARTIAL_MS * 3);
    calls[3]!.resolve(page(run(8500, 500), 8500));
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(["reset 500", "prepend 500 more", "prepend 1000"]);
    expect(history()?.bars.length).toBe(2000);
  });

  test("과거 끝에 닿으면 멈춘다", async () => {
    const { feed, calls, events, flush, history } = await opened();
    feed.fillOlder(5000);
    calls[1]!.resolve(page(run(9900, 100), null));
    await flush();
    expect(events.at(-1)).toBe("prepend 100");
    expect(history()?.nextBefore).toBeNull();
    feed.fillOlder(5000);
    expect(calls).toHaveLength(2);
  });

  test("한 채우기는 쪽 수 상한에서 멈춘다", async () => {
    const { feed, calls, events, flush } = await opened();
    feed.fillOlder(100_000);
    for (let i = 1; i <= MAX_FILL_PAGES; i++) {
      calls[i]!.resolve(page([bar(10_000 - i)], 10_000 - i));
      await flush();
    }
    expect(calls).toHaveLength(MAX_FILL_PAGES + 1);
    expect(events.at(-1)).toBe(`prepend ${MAX_FILL_PAGES}`);
  });

  test("같은 커서로 빈 쪽이 오면 그 커서를 끝으로 기억한다", async () => {
    const { feed, calls, events, flush, history } = await opened();
    feed.fillOlder(1500);
    calls[1]!.resolve(page([], 10_000));
    await flush();
    expect(events.at(-1)).toBe("prepend 0");
    expect(history()?.nextBefore).toBeNull();
    feed.fillOlder(1500);
    feed.needOlder();
    expect(calls).toHaveLength(2);
  });

  test("원천이 아직 찾는 중이라고 알린 빈 쪽은 멈추되 다음에 같은 커서로 이어 묻는다", async () => {
    const { feed, calls, flush, history } = await opened();
    feed.fillOlder(1500);
    calls[1]!.resolve({ ...page([], 10_000), seeking: true });
    await flush();
    expect(calls).toHaveLength(2);
    expect(history()?.nextBefore).toBe(10_000);
    feed.fillOlder(1500);
    expect(calls[2]!.q.before).toBe(10_000);
  });

  test("중간에 실패하면 모은 것을 붙이고 실패를 알린 뒤 다시 시도 전까지 받지 않는다", async () => {
    const { feed, calls, events, flush } = await opened();
    feed.fillOlder(1500);
    calls[1]!.resolve(page(run(9500, 500), 9500));
    await flush();
    calls[2]!.reject(new ApiRequestError("kiwoom_unavailable", "x"));
    await flush();
    expect(events.slice(1)).toEqual(["prepend 500", "olderFailed kiwoom_unavailable"]);
    feed.fillOlder(1500);
    expect(calls).toHaveLength(3);
    feed.retryOlder();
    expect(calls[3]!.q.before).toBe(9500);
  });

  test("중간 실패의 prepended 안에서 dispose하면 olderFailed를 알리지 않는다", async () => {
    const { feed, calls, events, flush } = harness(undefined, {
      onPrepended: (f) => f.dispose(),
    });
    feed.open(key("005930", "D"));
    calls[0]!.resolve(page(run(10_000, 500), 10_000));
    await flush();
    feed.fillOlder(1500);
    calls[1]!.resolve(page(run(9500, 500), 9500));
    await flush();
    calls[2]!.reject(new ApiRequestError("kiwoom_unavailable", "x"));
    await flush();
    expect(events).toEqual(["reset 500", "prepend 500"]);
  });

  test("다시 열면 모으던 것을 버리고 이전 요청을 취소한다", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const resolvers: ((p: BarsPage) => void)[] = [];
    const events: string[] = [];
    const feed = new BarFeed(
      (_q, signal) => new Promise((resolve) => { signals.push(signal); resolvers.push(resolve); }),
      {
        reset: (h) => events.push(`reset ${h.bars.length}`),
        prepended: (_h, added) => events.push(`prepend ${added}`),
        failed: () => {}, olderFailed: () => {}, live: () => {}, confirmed: () => {}, subError: () => {},
      },
    );
    feed.open(key("005930", "D"));
    resolvers[0]!(page(run(10_000, 500), 10_000));
    await vi.advanceTimersByTimeAsync(0);
    feed.fillOlder(1500);
    resolvers[1]!(page(run(9500, 500), 9500));
    await vi.advanceTimersByTimeAsync(0);
    feed.open(key("000660", "D"));
    resolvers[2]!(page(run(9000, 500), 9000));
    await vi.advanceTimersByTimeAsync(FILL_PARTIAL_MS * 2);
    expect(signals[2]!.aborted).toBe(true);
    expect(events).toEqual(["reset 500"]);
  });
});

describe("BarFeed 지수 진행 봉의 거래대금", () => {
  const kept = { ...bar(120, 7), v: 1_000, a: 9_000_000_000 };
  const bare = (t: number, v: number): Bar => ({ ...bar(t, 8), v });
  const confirmed = (b: Bar): SubEvent => ({ type: "confirmed", sub: "s1", seq: 1, bar: b });

  async function opened(symbol: string) {
    const h = realtime();
    h.feed.open(key(symbol, "D", null));
    h.calls[0]!.resolve(page([bar(0)], null, kept));
    await h.flush();
    return h;
  }

  test.each<readonly [string, (b: Bar) => SubEvent, (h: History) => Bar | null | undefined]>([
    ["bar", (b) => ({ type: "bar", sub: "s1", seq: 1, bar: b }), (h) => h.current],
    ["subscribed", (b) => ({ type: "subscribed", sub: "s1", seq: 1, current: b }), (h) => h.current],
    ["confirmed", confirmed, (h) => h.bars.at(-1)],
  ])("거래대금 없이 온 %s은 가진 거래대금을 거래량만큼 늘려 잇는다", async (_type, message, read) => {
    const h = await opened("IDX:001");
    h.push(message(bare(120, 1_003)));
    expect(read(h.history()!)).toEqual({ ...bare(120, 1_003), a: 9_027_000_000 });
  });

  test("거래대금이 실려 오면 그 값을 쓰고, 새 구간의 봉에는 만들어 붙이지 않는다", async () => {
    const h = await opened("IDX:001");
    h.push({ type: "bar", sub: "s1", seq: 1, bar: { ...bare(120, 1_003), a: 9_100_000_000 } });
    expect(h.history()!.current!.a).toBe(9_100_000_000);
    h.push({ type: "bar", sub: "s1", seq: 2, bar: bare(180, 5) });
    expect(h.history()!.current).toEqual(bare(180, 5));
  });

  test("주식 봉은 온 그대로다", async () => {
    const h = await opened("005930");
    h.push({ type: "bar", sub: "s1", seq: 1, bar: bare(120, 1_003) });
    expect(h.history()!.current).toEqual(bare(120, 1_003));
  });
});

describe("BarFeed 끝난 봉 알림", () => {
  afterEach(() => vi.useRealTimers());

  const confirm = (seq: number, b: Bar, incomplete?: true): SubEvent => ({ type: "confirmed", sub: "s1", seq, bar: b, ...(incomplete ? { incomplete } : {}) });

  async function opened(openedAtSec = 100) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(openedAtSec * 1000);
    const h = realtime();
    h.feed.open(key("005930", "1m"));
    h.calls[0]!.resolve(page([bar(0)], null, bar(60, 5)));
    await h.flush();
    h.events.length = 0;
    return h;
  }

  test("완전한 봉은 closing과 closed가 한 번씩 이어서 온다", async () => {
    const h = await opened();
    h.push(confirm(1, bar(60, 6)));
    h.push(confirm(2, bar(60, 6)));
    expect(h.events).toEqual(["confirmed 60:6", "closing 60:6", "closed 60:6"]);
  });

  test("incomplete 뒤 같은 값이 오면 다시 그리지 않고 closed만 알린다", async () => {
    const h = await opened();
    h.push(confirm(1, bar(60, 6), true));
    h.push({ type: "bar", sub: "s1", seq: 2, bar: bar(120, 7) });
    h.push(confirm(3, bar(60, 6)));
    expect(h.events).toEqual(["confirmed 60:6", "closing 60:6", "live 120:7", "closed 60:6"]);
  });

  test("incomplete 뒤 다른 값이 오면 고친 값으로 closed를 알린다", async () => {
    const h = await opened();
    h.push(confirm(1, bar(60, 6), true));
    h.push(confirm(2, bar(60, 8)));
    expect(h.events).toEqual(["confirmed 60:6", "closing 60:6", "confirmed 60:8", "closed 60:8"]);
    expect(shown(h.history())).toEqual(["0:0", "60:8"]);
  });

  test("뒤 봉이 확정된 다음에 온 완전한 값도 t로 맞춰 closed를 알린다", async () => {
    const h = await opened();
    h.push(confirm(1, bar(60, 6), true));
    h.push(confirm(2, bar(120, 7), true));
    h.push(confirm(3, bar(60, 6)));
    expect(h.events.filter((event) => event.startsWith("clos"))).toEqual(["closing 60:6", "closing 120:7", "closed 60:6"]);
    expect(shown(h.history())).toEqual(["0:0", "60:6", "120:7"]);
  });

  test("replaced로 다시 받은 쪽에 기다리던 봉이 확정돼 있으면 closed를 알린다", async () => {
    const h = await opened();
    h.push(confirm(1, bar(60, 6), true));
    h.push({ type: "reload", sub: "s1", seq: 2, reason: "replaced", from: 60 });
    h.calls[1]!.resolve(page([bar(0), bar(60, 9)], null));
    await h.flush();
    expect(h.events).toEqual(["confirmed 60:6", "closing 60:6", "reset 2", "closed 60:9"]);
  });

  test.each([
    ["resync", (h: Awaited<ReturnType<typeof opened>>) => h.push({ type: "resync" })],
    ["다른 reload", (h: Awaited<ReturnType<typeof opened>>) => h.push({ type: "reload", sub: "s1", seq: 2, reason: "gap_filled", from: 60 })],
    ["다시 받기", (h: Awaited<ReturnType<typeof opened>>) => h.feed.reload()],
    ["다시 열기", (h: Awaited<ReturnType<typeof opened>>) => h.feed.open(key("005930", "1m"))],
  ])("%s는 기다리던 봉을 버린다", async (_name, drop) => {
    const h = await opened();
    h.push(confirm(1, bar(60, 6), true));
    drop(h);
    h.calls[1]!.resolve(page([bar(0), bar(60, 6)], null));
    await h.flush();
    expect(h.events.filter((event) => event.startsWith("closed"))).toEqual([]);
  });

  test("같은 봉 열을 다시 받아도 closed는 t마다 한 번이다", async () => {
    const h = await opened();
    h.push(confirm(1, bar(60, 6)));
    h.feed.reload();
    h.calls[1]!.resolve(page([bar(0), bar(60, 6)], null));
    await h.flush();
    h.push(confirm(2, bar(60, 6)));
    expect(h.events.filter((event) => event.startsWith("clos"))).toEqual(["closing 60:6", "closed 60:6"]);
  });

  test("열기 전에 끝난 봉은 알리지 않는다", async () => {
    const h = await opened(500);
    h.push(confirm(1, bar(60, 6)));
    expect(h.events).toEqual(["confirmed 60:6"]);
  });

  test("끊긴 사이에 끝난 봉은 이어진 뒤 확정이 와도 알리지 않고, 그 뒤에 끝난 봉은 알린다", async () => {
    const h = await opened();
    vi.setSystemTime(130_000);
    h.push({ type: "resync" });
    h.calls[1]!.resolve(page([bar(0), bar(60, 6)], null, bar(120, 7)));
    await h.flush();
    h.push(confirm(1, bar(60, 6)));
    vi.setSystemTime(182_000);
    h.push(confirm(2, bar(120, 7)));
    expect(h.events.filter((event) => event.startsWith("clos"))).toEqual(["closing 120:7", "closed 120:7"]);
  });

  test("확정 없이 다음 봉이 오면 앞 봉은 조회한 값을 받은 때에 closed다", async () => {
    const h = await opened();
    h.push({ type: "bar", sub: "s1", seq: 1, bar: bar(120, 8) });
    expect(h.events).toEqual(["confirmed 60:5", "closing 60:5", "live 120:8"]);
    h.calls[1]!.resolve(page([bar(0), bar(60, 5)], null, bar(120, 8)));
    await h.flush();
    expect(h.events.at(-1)).toBe("closed 60:5");
  });
});
