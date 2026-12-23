import { beforeEach, describe, expect, test } from "vitest";
import type { HubFeed } from "./client";
import type { HubEvent, StreamRef, SubscribeOptions } from "./protocol";
import { useRelayLimitsStore } from "../stores/relayLimits";
import { reportRelayLimits } from "./relayLimitReporting";

const TRADES: StreamRef = { channel: "trades", venue: "combined", symbol: "005930" };
const BOOK: StreamRef = { channel: "book", venue: "combined", symbol: "005930" };
const QUOTE: StreamRef = { channel: "quote", venue: "combined", symbol: "005930" };
const INDEX: StreamRef = { channel: "index", venue: "combined", symbol: "IDX:001" };

function fakeFeed() {
  const handlers: { ref: StreamRef; handler: (event: HubEvent) => void; options: SubscribeOptions | undefined; stopped: boolean }[] = [];
  let batchCalls = 0;
  const feed: Pick<HubFeed, "subscribe" | "batch"> = {
    subscribe: (ref, handler, options) => {
      const entry = { ref, handler, options, stopped: false };
      handlers.push(entry);
      return () => {
        entry.stopped = true;
      };
    },
    batch: (run) => {
      batchCalls++;
      run();
    },
  };
  return { feed, handlers, batchCalls: () => batchCalls };
}

const reasons = () => useRelayLimitsStore.getState().reasons;

beforeEach(() => useRelayLimitsStore.setState({ reasons: {} }));

describe("허브 거절을 종목별 실시간 제한으로 기록한다", () => {
  test("예상체결가 채널의 거절과 구독은 제한 기록을 만들지도 지우지도 않는다", () => {
    const { feed, handlers } = fakeFeed();
    const reported = reportRelayLimits(feed);
    const expected: StreamRef = { channel: "expected", venue: "combined", symbol: "005930" };
    reported.subscribe(expected, () => {});
    handlers[0]!.handler({ type: "rejected", stream: expected, reason: "subscription_limit" });
    expect(reasons()).toEqual({});
    reported.subscribe(QUOTE, () => {});
    handlers[1]!.handler({ type: "rejected", stream: QUOTE, reason: "not_collected" });
    handlers[0]!.handler({ type: "subscribed", stream: expected });
    expect(reasons()).toEqual({ "005930": "not_collected" });
  });

  test("not_collected와 subscription_limit 거절은 이유와 함께 남고 subscribed가 오면 지운다", () => {
    const { feed, handlers } = fakeFeed();
    const seen: HubEvent[] = [];
    reportRelayLimits(feed).subscribe(TRADES, (event) => seen.push(event));
    handlers[0]!.handler({ type: "rejected", stream: TRADES, reason: "not_collected" });
    expect(reasons()).toEqual({ "005930": "not_collected" });
    handlers[0]!.handler({ type: "rejected", stream: TRADES, reason: "subscription_limit" });
    expect(reasons()).toEqual({ "005930": "over_quota" });
    handlers[0]!.handler({ type: "subscribed", stream: TRADES });
    expect(reasons()).toEqual({});
    expect(seen.map((event) => event.type)).toEqual(["rejected", "rejected", "subscribed"]);
  });

  test("제한이 아닌 거절과 주식 채널이 아닌 구독은 기록하지 않는다", () => {
    const { feed, handlers } = fakeFeed();
    const reported = reportRelayLimits(feed);
    reported.subscribe(TRADES, () => {});
    reported.subscribe(INDEX, () => {});
    handlers[0]!.handler({ type: "rejected", stream: TRADES, reason: "unsupported_stream" });
    handlers[1]!.handler({ type: "rejected", stream: INDEX, reason: "not_collected" });
    expect(reasons()).toEqual({});
  });

  test("같은 종목을 붙든 구독이 모두 끝나야 기록을 지운다", () => {
    const { feed, handlers } = fakeFeed();
    const reported = reportRelayLimits(feed);
    const stopTrades = reported.subscribe(TRADES, () => {});
    const stopBook = reported.subscribe(BOOK, () => {});
    handlers[0]!.handler({ type: "rejected", stream: TRADES, reason: "not_collected" });
    stopTrades();
    expect(handlers[0]!.stopped).toBe(true);
    expect(reasons()).toEqual({ "005930": "not_collected" });
    stopBook();
    expect(reasons()).toEqual({});
  });

  test("quote 채널의 not_collected·subscription_limit 거절도 기록하고 구독 성공·해제 시 지운다", () => {
    const { feed, handlers } = fakeFeed();
    const stop = reportRelayLimits(feed).subscribe(QUOTE, () => {});
    handlers[0]!.handler({ type: "rejected", stream: QUOTE, reason: "not_collected" });
    expect(reasons()).toEqual({ "005930": "not_collected" });
    handlers[0]!.handler({ type: "subscribed", stream: QUOTE });
    expect(reasons()).toEqual({});
    handlers[0]!.handler({ type: "rejected", stream: QUOTE, reason: "subscription_limit" });
    expect(reasons()).toEqual({ "005930": "over_quota" });
    stop();
    expect(reasons()).toEqual({});
  });

  test("같은 피드는 같은 보고 래퍼를 돌려준다", () => {
    const { feed } = fakeFeed();
    expect(reportRelayLimits(feed)).toBe(reportRelayLimits(feed));
  });

  test("subscribe 옵션의 tier와 batch를 원본 피드로 그대로 전달한다", () => {
    const { feed, handlers, batchCalls } = fakeFeed();
    const reported = reportRelayLimits(feed);
    reported.batch?.(() => {
      reported.subscribe(QUOTE, () => {}, { tier: "heatmap" });
      reported.subscribe(INDEX, () => {}, { tier: "watch" });
    });
    expect(batchCalls()).toBe(1);
    expect(handlers[0]!.options).toEqual({ tier: "heatmap" });
    expect(handlers[1]!.options).toEqual({ tier: "watch" });
  });
});
