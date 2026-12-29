import { describe, expect, test } from "vitest";
import { useServerCalendarStore } from "../api/serverMode";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { Period } from "../api/generated/Period";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SeriesKey } from "../api/bars";
import type { SubEvent } from "../feed/marketSocket";
import type { HubEvent, StreamRef } from "../feed/protocol";
import { IndexBarEvents, INDEX_CHECK_SPREAD_MS, indexBarRoute, type LiveIndexSource } from "./indexBars";
import { REST_BAR_CLOSE_MS, REST_BAR_LAG_MS } from "../lib/barClose";
import { PUBLIC_DAY_BAR_POLL_MS, PUBLIC_MINUTE_BAR_POLL_MS, type PollDeps, restBarRoute } from "./restFeeds";

const KIWOOM_SLOWEST_TICK_MS = 10_803;
const KOSPI = "IDX:001" as SymbolCode;
const INDEX_REF: StreamRef = { channel: "index", venue: "combined", symbol: KOSPI };
const kst = (time: string, day = "2026-11-09"): number => Date.parse(`${day}T${time}+09:00`);
const sec = (time: string, day?: string): number => kst(time, day) / 1000;
const key = (period: Period): SeriesKey => ({ symbol: KOSPI, venue: null, period });
const bar = (t: number, [o, h, l, c]: readonly [number, number, number, number], v: number): Bar => ({ t, o, h, l, c, v });
const page = (bars: Bar[], current: Bar | null): BarsPage => ({ symbol: KOSPI, venue: null, period: "1m", bars, current, nextBefore: null, seq: null });

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function harness(period: Period, startMs: number, answer: (nowMs: number) => BarsPage | Error, heldFromStart = false) {
  let nowMs = startMs;
  let hidden = false;
  let timers: { readonly atMs: number; readonly run: () => void }[] = [];
  const asked: number[] = [];
  const events: SubEvent[] = [];
  const emits = new Set<(event: HubEvent) => void>();
  const emit = (event: HubEvent) => {
    for (const deliver of [...emits]) deliver(event);
  };
  let hold: Promise<void> | null = null;
  let release = () => {};
  const holdReplies = () => {
    hold = new Promise((resolve) => {
      release = () => {
        hold = null;
        resolve();
      };
    });
    return () => release();
  };
  if (heldFromStart) holdReplies();
  const deps: PollDeps = {
    set: (run, delayMs) => {
      const timer = { atMs: nowMs + delayMs, run };
      timers.push(timer);
      return timer;
    },
    clear: (handle) => {
      timers = timers.filter((timer) => timer !== handle);
    },
    hidden: () => hidden,
    nowMs: () => nowMs,
    random: () => 0.5,
    getJson: async <T,>() => {
      asked.push(nowMs);
      const reply = answer(nowMs);
      if (hold !== null) await hold;
      if (reply instanceof Error) throw reply;
      return reply as T;
    },
  };
  const live: LiveIndexSource = {
    subscribe: (ref, handler) => {
      expect(ref).toEqual(INDEX_REF);
      emits.add(handler);
      return () => {
        emits.delete(handler);
      };
    },
  };
  const route = indexBarRoute(live, restBarRoute(deps), deps);
  const stop = route.subscribe(key(period), "c1", (event) => events.push(event));
  const openAnother = () => {
    const seen: SubEvent[] = [];
    route.subscribe(key(period), "c2", (event) => seen.push(event));
    return seen;
  };
  const advanceTo = async (untilMs: number) => {
    for (;;) {
      const next = timers.filter((timer) => timer.atMs <= untilMs).sort((a, b) => a.atMs - b.atMs)[0];
      if (next === undefined) break;
      timers = timers.filter((timer) => timer !== next);
      nowMs = Math.max(nowMs, next.atMs);
      next.run();
      await settle();
    }
    nowMs = untilMs;
  };
  let traded = 1_000;
  const push = (level: number, atMs = nowMs, cumulativeVolume = traded + 1) => {
    traded = cumulativeVolume;
    emit({ type: "frame", stream: INDEX_REF, frame: { kind: "delta", venue: "combined", symbol: KOSPI, seq: 1, epoch: 1, body: { channel: "index", data: { atMs, levelCenti: Math.round(level * 100), changeCenti: 0, cumulativeVolume } } } as never });
  };
  const tickEvery = async (stepMs: number, untilMs: number, level: (atMs: number) => number) => {
    while (nowMs + stepMs <= untilMs) {
      await advanceTo(nowMs + stepMs);
      push(level(nowMs));
    }
    await advanceTo(untilMs);
  };
  return {
    asked,
    events,
    stop,
    openAnother,
    push,
    advanceTo,
    timerCount: () => timers.length,
    followed: () => emits.size > 0,
    down: () => emit({ type: "link", stream: INDEX_REF, live: false, atMs: nowMs }),
    hide: (next: boolean) => {
      hidden = next;
    },
    holdReplies,
    release: () => release(),
    last: () => events.at(-1),
    tickEvery,
    tickEverySecond: (untilMs: number, level: (atMs: number) => number) => tickEvery(1_000, untilMs, level),
  };
}

