import { expect, test } from "vitest";
import { createFeedGapGate, type FeedGapDeps, isRealFeedLoss } from "./feedLoss";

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

function gapRig(start: number, closedToday?: boolean) {
  let now = start;
  const timers = new Set<{ at: number; run: () => void }>();
  const seen: [string, number][] = [];
  const deps: FeedGapDeps = {
    now: () => now,
    closedToday: () => closedToday,
    offline: () => false,
    setTimer: (run, ms) => {
      const timer = { at: now + ms / 1000, run };
      timers.add(timer);
      return timer;
    },
    clearTimer: (handle) => void timers.delete(handle as { at: number; run: () => void }),
  };
  const gate = createFeedGapGate({ open: (sec) => seen.push(["open", sec]), close: (sec) => seen.push(["close", sec]) }, deps);
  const advanceTo = (target: number) => {
    now = target;
    for (const timer of [...timers]) if (timer.at <= now && timers.delete(timer)) timer.run();
  };
  return { gate, seen, timers, advanceTo };
}

const monday = (clock: string) => at("2026-11-09", clock);

test("개장 전 끊김이 개장까지 이어지면 알림이 없어도 개장 시각에 끊김을 연다", () => {
  const r = gapRig(monday("07:59:59"));
  r.gate.lost(monday("07:59:59"));
  r.advanceTo(monday("08:00:00"));
  expect(r.seen).toEqual([["open", monday("08:00:00")]]);
  r.advanceTo(monday("08:02:00"));
  r.gate.restored(monday("08:02:00"));
  expect(r.seen).toEqual([["open", monday("08:00:00")], ["close", monday("08:02:00")]]);
});

test("장 마감 뒤의 끊김이 다음 날 개장까지 이어지면 다음 날 개장 시각에 연다", () => {
  const r = gapRig(monday("21:00:00"));
  r.gate.lost(monday("21:00:00"));
  r.advanceTo(at("2026-11-10", "08:00:00"));
  expect(r.seen).toEqual([["open", at("2026-11-10", "08:00:00")]]);
});

test("개장 전에 다시 구독되면 개장 시각이 와도 끊김을 열지 않는다", () => {
  const r = gapRig(monday("07:50:00"));
  r.gate.lost(monday("07:50:00"));
  r.gate.subscribed();
  r.advanceTo(monday("08:00:00"));
  expect(r.seen).toEqual([]);
  expect(r.timers.size).toBe(0);
});

test("휴장일에는 개장 시각이 지나도 끊김을 열지 않는다", () => {
  const r = gapRig(monday("07:59:59"), true);
  r.gate.lost(monday("07:59:59"));
  r.advanceTo(monday("08:00:00"));
  expect(r.seen).toEqual([]);
});

test("치우면 기다리던 개장 알림도 사라진다", () => {
  const r = gapRig(monday("07:59:59"));
  r.gate.lost(monday("07:59:59"));
  r.gate.dispose();
  expect(r.timers.size).toBe(0);
});
