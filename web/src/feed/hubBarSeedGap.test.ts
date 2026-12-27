import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { MinuteBar } from "../api/generated/contract/MinuteBar";
import { BarFeed, displayBars, type History } from "../chart/barFeed";
import type { HubFeed } from "./client";
import { hubBarRoute } from "./hubRoutes";
import type { HubEvent, StreamRef } from "./protocol";

const kst = (time: string): number => Date.parse(`2026-11-06T${time}+09:00`);
const sec = (time: string): number => kst(time) / 1000;
const minute = (time: string, close: number): MinuteBar => ({ startMs: kst(time), open: close, high: close, low: close, close, volume: 1 });
const bar = (time: string, c: number, v = 1): Bar => ({ t: sec(time), o: c, h: c, l: c, c, v });
const page = (bars: Bar[], current: Bar | null): BarsPage => ({ symbol: "005930", venue: "combined", period: "1m", bars, current, nextBefore: null, seq: null });

const BEFORE = bar("08:59:00", 100);
const OFFICIAL = bar("09:00:00", 110, 5);
const NEXT = bar("09:01:00", 120);

const afterTrade = {
  "앞 봉을 닫은 조회": () => page([BEFORE, OFFICIAL], NEXT),
  "앞 봉이 아직 현재 봉인 조회": () => page([BEFORE], bar("09:00:00", 108, 4)),
  "앞 봉이 아직 없는 조회": () => page([BEFORE], null),
};

describe("씨앗이 오기 전에 다음 봉이 거래되면", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test.each(Object.entries(afterTrade))("기다리던 봉을 버리지 않고 %s에서도 조회 대조를 거쳐 한 번 완전하게 받는다", async (_name, refetched) => {
    vi.setSystemTime(kst("09:00:57"));
    let emit: (event: HubEvent) => void = () => {};
    const ref: StreamRef = { channel: "bars", venue: "combined", symbol: "005930" };
    const hub = {
      subscribe: (_ref: StreamRef, handler: (event: HubEvent) => void) => {
        emit = handler;
        return () => {};
      },
    } as unknown as HubFeed;
    const route = hubBarRoute(
      hub,
      async () => null,
      () => Date.now(),
      async (query) => {
        if (query.limit === 1) {
          await new Promise((resolve) => setTimeout(resolve, 3_300));
          return page([BEFORE], null);
        }
        return page([BEFORE, OFFICIAL], null);
      },
    );
    const closed: Bar[] = [];
    let shown: History | null = null;
    const keep = (history: History) => {
      shown = history;
    };
    const chart = new BarFeed(
      async () => (Date.now() < kst("09:01:00") ? page([BEFORE], bar("09:00:00", 105)) : Date.now() < kst("09:01:05") ? refetched() : page([BEFORE, OFFICIAL], NEXT)),
      { reset: keep, prepended: keep, live: keep, confirmed: keep, closed: (_history, closedBar) => closed.push(closedBar), failed: () => {}, olderFailed: () => {}, subError: () => {} },
      { subscribe: (key, listener) => route.subscribe(key, "s1", listener) },
    );
    chart.open({ symbol: "005930", venue: "combined", period: "1m" });
    const push = (kind: "snapshot" | "delta", bars: MinuteBar[]) =>
      emit({ type: "frame", stream: ref, frame: { kind, venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: kst("09:00:57"), bars } } } });
    push("snapshot", [minute("09:00:00", 105)]);
    await vi.advanceTimersByTimeAsync(kst("09:01:00.200") - Date.now());
    push("delta", [minute("09:01:00", 120)]);
    await vi.advanceTimersByTimeAsync(kst("09:01:40") - Date.now());
    expect(closed).toEqual([OFFICIAL]);
    expect(displayBars(shown!)).toEqual([BEFORE, OFFICIAL, NEXT]);
    chart.dispose();
  });
});