const MINUTES: readonly (readonly [Period, number])[] = [["1m", 1], ["3m", 3], ["5m", 5], ["10m", 10], ["15m", 15], ["30m", 30], ["60m", 60]];

describe("지수 실시간 봉", () => {
  test("실시간 값이 오면 다음 조회를 기다리지 않고 현재 분봉의 종가가 바뀌고 고가·저가가 넓어진다", async () => {
    const t = sec("10:00:00");
    const h = harness("1m", kst("10:00:10"), () => page([], bar(t, [2_500, 2_501, 2_499, 2_500.5], 70)));
    await settle();
    expect(h.events).toEqual([{ type: "subscribed", sub: "c1", seq: expect.any(Number), current: bar(t, [2_500, 2_501, 2_499, 2_500.5], 70) }]);
    await h.advanceTo(kst("10:00:11"));
    h.push(2_503.21);
    expect(h.last()).toMatchObject({ type: "bar", bar: bar(t, [2_500, 2_503.21, 2_499, 2_503.21], 70) });
    h.push(2_498.07);
    expect(h.last()).toMatchObject({ type: "bar", bar: bar(t, [2_500, 2_503.21, 2_498.07, 2_498.07], 71) });
    expect(h.asked).toHaveLength(1);
  });

  test.each(MINUTES)("%s: 구간이 바뀐 뒤 첫 실시간 값에 앞 봉이 확정되고 새 봉이 생긴다", async (period, minutes) => {
    const t = sec("10:00:00");
    const end = t + minutes * 60;
    const h = harness(period, end * 1000 - 2_000, () => page([], bar(t, [2_500, 2_501, 2_499, 2_500], 70)));
    await settle();
    await h.advanceTo(end * 1000 - 1_000);
    h.push(2_502);
    const before = h.events.length;
    await h.advanceTo(end * 1000);
    h.push(2_505);
    expect(h.events.slice(before)).toEqual([
      { type: "confirmed", sub: "c1", seq: expect.any(Number), bar: bar(t, [2_500, 2_502, 2_499, 2_502], 70), incomplete: true },
      { type: "bar", sub: "c1", seq: expect.any(Number), bar: bar(end, [2_505, 2_505, 2_505, 2_505], 1) },
    ]);
  });

  test.each([
    ["120m", "10:00:00", "12:00:00"],
    ["240m", "08:00:00", "12:00:00"],
  ] as const)("%s: KST 자정 기준 경계를 넘으면 앞 봉을 확정하고 새 봉을 연다", async (period, startClock, nextClock) => {
    const t = sec(startClock);
    const end = sec(nextClock);
    const h = harness(period, end * 1000 - 2_000, () => page([], bar(t, [2_500, 2_501, 2_499, 2_500], 70)));
    await settle();
    await h.advanceTo(end * 1000 - 1_000);
    h.push(2_502);
    const before = h.events.length;
    await h.advanceTo(end * 1000);
    h.push(2_505);
    expect(h.events.slice(before)).toEqual([
      { type: "confirmed", sub: "c1", seq: expect.any(Number), bar: bar(t, [2_500, 2_502, 2_499, 2_502], 70), incomplete: true },
      { type: "bar", sub: "c1", seq: expect.any(Number), bar: bar(end, [2_505, 2_505, 2_505, 2_505], 1) },
    ]);
  });

  test.each(["120m", "240m"] as const)("%s: 09:00 이전에 current가 null로 열려도 09:05 실시간 값으로 08:00 봉을 열고 갱신한다", async (period) => {
    const h = harness(period, kst("08:55:00"), () => page([], null));
    await settle();
    expect(h.events).toEqual([{ type: "subscribed", sub: "c1", seq: expect.any(Number), current: null }]);
    h.push(2_500, kst("08:59:50"));
    expect(h.events).toHaveLength(1);
    h.push(2_510, kst("09:05:00"));
    expect(h.last()).toMatchObject({ type: "bar", bar: bar(sec("08:00:00"), [2_510, 2_510, 2_510, 2_510], 0) });
    h.push(2_515, kst("09:05:10"));
    expect(h.last()).toMatchObject({ type: "bar", bar: bar(sec("08:00:00"), [2_510, 2_515, 2_510, 2_515], 1) });
  });

  test.each([["D", "2026-11-09"], ["W", "2026-11-09"], ["M", "2026-11-01"], ["Q", "2026-10-01"], ["Y", "2026-01-01"]] as const)("%s: 현재 봉의 종가·고가·저가가 실시간 값으로 바뀐다", async (period, day) => {
    const t = sec("00:00:00", day);
    const h = harness(period, kst("10:00:00"), () => page([], bar(t, [2_500, 2_510, 2_490, 2_500], 9_000)));
    await settle();
    await h.advanceTo(kst("10:00:01"));
    h.push(2_511);
    h.push(2_489);
    expect(h.last()).toMatchObject({ type: "bar", bar: bar(t, [2_500, 2_511, 2_489, 2_489], 9_001) });
  });

  test("일봉은 다음 거래일 정규장 첫 값에 앞 봉을 확정하고 새 봉을 연다", async () => {
    const t = sec("00:00:00");
    const h = harness("D", kst("15:29:00"), () => page([], bar(t, [2_500, 2_510, 2_490, 2_500], 9_000)));
    await settle();
    h.push(2_500);
    const before = h.events.length;
    h.push(2_520, kst("08:59:50", "2026-11-10"));
    expect(h.events).toHaveLength(before);
    h.push(2_521, kst("09:00:01", "2026-11-10"));
    expect(h.events.slice(before).map((event) => event.type)).toEqual(["confirmed", "bar"]);
    expect(h.last()).toMatchObject({ bar: bar(sec("00:00:00", "2026-11-10"), [2_521, 2_521, 2_521, 2_521], 1) });
  });
});

