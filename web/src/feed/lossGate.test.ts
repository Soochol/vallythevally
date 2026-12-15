import { expect, test } from "vitest";
import type { WhaleSocketEvent } from "./marketSocket";
import { createFeedLossGate, createWhaleLossGate, type FeedGapCause, type FeedLossDeps, isRealFeedLoss, recordFeedGap, type ScreenFeedEvent } from "./lossGate";

const at = (day: string, clock: string) => Date.parse(`${day}T${clock}+09:00`) / 1000;
const judge = (nowSec: number, extra: { closedToday?: boolean; offline?: boolean } = {}) => ({ nowSec, closedToday: extra.closedToday, offline: extra.offline ?? false });

test.each([
  ["07:59:59", false],
  ["08:00:00", true],
  ["15:45:00", true],
  ["19:59:59", true],
  ["20:00:00", false],
  ["21:29:16", false],
])("평일 %s의 끊김 판정은 %s다", (clock, real) => {
  expect(isRealFeedLoss(judge(at("2026-11-09", clock)))).toBe(real);
});

test("휴장일과 주말의 장중 시각은 끊김으로 보지 않는다", () => {
  expect(isRealFeedLoss(judge(at("2026-11-09", "10:00:00"), { closedToday: true }))).toBe(false);
  expect(isRealFeedLoss(judge(at("2026-11-08", "10:00:00")))).toBe(false);
});

test("장 밖이라도 동시 연결 상한과 브라우저 오프라인은 끊김이다", () => {
  expect(isRealFeedLoss(judge(at("2026-11-09", "21:00:00")), "connection_limit")).toBe(true);
  expect(isRealFeedLoss(judge(at("2026-11-09", "21:00:00"), { offline: true }))).toBe(true);
});

function clockRig(start: number, closedToday?: boolean) {
  let now = start;
  let offline = false;
  const timers = new Set<{ at: number; run: () => void }>();
  const watchers = new Set<() => void>();
  const deps: FeedLossDeps = {
    now: () => now,
    closedToday: () => closedToday,
    offline: () => offline,
    setTimer: (run, ms) => {
      const timer = { at: now + ms / 1000, run };
      timers.add(timer);
      return timer;
    },
    clearTimer: (handle) => void timers.delete(handle as { at: number; run: () => void }),
    watch: (changed) => {
      watchers.add(changed);
      return () => void watchers.delete(changed);
    },
  };
  const advanceTo = (target: number) => {
    now = target;
    for (const timer of [...timers]) if (timer.at <= now && timers.delete(timer)) timer.run();
  };
  const goOffline = (value: boolean) => {
    offline = value;
    for (const changed of [...watchers]) changed();
  };
  return { deps, timers, watchers, advanceTo, goOffline };
}

function gateRig(start: number, closedToday?: boolean) {
  const clock = clockRig(start, closedToday);
  const events: ScreenFeedEvent[] = [];
  const marks: (readonly ["open", number, FeedGapCause] | readonly ["close", number])[] = [];
  const gate = createFeedLossGate(
    "s1",
    (event) => {
      events.push(event);
      recordFeedGap(event, {
        open: (sec, cause) => marks.push(["open", sec, cause]),
        close: (sec) => marks.push(["close", sec]),
      });
    },
    clock.deps,
  );
  const lost = (sec: number, reason?: "connection_limit", cause?: FeedGapCause) =>
    gate.receive({
      type: "feed_link",
      sub: "s1",
      live: false,
      at: sec,
      ...(reason !== undefined ? { reason } : {}),
      ...(cause !== undefined ? { cause } : {}),
    });
  const restored = (sec: number) => gate.receive({ type: "feed_link", sub: "s1", live: true, at: sec });
  const subscribed = () => gate.receive({ type: "feed_subscribed", sub: "s1", kind: "trades" });
  const links = () => events.flatMap((event) => (event.type === "feed_link" ? [event.link] : []));
  return { ...clock, gate, events, marks, links, lost, restored, subscribed };
}

const monday = (clock: string) => at("2026-11-09", clock);

test("장 밖 끊김은 quiet로 전하고 끊김 줄을 만들지 않는다", () => {
  const r = gateRig(monday("21:00:00"));
  r.lost(monday("21:00:00"));
  expect(r.links()).toEqual(["quiet"]);
  r.restored(monday("21:00:01"));
  expect(r.marks).toEqual([["close", monday("21:00:01")]]);
});

test.each([
  ["21:00:00", false, [["close", monday("21:00:00")]]],
  ["10:00:00", true, [["open", monday("10:00:00"), "snapshot_resync"], ["close", monday("10:00:00")]]],
] as const)("%s의 resync는 놓침 %s로 전한다", (clock, missed, marks) => {
  const r = gateRig(monday(clock));
  r.gate.receive({ type: "resync" });
  expect(r.events).toEqual([{ type: "resync", at: monday(clock), missed, cause: "snapshot_resync" }]);
  expect(r.marks).toEqual(marks);
});

