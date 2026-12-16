import { describe, expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { Period } from "../api/generated/Period";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SeriesKey } from "../api/bars";
import type { SubEvent } from "../feed/marketSocket";
import type { HubEvent, StreamRef } from "../feed/protocol";
import { IndexBarEvents, INDEX_LIVE_POLL_MS, INDEX_LIVE_QUIET_MS, INDEX_REPLACE_MIN_MS, indexBarRoute, type LiveIndexSource } from "./indexBars";
import { PUBLIC_DAY_BAR_POLL_MS, PUBLIC_MINUTE_BAR_POLL_MS, type PollDeps, restBarRoute } from "./restFeeds";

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
  let emit: ((event: HubEvent) => void) | null = null;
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
      emit = handler;
      return () => {
        emit = null;
      };
    },
  };
  const stop = indexBarRoute(live, restBarRoute(deps), deps).subscribe(key(period), "c1", (event) => events.push(event));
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
  const push = (level: number, atMs = nowMs) =>
    emit?.({ type: "frame", stream: INDEX_REF, frame: { kind: "delta", venue: "combined", symbol: KOSPI, seq: 1, epoch: 1, body: { channel: "index", data: { atMs, levelCenti: Math.round(level * 100), changeCenti: 0, cumulativeVolume: 1 } } } as never });
  return {
    asked,
    events,
    stop,
    push,
    advanceTo,
    timerCount: () => timers.length,
    followed: () => emit !== null,
    down: () => emit?.({ type: "link", stream: INDEX_REF, live: false, atMs: nowMs }),
    hide: (next: boolean) => {
      hidden = next;
    },
    holdReplies,
    release: () => release(),
    last: () => events.at(-1),
    tickEverySecond: async (untilMs: number, level: (atMs: number) => number) => {
      while (nowMs + 1_000 <= untilMs) {
        await advanceTo(nowMs + 1_000);
        push(level(nowMs));
      }
    },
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
    expect(h.last()).toMatchObject({ type: "bar", bar: bar(t, [2_500, 2_503.21, 2_498.07, 2_498.07], 70) });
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
      { type: "confirmed", sub: "c1", seq: expect.any(Number), bar: bar(t, [2_500, 2_502, 2_499, 2_502], 70) },
      { type: "bar", sub: "c1", seq: expect.any(Number), bar: bar(end, [2_505, 2_505, 2_505, 2_505], 0) },
    ]);
  });

  test.each([["D", "2026-11-09"], ["W", "2026-11-09"], ["M", "2026-11-01"], ["Q", "2026-10-01"], ["Y", "2026-01-01"]] as const)("%s: 현재 봉의 종가·고가·저가가 실시간 값으로 바뀐다", async (period, day) => {
    const t = sec("00:00:00", day);
    const h = harness(period, kst("10:00:00"), () => page([], bar(t, [2_500, 2_510, 2_490, 2_500], 9_000)));
    await settle();
    await h.advanceTo(kst("10:00:01"));
    h.push(2_511);
    h.push(2_489);
    expect(h.last()).toMatchObject({ type: "bar", bar: bar(t, [2_500, 2_511, 2_489, 2_489], 9_000) });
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
    expect(h.last()).toMatchObject({ bar: bar(sec("00:00:00", "2026-11-10"), [2_521, 2_521, 2_521, 2_521], 0) });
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
    await h.advanceTo(kst("10:00:35"));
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
    await h.advanceTo(kst("10:00:35"));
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
    await h.advanceTo(kst("10:01:05"));
    expect(h.asked.length).toBeGreaterThan(1);
    expect(h.events).toHaveLength(before);
  });

  test("첫 조회 전에 온 실시간 값은 봉을 열 때 함께 반영한다", async () => {
    const h = harness("1m", kst("10:01:01"), () => page([], bar(t, [2_500, 2_501, 2_499, 2_500], 70)));
    h.push(2_510);
    await settle();
    expect(h.events.map((event) => event.type)).toEqual(["subscribed", "confirmed", "bar"]);
    expect(h.last()).toMatchObject({ bar: bar(t + 60, [2_510, 2_510, 2_510, 2_510], 0) });
  });

  test("장이 끝난 뒤 받은 옛 값이나 정규장 밖의 값은 새 봉을 만들지 않는다", async () => {
    const closed = bar(sec("15:30:00"), [2_500, 2_500, 2_500, 2_500], 10);
    const h = harness("1m", kst("15:33:00"), () => page([closed], null));
    await settle();
    h.push(2_501, kst("15:30:20"));
    h.push(2_501, kst("15:32:59"));
    expect(h.events).toEqual([{ type: "subscribed", sub: "c1", seq: expect.any(Number), current: null }]);
  });

  test("실시간이 한 구간 넘게 비면 봉을 다시 받게 한다", async () => {
    const h = harness("1m", kst("10:00:30"), () => page([], bar(t, [2_500, 2_501, 2_499, 2_500], 70)));
    await settle();
    h.push(2_500, kst("10:00:31"));
    const before = h.events.length;
    h.push(2_510, kst("10:03:00"));
    expect(h.events.slice(before)).toMatchObject([{ type: "reload", reason: "gap_filled", from: t }, { type: "bar", bar: { t: t + 180 } }]);
  });

  test("구간이 바뀌자마자 빈 구간을 다시 받으면 빠졌을 수 있는 앞 봉을 나중에 한 번 더 받게 한다", () => {
    const bars = (clock: string) => {
      const opened = new IndexBarEvents("c1", key("1m"), () => {});
      opened.page(page([], bar(t, [2_500, 2_501, 2_499, 2_500], 70)), kst("10:00:30"));
      opened.tick({ atMs: kst(clock), level: 2_510 });
      return opened;
    };
    expect(bars("10:03:01").needsReplace).toBe(true);
    expect(bars("10:03:20").needsReplace).toBe(false);
  });

  test("봉을 다시 받게 한 뒤 방금 닫힌 봉을 다시 확정해 차트에서 빠지지 않게 한다", () => {
    const events: SubEvent[] = [];
    const bars = new IndexBarEvents("c1", key("1m"), (event) => events.push(event));
    bars.page(page([], bar(t, [2_500, 2_501, 2_499, 2_500], 70)), kst("10:00:30"));
    bars.tick({ atMs: kst("10:01:00"), level: 2_505 });
    bars.page(page([bar(t, [2_500, 2_506, 2_499, 2_504], 90)], bar(t + 60, [2_505, 2_505, 2_505, 2_505], 5)), kst("10:01:30"));
    expect(bars.needsReplace).toBe(true);
    bars.tick({ atMs: kst("10:02:00"), level: 2_510 });
    const before = events.length;
    bars.replace();
    expect(events.slice(before)).toMatchObject([
      { type: "reload", reason: "replaced", from: t },
      { type: "confirmed", bar: { t: t + 60 } },
      { type: "bar", bar: { t: t + 120 } },
    ]);
  });

  test("실시간으로 확정한 봉이 조회 값과 다르면 조회 한 번을 대신해 교체를 알리고 지금 봉을 이어 보낸다", async () => {
    const official = (startSec: number): Bar => bar(startSec, [2_500, 2_501, 2_499, 2_500], 100);
    const h = harness("1m", kst("10:00:10"), (nowMs) => {
      const current = Math.floor(nowMs / 60_000) * 60;
      return page([official(current - 120), official(current - 60)], { ...official(current), v: 40 });
    });
    await settle();
    h.push(2_500);
    await h.tickEverySecond(kst("10:10:10"), () => 2_500);
    const reloads = h.events.flatMap((event, index) => (event.type === "reload" ? [{ event, next: h.events[index + 1] }] : []));
    expect(reloads.length).toBeGreaterThan(0);
    expect(reloads.length).toBeLessThanOrEqual(Math.ceil((10 * 60_000) / INDEX_REPLACE_MIN_MS) + 1);
    for (const { event, next } of reloads) {
      expect(event).toMatchObject({ type: "reload", reason: "replaced" });
      expect(["confirmed", "bar"]).toContain(next?.type);
    }
  });
});