describe("조회와 실시간 맞추기", () => {
  const t = sec("10:00:00");

  test("조회를 보낸 뒤 온 실시간 값의 종가는 늦게 온 조회 값으로 되돌리지 않고, 시가·거래량과 고가·저가는 조회에 맞춘다", async () => {
    const replies = [page([], bar(t, [2_500, 2_501, 2_499, 2_500], 70)), page([], bar(t, [2_500.1, 2_504, 2_498, 2_501], 90))];
    const h = harness("1m", kst("10:00:05"), () => replies.shift()!);
    await settle();
    h.push(2_500.5);
    const release = h.holdReplies();
    await h.advanceTo(kst("10:00:30"));
    expect(h.asked).toHaveLength(2);
    h.push(2_502);
    release();
    await settle();
    expect(h.last()).toMatchObject({ type: "bar", bar: bar(t, [2_500.1, 2_504, 2_498, 2_502], 90) });
  });

  test("조회보다 먼저 온 실시간 값은 조회 값으로 바로잡는다", async () => {
    const replies = [page([], bar(t, [2_500, 2_501, 2_499, 2_500], 70)), page([], bar(t, [2_500, 2_504, 2_499, 2_503], 90))];
    const h = harness("1m", kst("10:00:05"), () => replies.shift()!);
    await settle();
    h.push(2_530);
    await h.advanceTo(kst("10:00:30"));
    expect(h.last()).toMatchObject({ type: "bar", bar: bar(t, [2_500, 2_504, 2_499, 2_503], 90) });
  });

  test("아직 앞 구간을 주는 조회가 와도 실시간이 연 새 봉을 지킨다", async () => {
    const h = harness("1m", kst("10:00:30"), () => page([], bar(t, [2_500, 2_501, 2_499, 2_500], 70)));
    await settle();
    await h.advanceTo(kst("10:00:59"));
    h.push(2_500);
    await h.advanceTo(kst("10:01:00"));
    h.push(2_510);
    const before = h.events.length;
    const asked = h.asked.length;
    await h.advanceTo(kst("10:01:16"));
    expect(h.asked.length).toBeGreaterThan(asked);
    expect(h.events).toHaveLength(before);
  });

  test("첫 조회 전에 온 실시간 값은 봉을 열 때 함께 반영한다", async () => {
    const h = harness("1m", kst("10:01:01"), () => page([], bar(t, [2_500, 2_501, 2_499, 2_500], 70)));
    h.push(2_509);
    h.push(2_510);
    await settle();
    expect(h.events.map((event) => event.type)).toEqual(["subscribed", "confirmed", "bar"]);
    expect(h.last()).toMatchObject({ bar: bar(t + 60, [2_510, 2_510, 2_510, 2_510], 1) });
  });

  test("장이 끝난 뒤 받은 옛 값이나 정규장 밖의 값은 새 봉을 만들지 않는다", async () => {
    const closed = bar(sec("15:30:00"), [2_500, 2_500, 2_500, 2_500], 10);
    const h = harness("1m", kst("15:33:00"), () => page([closed], null));
    await settle();
    h.push(2_501, kst("15:30:20"));
    h.push(2_501, kst("15:32:59"));
    expect(h.events).toEqual([{ type: "subscribed", sub: "c1", seq: expect.any(Number), current: null }]);
  });

  test("개장 지연일에는 09:30 값으로 일봉을 열지 않고 10:00:01에 열며 16:30 분봉을 통과시키고 16:31을 막는다", async () => {
    useServerCalendarStore.setState({
      closedDays: [],
      openOverrides: [],
      tradingHours: { "20261119": { openMinute: 600, closeMinute: 990 } },
    });
    try {
      const prevDayT = sec("00:00:00", "2026-11-18");
      const dayH = harness("D", kst("15:29:00", "2026-11-18"), () => page([], bar(prevDayT, [2_500, 2_510, 2_490, 2_500], 9_000)));
      await settle();
      dayH.push(2_500);
      const beforeDay = dayH.events.length;
      dayH.push(2_520, kst("09:30:00", "2026-11-19"));
      expect(dayH.events).toHaveLength(beforeDay);
      dayH.push(2_520, kst("09:59:50", "2026-11-19"));
      expect(dayH.events).toHaveLength(beforeDay);
      dayH.push(2_521, kst("10:00:01", "2026-11-19"));
      expect(dayH.events.slice(beforeDay).map((event) => event.type)).toEqual(["confirmed", "bar"]);
      expect(dayH.last()).toMatchObject({ bar: bar(sec("00:00:00", "2026-11-19"), [2_521, 2_521, 2_521, 2_521], 1) });

      const closed = bar(sec("16:29:00", "2026-11-19"), [2_500, 2_500, 2_500, 2_500], 10);
      const minH = harness("1m", kst("16:29:30", "2026-11-19"), () => page([closed], null));
      await settle();
      minH.push(2_500, kst("16:29:40", "2026-11-19"));
      minH.push(2_505, kst("16:30:05", "2026-11-19"));
      expect(minH.last()).toMatchObject({ type: "bar", bar: { t: sec("16:30:00", "2026-11-19"), c: 2_505 } });

      const beforeAfterClose = minH.events.length;
      minH.push(2_510, kst("16:31:05", "2026-11-19"));
      expect(minH.events).toHaveLength(beforeAfterClose);
    } finally {
      useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
    }
  });

  test("실시간이 한 구간 넘게 비면 봉을 다시 받게 한다", async () => {
    const h = harness("1m", kst("10:00:30"), () => page([], bar(t, [2_500, 2_501, 2_499, 2_500], 70)));
    await settle();
    h.push(2_500, kst("10:00:31"));
    const before = h.events.length;
    h.push(2_510, kst("10:03:00"));
    expect(h.events.slice(before)).toMatchObject([{ type: "reload", reason: "gap_filled", from: t }, { type: "bar", bar: { t: t + 180 } }]);
  });

  test("구간이 바뀌자마자 빈 구간을 다시 받으면 빠졌을 수 있는 앞 봉을 나중에 한 번 더 확인한다", () => {
    const bars = (clock: string) => {
      const opened = new IndexBarEvents("c1", key("1m"), () => {});
      opened.page(page([], bar(t, [2_500, 2_501, 2_499, 2_500], 70)), kst("10:00:30"));
      opened.tick({ atMs: kst("10:00:31"), level: 2_500, cumulativeVolume: 10 });
      opened.tick({ atMs: kst(clock), level: 2_510, cumulativeVolume: 20 });
      return opened;
    };
    expect(bars("10:03:01").checkAtMs).toBe(kst("10:03:00") + REST_BAR_LAG_MS + REST_BAR_CLOSE_MS);
    expect(bars("10:03:20").checkAtMs).toBeNull();
  });

  test("닫힌 봉이 조회 값과 다르면 봉을 다시 받지 않고 그 봉만 조회 값으로 바로잡는다", async () => {
    const official = (startSec: number): Bar => bar(startSec, [2_500, 2_506, 2_499, 2_504], 100);
    const h = harness("1m", kst("10:00:30"), (nowMs) => {
      const current = Math.floor(nowMs / 60_000) * 60;
      return page([official(current - 60)], bar(current, [2_500, 2_500, 2_500, 2_500], 5));
    });
    await settle();
    h.push(2_500);
    await h.tickEverySecond(kst("10:05:30"), () => 2_500);
    expect(h.events.filter((event) => event.type === "reload")).toEqual([]);
    const settled = new Map<number, Bar>();
    for (const event of h.events) if (event.type === "confirmed") settled.set(event.bar.t, event.bar);
    expect([...settled.values()]).toEqual([0, 1, 2, 3, 4].map((minute) => official(t + minute * 60)));
  });

  test("닫힌 봉이 조회 값과 같으면 완전한 confirmed를 한 번 더 보낸다", () => {
    const events: SubEvent[] = [];
    const bars = new IndexBarEvents("c1", key("1m"), (event) => events.push(event));
    const closed = bar(t, [2_500, 2_501, 2_499, 2_500], 70);
    bars.page(page([], closed), kst("10:00:50"));
    bars.tick({ atMs: kst("10:00:59"), level: 2_500, cumulativeVolume: 10 });
    bars.tick({ atMs: kst("10:01:00"), level: 2_505, cumulativeVolume: 15 });
    const before = events.length;
    bars.page(page([closed], bar(t + 60, [2_505, 2_505, 2_505, 2_505], 5)), kst("10:01:14"));
    expect(events.slice(before).filter((event) => event.type !== "bar")).toStrictEqual([{ type: "confirmed", sub: "c1", seq: expect.any(Number), bar: closed }]);
    expect(bars.checkAtMs).toBeNull();
  });

  test("조회에 없는 봉을 실시간으로 만들었으면 봉을 다시 받아 지우고 지금 봉을 이어 보낸다", () => {
    const events: SubEvent[] = [];
    const bars = new IndexBarEvents("c1", key("1m"), (event) => events.push(event));
    bars.page(page([], bar(t, [2_500, 2_501, 2_499, 2_500], 70)), kst("10:00:50"));
    bars.tick({ atMs: kst("10:00:59"), level: 2_500, cumulativeVolume: 10 });
    bars.tick({ atMs: kst("10:01:00"), level: 2_505, cumulativeVolume: 15 });
    const before = events.length;
    bars.page(page([], bar(t + 60, [2_505, 2_505, 2_505, 2_505], 5)), kst("10:01:14"));
    expect(events.slice(before)).toMatchObject([{ type: "reload", reason: "replaced", from: t }, { type: "bar", bar: { t: t + 60 } }]);
  });

  test("거래가 없는 동시호가 동안에는 새 봉을 열지 않는다", async () => {
    const h = harness("1m", kst("15:20:30"), () => page([bar(sec("15:20:00"), [2_500, 2_500, 2_500, 2_500], 10)], null));
    await settle();
    const before = h.events.length;
    for (const clock of ["15:21:00", "15:22:00", "15:23:00"]) h.push(2_500, kst(clock), 900);
    expect(h.events).toHaveLength(before);
    h.push(2_503, kst("15:30:05"), 1_500);
    expect(h.last()).toMatchObject({ type: "bar", bar: { t: sec("15:30:00"), c: 2_503 } });
  });
});

