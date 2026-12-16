// @vitest-environment happy-dom
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { QuoteState } from "../api/generated/contract/QuoteState";
import type { Venue } from "../api/generated/Venue";
import type { HubEvent, StreamRef } from "../feed/protocol";
import type { DirectEngine } from "../feed/router";
import { SeatWants } from "../feed/seats";
import { renderWithProviders, stubFetch } from "../test/domHarness";
import { liveDays, useDaySummary } from "./daySummary";
import { dayQuoteSource } from "./realtime";

const START = Date.parse("2026-11-09T10:00:00+09:00");
const FIVE_MINUTES = 300;

const quoteAt = (second: number): QuoteState => ({ atMs: START + second * 1000, price: 70_000 + second, previousClose: 69_000, open: 69_500, high: 70_000 + second, low: 69_400, volume: 1_000 + second, tradedWon: 5_000_000 + second });

function Shown({ code, venue }: { readonly code: string; readonly venue: Venue }) {
  const summary = useDaySummary(code, venue, true);
  return <output>{summary ? [summary.price, summary.open, summary.high, summary.low, summary.volume, summary.tradeValueWon].join("|") : "없음"}</output>;
}

const feed = () => {
  const handlers = new Map<(event: HubEvent) => void, StreamRef>();
  return {
    subscribe: (ref: StreamRef, handler: (event: HubEvent) => void) => {
      handlers.set(handler, ref);
      return () => void handlers.delete(handler);
    },
    emit: (event: (ref: StreamRef) => HubEvent) => act(() => {
      for (const [handler, ref] of [...handlers]) handler(event(ref));
    }),
  };
};
const subscribed = (stream: StreamRef): HubEvent => ({ type: "subscribed", stream });
const frame = (data: QuoteState) => (stream: StreamRef): HubEvent => ({ type: "frame", stream, frame: { kind: "delta", venue: "combined", symbol: 0, sequence: 1, body: { channel: "quote", data } } });
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const engineOf = (direct: ReturnType<typeof feed>): DirectEngine => ({
  feed: direct,
  presence: { direct: () => true, subscribe: () => () => {} },
  wants: new SeatWants(() => {}, { setTimer: () => 0, clearTimer: () => {} }),
});

let asked: string[] = [];
let opened = 100_000;
const freshCode = (): string => String((opened += 1));

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  asked = [];
  stubFetch((call) => {
    if (!call.pathname.endsWith("/day-summary")) return undefined;
    const venue = call.url.searchParams.get("venue");
    asked.push(venue ?? "");
    return { body: { symbol: call.pathname.split("/")[3], venue, price: 60_000, previousClose: 69_000, open: 61_000, high: 62_000, low: 59_000, volume: 10, tradeValueWon: 600_000, t: START / 1000 - 60 } };
  });
});

afterEach(() => {
  cleanup();
  liveDays.route(null);
  vi.useRealTimers();
});

test.each(["직결", "허브"] as const)("%s 시세가 이어지는 5분 동안 통합 당일 요약은 바로 바뀌고 조회는 처음 한 번뿐이다", async (path) => {
  const source = feed();
  liveDays.route(path === "직결" ? dayQuoteSource(null, engineOf(source)) : dayQuoteSource(source, null));
  renderWithProviders(<Shown code={freshCode()} venue="combined" />, { withToast: false });
  source.emit(subscribed);
  await advance(0);
  expect(screen.getByRole("status").textContent).toBe("60000|61000|62000|59000|10|600000");
  for (let second = 1; second <= FIVE_MINUTES; second += 1) {
    source.emit(frame(quoteAt(second)));
    expect(screen.getByRole("status").textContent).toBe(`${70_000 + second}|69500|${70_000 + second}|69400|${1_000 + second}|${5_000_000 + second}`);
    await advance(1_000);
  }
  expect(asked).toEqual(["combined"]);
});

test.each([
  ["끊기면", (stream: StreamRef): HubEvent => ({ type: "link", stream, live: false, atMs: START })],
  ["거절되면", (stream: StreamRef): HubEvent => ({ type: "rejected", stream, reason: "not_collected" })],
])("실시간이 %s 5초 조회로 돌아간다", async (_label, lost) => {
  const hub = feed();
  liveDays.route(hub);
  renderWithProviders(<Shown code={freshCode()} venue="combined" />, { withToast: false });
  hub.emit(subscribed);
  hub.emit(frame(quoteAt(1)));
  await advance(20_000);
  expect(asked).toHaveLength(1);
  hub.emit(lost);
  await advance(15_000);
  expect(asked).toHaveLength(4);
});

test.each([
  ["KRX 보기", "krx", true],
  ["NXT 보기", "nxt", true],
  ["로컬 모드의 통합 보기", "combined", false],
] as const)("%s는 5초마다 조회한다", async (_label, venue, routed) => {
  const hub = feed();
  liveDays.route(routed ? hub : null);
  renderWithProviders(<Shown code={freshCode()} venue={venue} />, { withToast: false });
  hub.emit(subscribed);
  await advance(0);
  await advance(20_000);
  expect(asked).toEqual(Array(5).fill(venue));
});