describe("지수 봉 조회 주기", () => {
  const steady = (nowMs: number) => page([], bar(Math.floor(nowMs / 60_000) * 60, [2_500, 2_500, 2_500, 2_500], 1));

  test("실시간이 이어지는 동안 조회와 교체 알림을 합쳐도 30초에 한 번을 넘지 않는다", async () => {
    const startMs = kst("10:00:10");
    const h = harness("1m", startMs, (nowMs) => {
      const current = Math.floor(nowMs / 60_000) * 60;
      return page([bar(current - 60, [2_500, 2_500, 2_500, 2_500], 100)], bar(current, [2_500, 2_500, 2_500, 2_500], 1));
    });
    await settle();
    h.push(2_500);
    const requests = [...h.asked];
    let seen = h.events.length;
    for (let second = 1; second <= 900; second++) {
      const askedBefore = h.asked.length;
      await h.tickEverySecond(startMs + second * 1_000, () => 2_500);
      requests.push(...h.asked.slice(askedBefore));
      for (const event of h.events.slice(seen)) if (event.type === "reload") requests.push(startMs + second * 1_000);
      seen = h.events.length;
    }
    const gaps = requests.slice(1).map((at, index) => at - requests[index]!);
    expect(requests.length).toBeGreaterThan(20);
    expect(h.events.some((event) => event.type === "reload")).toBe(true);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(INDEX_LIVE_POLL_MS);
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
    expect(INDEX_LIVE_QUIET_MS).toBeLessThan(INDEX_LIVE_POLL_MS);
    expect(h.asked.map((at) => (at - kst("10:00:00")) / 1_000)).toEqual([0, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60]);
  });

  test("가려졌다 돌아와 실시간이 이어지면 5초 안에 한 번 조회해 현재 봉을 맞추고 그 뒤 30초 주기로 바꾼다", async () => {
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
    const resumedAt = h.asked[1]!;
    await h.tickEverySecond(resumedAt + 2 * INDEX_LIVE_POLL_MS + 1_000, () => 2_510);
    expect(h.asked.slice(1).map((at) => at - resumedAt)).toEqual([0, INDEX_LIVE_POLL_MS, 2 * INDEX_LIVE_POLL_MS]);
  });

  test("첫 조회가 5초 넘게 걸려도 그 답으로 봉을 열고 쉬지 않고 다시 조회하지 않는다", async () => {
    const h = harness("1m", kst("10:00:00"), steady, true);
    await h.advanceTo(kst("10:00:08"));
    h.release();
    await settle();
    expect(h.events.map((event) => event.type)).toEqual(["subscribed"]);
    expect(h.asked).toHaveLength(1);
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