test("지수 일봉의 확인 조회는 30초에 퍼진다", async () => {
  const day = sec("00:00:00");
  const h = harness("D", kst("19:59:00"), () => page([], bar(day, [2_500, 2_500, 2_500, 2_500], 100)));
  await settle();
  h.push(2_500);
  await h.tickEverySecond(kst("20:00:27"), () => 2_500);
  expect(h.asked).toEqual([kst("19:59:00")]);
  await h.tickEverySecond(kst("20:00:29"), () => 2_500);
  expect(h.asked).toEqual([kst("19:59:00"), kst("20:00:28")]);
});

describe("지수 봉 거래량", () => {
  const t = sec("10:00:00");
  const opened = (period: Period, current: Bar, askedAt: string) => {
    const events: SubEvent[] = [];
    const bars = new IndexBarEvents("c1", key(period), (event) => events.push(event));
    bars.page(page([], current), kst(askedAt));
    const volume = () => {
      const last = events.at(-1);
      return last?.type === "bar" ? last.bar.v : null;
    };
    return { bars, events, volume };
  };

  test("봉 중간에 열어도 조회한 거래량부터 누적 거래량이 늘어난 만큼 늘고, 새 봉은 0부터 센다", () => {
    const { bars, volume } = opened("1m", bar(t, [2_500, 2_500, 2_500, 2_500], 700), "10:00:30");
    const seen = [["10:00:31", 50_000], ["10:00:40", 50_120], ["10:00:59", 50_300], ["10:01:01", 50_340], ["10:01:05", 50_400]] as const;
    expect(seen.map(([clock, cumulativeVolume]) => {
      bars.tick({ atMs: kst(clock), level: 2_500, cumulativeVolume });
      return volume();
    })).toEqual([700, 820, 1_000, 40, 100]);
  });

  test("누적 거래량이 줄었다 다시 늘어도 봉 거래량은 줄거나 튀지 않는다", () => {
    const { bars, volume } = opened("5m", bar(t, [2_500, 2_500, 2_500, 2_500], 700), "10:00:30");
    expect([50_000, 50_100, 30, 60, 90].map((cumulativeVolume, index) => {
      bars.tick({ atMs: kst("10:00:31") + index * 1_000, level: 2_500, cumulativeVolume });
      return volume();
    })).toEqual([700, 800, 800, 830, 860]);
  });

  test("오래 끊겼다 이어지면 그사이 거래량을 새 봉에 몰아넣지 않는다", () => {
    const { bars, volume } = opened("1m", bar(t, [2_500, 2_500, 2_500, 2_500], 700), "10:00:10");
    bars.tick({ atMs: kst("10:00:11"), level: 2_500, cumulativeVolume: 50_000 });
    bars.tick({ atMs: kst("10:01:50"), level: 2_500, cumulativeVolume: 59_000 });
    expect(volume()).toBe(0);
  });

  test.each([
    ["일봉은 그날 누적 거래량으로 시작한다", "D", 400],
    ["분봉은 0부터 시작한다", "1m", 0],
  ] as const)("날이 바뀌어 누적 거래량이 처음부터 다시 세어지면 %s", (_label, period, expected) => {
    const start = period === "D" ? sec("00:00:00") : sec("15:30:00");
    const { bars, volume } = opened(period, bar(start, [2_500, 2_500, 2_500, 2_500], 300_000), "15:30:10");
    bars.tick({ atMs: kst("15:30:11"), level: 2_500, cumulativeVolume: 300_000 });
    bars.tick({ atMs: kst("09:00:01", "2026-11-10"), level: 2_510, cumulativeVolume: 400 });
    expect(volume()).toBe(expected);
  });

  test("늦게 온 조회의 적은 거래량은 이미 보인 거래량을 줄이지 않는다", () => {
    const { bars, volume } = opened("5m", bar(t, [2_500, 2_500, 2_500, 2_500], 700), "10:00:10");
    bars.tick({ atMs: kst("10:00:11"), level: 2_500, cumulativeVolume: 50_000 });
    bars.tick({ atMs: kst("10:00:20"), level: 2_500, cumulativeVolume: 50_300 });
    bars.page(page([], bar(t, [2_500, 2_501, 2_499, 2_500], 900)), kst("10:00:21"));
    expect(volume()).toBe(1_000);
  });
});