test("개장 전 끊김이 개장까지 이어지면 알림이 없어도 개장 시각에 lost로 바뀐다", () => {
  const r = gateRig(monday("07:59:59"));
  r.lost(monday("07:59:59"));
  r.advanceTo(monday("08:00:00"));
  expect(r.links()).toEqual(["quiet", "lost"]);
  expect(r.marks).toEqual([["open", monday("08:00:00"), "source_interrupted"]]);
  r.advanceTo(monday("08:02:00"));
  r.restored(monday("08:02:00"));
  expect(r.marks).toEqual([["open", monday("08:00:00"), "source_interrupted"], ["close", monday("08:02:00")]]);
});

test.each(["socket_close", "source_interrupted"] as const)("개장 전 %s 끊김이 개장을 넘기면 원래 원인을 유지한 채 lost로 전환한다", (cause) => {
  const r = gateRig(monday("07:59:59"));
  r.lost(monday("07:59:59"), undefined, cause);
  r.advanceTo(monday("08:00:00"));
  expect(r.events).toEqual([
    { type: "feed_link", sub: "s1", link: "quiet", at: monday("07:59:59"), cause },
    { type: "feed_link", sub: "s1", link: "lost", at: monday("08:00:00"), cause },
  ]);
  expect(r.marks).toEqual([["open", monday("08:00:00"), cause]]);
});

test("장중 끊김이 마감을 넘기면 quiet로 바뀌고 끊김 줄은 그대로 둔다", () => {
  const r = gateRig(monday("19:59:30"));
  r.lost(monday("19:59:30"));
  r.advanceTo(monday("20:00:00"));
  expect(r.links()).toEqual(["lost", "quiet"]);
  expect(r.marks).toEqual([["open", monday("19:59:30"), "source_interrupted"]]);
});

test("장 마감 뒤의 끊김이 다음 날 개장까지 이어지면 다음 날 개장 시각에 연다", () => {
  const r = gateRig(monday("21:00:00"));
  r.lost(monday("21:00:00"));
  r.advanceTo(at("2026-11-10", "08:00:00"));
  expect(r.marks).toEqual([["open", at("2026-11-10", "08:00:00"), "source_interrupted"]]);
});

test("장 밖 끊김 중에 브라우저가 오프라인이 되면 lost로, 돌아오면 quiet로 바뀐다", () => {
  const r = gateRig(monday("21:00:00"));
  r.lost(monday("21:00:00"));
  r.goOffline(true);
  r.goOffline(false);
  expect(r.links()).toEqual(["quiet", "lost", "quiet"]);
});

test("장 밖 동시 연결 상한은 lost다", () => {
  const r = gateRig(monday("21:00:00"));
  r.lost(monday("21:00:00"), "connection_limit", "socket_close");
  expect(r.events).toEqual([{ type: "feed_link", sub: "s1", link: "lost", at: monday("21:00:00"), reason: "connection_limit", cause: "socket_close" }]);
});

test("개장을 넘긴 quiet 끊김 뒤에 시세가 오면 개장 시각부터의 끊김을 닫고 시세를 전한다", () => {
  const r = gateRig(monday("07:59:00"));
  r.lost(monday("07:59:00"));
  r.timers.clear();
  r.advanceTo(monday("08:02:00"));
  r.gate.receive({ type: "feed_trades", sub: "s1", seq: 1, trades: [] });
  expect(r.marks).toEqual([["open", monday("08:00:00"), "source_interrupted"], ["close", monday("08:02:00")]]);
  expect(r.events.at(-1)?.type).toBe("feed_trades");
});

test("개장 전에 다시 구독되면 개장 시각이 와도 끊김을 열지 않는다", () => {
  const r = gateRig(monday("07:50:00"));
  r.lost(monday("07:50:00"));
  r.subscribed();
  r.advanceTo(monday("08:00:00"));
  expect(r.marks).toEqual([]);
  expect(r.timers.size).toBe(0);
  expect(r.watchers.size).toBe(0);
});

test("휴장일에는 개장 시각이 지나도 끊김을 열지 않는다", () => {
  const r = gateRig(monday("07:59:59"), true);
  r.lost(monday("07:59:59"));
  r.advanceTo(monday("08:00:00"));
  expect(r.marks).toEqual([]);
});

test("치우면 기다리던 판정도 사라진다", () => {
  const r = gateRig(monday("07:59:59"));
  r.lost(monday("07:59:59"));
  r.gate.dispose();
  expect(r.timers.size).toBe(0);
  expect(r.watchers.size).toBe(0);
});

test("고래 수집 중단은 장 밖에는 quiet고 개장하면 다시 알린다", () => {
  const clock = clockRig(monday("07:59:59"));
  const events: WhaleSocketEvent[] = [];
  const gate = createWhaleLossGate((event) => events.push(event), clock.deps);
  gate.receive({ type: "whale_unavailable", reason: "interrupted" });
  clock.advanceTo(monday("08:00:00"));
  gate.receive({ type: "whale_restored" });
  expect(events).toEqual([
    { type: "whale_unavailable", reason: "interrupted", quiet: true },
    { type: "whale_unavailable", reason: "interrupted", quiet: false },
    { type: "whale_restored" },
  ]);
  expect(clock.timers.size).toBe(0);
});