describe("지수 진행 봉의 거래대금 채우기", () => {
  const day = (on: string, v: number, a?: number): Bar => ({ ...bar(sec("00:00:00", on), [2_500, 2_500, 2_500, 2_500], v), ...(a === undefined ? {} : { a }) });
  const thu = day("2026-11-05", 390_000, 8_000_000_000_000);
  const fri = day("2026-11-06", 400_000, 9_000_000_000_000);
  const today = day("2026-11-09", 1_000, 20_000_000_000);
  const lastBar = (events: SubEvent[]) => events.findLast((event) => event.type === "bar")!.bar;

  test.each([
    ["개장 전 조회의 current가 없으면", page([thu, fri], null)],
    ["개장 전 조회의 current가 전 거래일 봉이면", page([thu], fri)],
  ])("%s 오늘 거래대금이 올 때까지 원래 주기로 묻고 받으면 멈춘다", async (_label, before) => {
    const h = harness("D", kst("08:59:00"), (now) => (now < kst("09:00:00") ? before : now < kst("09:02:00") ? page([thu, fri], null) : page([thu, fri], today)));
    await settle();
    await h.tickEverySecond(kst("10:00:00"), () => 2_510);
    const last = lastBar(h.events);
    expect(last.t).toBe(today.t);
    expect(last.a! / last.v).toBeCloseTo(20_000_000, 0);
    const gaps = h.asked.slice(2).map((at, i) => at - h.asked[i + 1]!);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(PUBLIC_DAY_BAR_POLL_MS);
    expect(h.asked.at(-1)!).toBeLessThanOrEqual(kst("09:02:00") + PUBLIC_DAY_BAR_POLL_MS);
  });

  test("서버가 거래대금을 싣지 않으면 더 묻지 않는다", async () => {
    const bare = [day("2026-11-05", 390_000), day("2026-11-06", 400_000)];
    const h = harness("D", kst("08:59:00"), (now) => (now < kst("09:00:00") ? page(bare, null) : page(bare, day("2026-11-09", 1_000))));
    await settle();
    await h.tickEverySecond(kst("10:00:00"), () => 2_510);
    expect(lastBar(h.events).a).toBeUndefined();
    expect(h.asked.at(-1)!).toBeLessThan(kst("09:01:00"));
  });
});

describe("지수 봉 조회 주기", () => {
  const steady = (nowMs: number) => page([], bar(Math.floor(nowMs / 60_000) * 60, [2_500, 2_500, 2_500, 2_500], 1));

  const CHECK_MS = REST_BAR_LAG_MS + REST_BAR_CLOSE_MS + INDEX_CHECK_SPREAD_MS / 2;

  test.each([
    ["1m", 10, 1],
    ["60m", 120, 60],
  ] as const)("%s: 실시간이 이어지는 %i분 동안 열 때와 봉이 닫힌 뒤에만 한 번씩 조회한다", async (period, minutes, barMinutes) => {
    const startMs = kst("10:00:20");
    const bucketMs = barMinutes * 60_000;
    const h = harness(period, startMs, (nowMs) => {
      const current = (Math.floor(nowMs / bucketMs) * bucketMs) / 1000;
      return page([bar(current - barMinutes * 60, [2_500, 2_500, 2_500, 2_500], 100)], bar(current, [2_500, 2_500, 2_500, 2_500], 1));
    });
    await settle();
    h.push(2_500);
    await h.tickEvery(KIWOOM_SLOWEST_TICK_MS, startMs + minutes * 60_000, () => 2_500);
    const closes = Array.from({ length: minutes / barMinutes }, (_, index) => kst("10:00:00") + (index + 1) * bucketMs);
    expect(h.asked).toEqual([startMs, ...closes.map((at) => at + CHECK_MS)]);
    expect(h.events.filter((event) => event.type === "reload")).toEqual([]);
  });

  test.each([["D", "2026-11-09"], ["W", "2026-11-09"], ["M", "2026-11-01"], ["Q", "2026-10-01"], ["Y", "2026-01-01"]] as const)("%s: 실시간이 이어지는 동안 처음 한 번만 조회한다", async (period, day) => {
    const h = harness(period, kst("10:00:00"), () => page([], bar(sec("00:00:00", day), [2_500, 2_500, 2_500, 2_500], 1)));
    await settle();
    h.push(2_500);
    await h.tickEvery(KIWOOM_SLOWEST_TICK_MS, kst("11:00:00"), () => 2_500);
    expect(h.asked).toEqual([kst("10:00:00")]);
  });

  test("조회 없이 이어지는 일봉에 차트를 하나 더 열면 새로 한 번 조회해 지금 거래량부터 보여 준다", async () => {
    const t = sec("00:00:00");
    const h = harness("D", kst("10:00:00"), (nowMs) => page([], bar(t, [2_500, 2_500, 2_500, 2_500], nowMs < kst("10:30:00") ? 100 : 900)));
    await settle();
    h.push(2_500);
    await h.tickEverySecond(kst("10:30:00"), () => 2_500);
    const second = h.openAnother();
    await settle();
    await h.advanceTo(kst("10:30:01"));
    expect(h.asked).toEqual([kst("10:00:00"), kst("10:30:00")]);
    expect(second).toEqual([{ type: "subscribed", sub: "c2", seq: expect.any(Number), current: bar(t, [2_500, 2_500, 2_500, 2_500], 900) }]);
  });

  test("닫힌 봉의 조회 값이 아직 없으면 나올 때까지 5초마다 다시 조회한다", async () => {
    const t = sec("10:00:00");
    const h = harness("1m", kst("10:00:30"), (nowMs) =>
      nowMs < kst("10:01:24") ? page([], bar(t, [2_500, 2_500, 2_500, 2_500], 1)) : page([bar(t, [2_500, 2_500, 2_500, 2_500], 9)], bar(t + 60, [2_500, 2_500, 2_500, 2_500], 1)));
    await settle();
    h.push(2_500);
    await h.tickEverySecond(kst("10:01:59"), () => 2_500);
    expect(h.asked.slice(1).map((at) => at - kst("10:01:00"))).toEqual([CHECK_MS, CHECK_MS + 5_000, CHECK_MS + 10_000]);
  });

  test.each([["1m", PUBLIC_MINUTE_BAR_POLL_MS], ["D", PUBLIC_DAY_BAR_POLL_MS]] as const)("%s: 실시간이 끊기면 원래 주기의 조회로 봉이 계속 바뀐다", async (period, restMs) => {
    const t = period === "D" ? sec("00:00:00") : sec("10:00:00");
    let close = 2_500;
    const h = harness(period, kst("10:00:00"), () => page([], bar(t, [2_500, 2_600, 2_400, (close += 1)], 1)));
    await settle();
    await h.advanceTo(kst("10:00:01"));
    h.push(2_500);
    h.down();
    await h.advanceTo(kst("10:00:00") + restMs);
    await h.advanceTo(kst("10:00:00") + 2 * restMs - 1);
    expect(h.asked.map((at) => at - kst("10:00:00"))).toEqual([0, restMs]);
    await h.advanceTo(kst("10:00:00") + 2 * restMs);
    expect(h.asked.map((at) => at - kst("10:00:00"))).toEqual([0, restMs, 2 * restMs]);
    await h.advanceTo(kst("10:00:00") + 3 * restMs);
    expect(h.last()).toMatchObject({ type: "bar", bar: { c: 2_504 } });
  });

  test("연결은 살아 있는데 값이 오지 않으면 원래 주기로 돌아간다", async () => {
    const h = harness("1m", kst("10:00:00"), steady);
    await settle();
    h.push(2_500);
    await h.advanceTo(kst("10:01:00"));
    expect(h.asked.map((at) => (at - kst("10:00:00")) / 1_000)).toEqual([0, 25, 30, 35, 40, 45, 50, 55, 60]);
  });

  test("가려졌다 돌아와 실시간이 이어지면 5초 안에 한 번만 조회해 현재 봉을 맞춘다", async () => {
    const official = (nowMs: number) => page([], bar(Math.floor(nowMs / 3_600_000) * 3_600, [2_500, 2_600, 2_400, 2_500], Math.floor(nowMs / 1_000) % 100_000));
    const h = harness("60m", kst("10:00:00"), official);
    await settle();
    h.push(2_500);
    h.hide(true);
    h.down();
    await h.advanceTo(kst("11:20:00"));
    expect(h.asked).toHaveLength(1);
    h.hide(false);
    h.push(2_510);
    await h.tickEverySecond(kst("11:20:05"), () => 2_510);
    expect(h.asked).toHaveLength(2);
    expect(h.last()).toMatchObject({ type: "bar", bar: { t: sec("11:00:00"), o: 2_500, h: 2_600, l: 2_400, c: 2_510 } });
    await h.tickEverySecond(kst("11:59:00"), () => 2_510);
    expect(h.asked).toHaveLength(2);
  });

  test("첫 조회가 5초 넘게 걸려도 그 답으로 봉을 열고 쉬지 않고 다시 조회하지 않는다", async () => {
    const h = harness("1m", kst("10:00:00"), steady, true);
    await h.advanceTo(kst("10:00:08"));
    h.release();
    await settle();
    expect(h.events.map((event) => event.type)).toEqual(["subscribed"]);
    expect(h.asked).toHaveLength(1);
  });

  test("일봉의 실제 거래대금은 조회한 뒤 늘어난 거래량만큼 함께 늘어난다", async () => {
    const h = harness("D", kst("10:00:00"), () => page([], { ...bar(sec("00:00:00"), [2_500, 2_500, 2_500, 2_500], 1_000), a: 5_000_000_000 }));
    await settle();
    await h.tickEverySecond(kst("10:05:00"), () => 2_510);
    const last = h.last() as Extract<SubEvent, { type: "bar" }>;
    expect(h.asked).toHaveLength(1);
    expect(last.bar.v).toBeGreaterThan(1_000);
    expect(last.bar.a! / last.bar.v).toBeCloseTo(5_000_000, 0);
  });

  test("닫으면 실시간 구독과 조회를 모두 멈춘다", async () => {
    const h = harness("1m", kst("10:00:00"), steady);
    await settle();
    h.push(2_500);
    h.stop();
    expect(h.followed()).toBe(false);
    expect(h.timerCount()).toBe(0);
  });
});

describe("조회로만 받는 봉의 끝 알림", () => {
  const t = sec("10:00:00");
  const forming = bar(t, [2_500, 2_500, 2_500, 2_500], 10);
  const closed = bar(t, [2_500, 2_502, 2_500, 2_501], 12);
  const next = bar(t + 60, [2_501, 2_501, 2_501, 2_501], 1);
  const confirmed = (events: SubEvent[]) => events.flatMap((event) => (event.type === "confirmed" ? [[event.bar.c, event.incomplete === true ? "incomplete" : "complete"]] : []));

  const run = async (final: Bar) => {
    let nowMs = kst("10:00:58");
    let timers: (() => void)[] = [];
    const events: SubEvent[] = [];
    let reply = page([], forming);
    const stop = restBarRoute({
      set: (poll) => {
        timers.push(poll);
        return poll;
      },
      clear: () => {},
      hidden: () => false,
      nowMs: () => nowMs,
      getJson: async <T,>() => reply as T,
    }).subscribe(key("1m"), "r1", (event) => events.push(event));
    const poll = async (clock: string, answer: BarsPage) => {
      nowMs = kst(clock);
      reply = answer;
      const due = timers;
      timers = [];
      for (const fire of due) fire();
      await settle();
    };
    await settle();
    await poll("10:01:03", page([closed], next));
    await poll("10:01:08", page([closed], next));
    const early = confirmed(events);
    await poll("10:01:13", page([final], next));
    await poll("10:01:18", page([final], next));
    stop();
    return { early, all: confirmed(events), reloads: events.filter((event) => event.type === "reload") };
  };

  test("끝난 지 13초 전에 받은 닫힌 봉은 incomplete이고 그 뒤 조회로 완전한 값을 한 번 보낸다", async () => {
    const same = await run(closed);
    expect(same.early).toEqual([[2_501, "incomplete"]]);
    expect(same.all).toEqual([[2_501, "incomplete"], [2_501, "complete"]]);
    const changed = await run(bar(t, [2_500, 2_503, 2_500, 2_503], 15));
    expect(changed.all).toEqual([[2_501, "incomplete"], [2_503, "complete"]]);
    expect(changed.reloads).toEqual([]);
  });
});

describe("지수 봉의 끝 알림", () => {
  test("거래 없는 값만 이어져도 봉이 끝난 2초 뒤 incomplete로 확정하고 조회로 마무리한다", async () => {
    const t = sec("10:00:00");
    const official = bar(t, [2_500, 2_500, 2_500, 2_500], 10);
    const h = harness("1m", kst("10:00:30"), (nowMs) => (nowMs < kst("10:01:00") ? page([], official) : page([official], null)));
    await settle();
    h.push(2_500, kst("10:00:30"), 900);
    for (let at = kst("10:00:40"); at <= kst("10:01:30"); at += 10_000) {
      await h.advanceTo(at);
      h.push(2_500, at, 900);
    }
    expect(h.events.flatMap((event) => (event.type === "confirmed" ? [event.incomplete === true] : []))).toEqual([true, false]);
    expect(h.asked).toEqual([kst("10:00:30"), kst("10:01:14.500")]);
  });

  test("봉 도중에 지수 연결이 끊기면 그때까지의 값은 incomplete로 확정하고 조회로 마무리한다", async () => {
    const t = sec("10:00:00");
    const seen = bar(t, [2_500, 2_500, 2_500, 2_500], 10);
    const official = bar(t, [2_500, 2_504, 2_500, 2_504], 15);
    const h = harness("1m", kst("10:00:30"), (nowMs) => (nowMs < kst("10:01:00") ? page([], seen) : page([official], null)));
    await settle();
    h.push(2_500, kst("10:00:30"), 900);
    await h.advanceTo(kst("10:00:35"));
    h.down();
    await h.advanceTo(kst("10:02:00"));
    expect(h.events.flatMap((event) => (event.type === "confirmed" ? [[event.bar.c, event.incomplete === true ? "incomplete" : "complete"]] : []))).toEqual([[2_504, "incomplete"], [2_504, "complete"]]);
  });
});
