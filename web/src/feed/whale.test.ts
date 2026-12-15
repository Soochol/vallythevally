import { describe, expect, test } from "vitest";
import type { AccountStatus } from "../api/accountTypes";
import type { WhaleRow } from "../api/generated/contract/WhaleRow";
import type { WhaleSummaryRow } from "../api/generated/contract/WhaleSummaryRow";
import { MarketSocket, type WhaleSocketEvent } from "./marketSocket";
import { bindPublicWhaleRoute } from "../stores/realtime";
import { WhaleBook } from "../stores/whaleBook";
import type { HubFeed } from "./client";
import { createConnectedFeedHarness } from "./feedTestHarness";
import { WHALE_STREAM_SYMBOL } from "./frame";
import { type HubEvent, RECONNECT_DELAYS_MS, type StreamRef } from "./protocol";
import {
  WHALE_MAX_EVENTS,
  hubWhaleRoute,
  legacyWhaleEvent,
  legacyWhaleSummary,
  mergeWhaleFrame,
} from "./whale";
import { browserFeedLossDeps, type FeedLossDeps } from "./lossGate";

const inSession: FeedLossDeps = { ...browserFeedLossDeps, now: () => Date.parse("2026-11-09T10:00:00+09:00") / 1000 };

function fakeFeed() {
  const subs: { ref: StreamRef; handler: (event: HubEvent) => void; live: boolean }[] = [];
  const feed: Pick<HubFeed, "subscribe"> = {
    subscribe: (ref: StreamRef, handler: (event: HubEvent) => void) => {
      const sub = { ref, handler, live: true };
      subs.push(sub);
      return () => {
        sub.live = false;
      };
    },
  };
  return { feed, subs };
}

const whaleRow = (overrides: Partial<WhaleRow> = {}): WhaleRow => ({
  id: 1,
  at: 1_795_000_100,
  code: "005930",
  side: "buy",
  price: 75_000,
  quantity: 2_000,
  amountWon: 150_000_000,
  ...overrides,
});

const summaryRow = (overrides: Partial<WhaleSummaryRow> = {}): WhaleSummaryRow => ({
  code: "005930",
  buyCount: 1,
  sellCount: 0,
  buyWon: 150_000_000,
  sellWon: 0,
  maxBuyWon: 150_000_000,
  maxSellWon: 0,
  lastPrice: 75_000,
  lastAt: 1_795_000_100,
  tiers: [],
  ...overrides,
});

describe("허브 고래 경로", () => {
  test("계약 고래 행·요약을 웹 소켓 이벤트 모양으로 바꾸고 순매수를 계산한다", () => {
    expect(legacyWhaleEvent(whaleRow())).toEqual({
      id: 1,
      at: 1_795_000_100,
      symbol: "005930",
      side: "buy",
      price: 75_000,
      quantity: 2_000,
      amountWon: 150_000_000,
    });
    expect(legacyWhaleSummary(summaryRow({ buyWon: 300_000_000, sellWon: 120_000_000, sellCount: 1, maxSellWon: 120_000_000 }))).toEqual({
      symbol: "005930",
      buyCount: 1,
      sellCount: 1,
      buyWon: 300_000_000,
      sellWon: 120_000_000,
      netWon: 180_000_000,
      maxBuyWon: 150_000_000,
      maxSellWon: 120_000_000,
      lastPrice: 75_000,
      lastAt: 1_795_000_100,
      tiers: [],
    });
  });

  test("mergeWhaleFrame은 뒤섞인 이벤트를 (at desc, id desc)로 병합하고 계층 상한을 유지하면서 요약 전체를 보존한다", () => {
    const earlyLarge = Array.from({ length: 40 }, (_, i) => whaleRow({ id: i + 1, at: 1_795_000_000 + i, code: "005930", amountWon: 200_000_000 }));
    const initial = mergeWhaleFrame(null, {
      reset: true,
      watchedCount: 2_650,
      events: earlyLarge,
      summaries: [summaryRow({ code: "005930", buyCount: 40, buyWon: 40 * 200_000_000 })],
    });
    const newerSmall = Array.from({ length: 2_050 }, (_, i) => whaleRow({ id: 100 + i, at: 1_795_001_000 + i, code: "000660", side: "sell", amountWon: 30_000_000 }));
    const merged = mergeWhaleFrame(initial, {
      reset: false,
      watchedCount: 2_650,
      events: newerSmall,
      summaries: [summaryRow({ code: "000660", buyCount: 0, sellCount: 2_050, buyWon: 0, sellWon: 2_050 * 30_000_000 })],
    });

    expect(merged.reset).toBe(true);
    expect(merged.events).toHaveLength(WHALE_MAX_EVENTS);
    expect(merged.events[0]!.id).toBe(2_149);
    expect(merged.events.filter((row) => row.amountWon >= 100_000_000)).toHaveLength(40);
    expect(merged.summaries).toHaveLength(2);
  });

  test("WHALE:ALL 통합 채널을 구독해 reset·delta·rejected·link 이벤트를 WhaleSocketEvent로 변환한다", () => {
    const { feed, subs } = fakeFeed();
    const events: WhaleSocketEvent[] = [];
    const stop = hubWhaleRoute(feed).subscribe((event) => events.push(event));
    const [sub] = subs;
    expect(sub?.ref).toEqual({ channel: "whales", venue: "combined", symbol: WHALE_STREAM_SYMBOL });

    const first = whaleRow();
    const firstSummary = summaryRow();
    const second = whaleRow({ id: 2, at: 1_795_000_120, code: "000660", side: "sell", price: 180_000, quantity: 1_000, amountWon: 180_000_000 });
    const secondSummary = summaryRow({ code: "000660", buyCount: 0, sellCount: 1, buyWon: 0, sellWon: 180_000_000, maxBuyWon: 0, maxSellWon: 180_000_000, lastPrice: 180_000, lastAt: 1_795_000_120, tiers: [] });

    sub!.handler({ type: "frame", stream: sub!.ref, frame: { kind: "snapshot", venue: "combined", symbol: 10, sequence: 1, body: { channel: "whales", data: { reset: true, watchedCount: 2_650, events: [first], summaries: [firstSummary] } } } });
    sub!.handler({ type: "frame", stream: sub!.ref, frame: { kind: "delta", venue: "combined", symbol: 10, sequence: 2, body: { channel: "whales", data: { reset: false, watchedCount: 2_650, events: [second], summaries: [secondSummary] } } } });
    sub!.handler({ type: "link", stream: sub!.ref, live: false, atMs: 1_795_000_200_000 });
    sub!.handler({ type: "link", stream: sub!.ref, live: true, atMs: 1_795_000_210_000 });
    sub!.handler({ type: "rejected", stream: sub!.ref, reason: "unsupported_stream" });

    expect(events).toEqual([
      { type: "whale_snapshot", events: [legacyWhaleEvent(first)], summaries: [legacyWhaleSummary(firstSummary)], watchedCount: 2_650 },
      { type: "whale_tick", event: legacyWhaleEvent(second), summary: legacyWhaleSummary(secondSummary), watchedCount: 2_650 },
      { type: "whale_unavailable", reason: "interrupted" },
      { type: "whale_restored" },
      { type: "whale_unavailable", reason: "no_source" },
    ]);
    stop();
    expect(sub?.live).toBe(false);
  });

  test("link(live:false)는 기존 고래 행을 남기고 interrupted로 바꾸며, rejected는 no_source로 비운다", () => {
    const { feed, subs } = fakeFeed();
    const socket = new MarketSocket({ url: () => "ws://test/api/ws", feedLoss: inSession });
    const book = new WhaleBook(socket);
    socket.serveWithoutSocket(1_795_000_000);
    socket.routeWhales(hubWhaleRoute(feed));

    const unsub = book.subscribe(() => {});
    const sub = subs[0]!;
    sub.handler({ type: "frame", stream: sub.ref, frame: { kind: "snapshot", venue: "combined", symbol: 10, sequence: 1, body: { channel: "whales", data: { reset: true, watchedCount: 2_650, events: [whaleRow()], summaries: [summaryRow()] } } } });
    expect(book.getSnapshot()).toMatchObject({ initialized: true, availability: "ready", watchedCount: 2_650 });
    expect(book.getSnapshot().events).toHaveLength(1);

    sub.handler({ type: "link", stream: sub.ref, live: false, atMs: 1_795_000_200_000 });
    expect(book.getSnapshot()).toMatchObject({ initialized: true, availability: "interrupted", watchedCount: 2_650 });
    expect(book.getSnapshot().events).toHaveLength(1);

    sub.handler({ type: "link", stream: sub.ref, live: true, atMs: 1_795_000_210_000 });
    expect(book.getSnapshot()).toMatchObject({ initialized: true, availability: "ready" });
    expect(book.getSnapshot().events).toHaveLength(1);

    sub.handler({ type: "rejected", stream: sub.ref, reason: "unsupported_stream" });
    expect(book.getSnapshot()).toMatchObject({ initialized: true, availability: "no_source", watchedCount: 0 });
    expect(book.getSnapshot().events).toHaveLength(0);
    unsub();
  });

  test("bindPublicWhaleRoute는 로그아웃 시 signed_out, 로그인·원천 없음 시 no_source, 로그인·허브 연결 시 WHALE:ALL을 구독한다", () => {
    const { feed, subs } = fakeFeed();
    const socket = new MarketSocket({ url: () => "ws://test/api/ws", feedLoss: inSession });
    const book = new WhaleBook(socket);
    socket.serveWithoutSocket(1_795_000_000);
    const unsubBook = book.subscribe(() => {});

    let status: AccountStatus | null = null;
    const listeners = new Set<(state: { readonly status: AccountStatus | null }) => void>();
    const setStatus = (next: AccountStatus | null) => {
      status = next;
      for (const listener of listeners) listener({ status });
    };
    const account = {
      getState: () => ({ status }),
      subscribe: (listener: (state: { readonly status: AccountStatus | null }) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    const stopWithoutHub = bindPublicWhaleRoute(socket, null, account);
    expect(book.getSnapshot()).toMatchObject({ initialized: true, availability: "signed_out" });
    setStatus({ state: "signed_in", provider: "google", accountId: "acc-1", signedInAt: 1, sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null } });
    expect(book.getSnapshot()).toMatchObject({ initialized: true, availability: "no_source" });
    stopWithoutHub();

    setStatus({ state: "signed_out" });
    const stopWithHub = bindPublicWhaleRoute(socket, feed, account);
    expect(subs).toHaveLength(0);
    expect(book.getSnapshot().availability).toBe("signed_out");

    setStatus({ state: "signed_in", provider: "google", accountId: "acc-1", signedInAt: 1, sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null } });
    expect(subs).toHaveLength(1);
    expect(subs[0]!.live).toBe(true);
    subs[0]!.handler({ type: "frame", stream: subs[0]!.ref, frame: { kind: "snapshot", venue: "combined", symbol: 10, sequence: 1, body: { channel: "whales", data: { reset: true, watchedCount: 2_650, events: [whaleRow()], summaries: [summaryRow()] } } } });
    expect(book.getSnapshot()).toMatchObject({ availability: "ready", watchedCount: 2_650 });
    expect(book.getSnapshot().events).toHaveLength(1);

    setStatus({ state: "signed_out" });
    expect(subs[0]!.live).toBe(false);
    expect(book.getSnapshot()).toMatchObject({ availability: "signed_out", watchedCount: 0 });
    expect(book.getSnapshot().events).toHaveLength(0);
    stopWithHub();
    unsubBook();
  });

  test("일시 WS 끊김 뒤 동일 epoch 재구독 시 기존 행과 epoch을 유지한 채 ready로 복귀한다", async () => {
    const WHALES: StreamRef = { channel: "whales", venue: "combined", symbol: WHALE_STREAM_SYMBOL };
    const h = createConnectedFeedHarness();
    const socket = new MarketSocket({ url: () => "ws://test/api/ws", feedLoss: inSession });
    const book = new WhaleBook(socket);
    socket.serveWithoutSocket(1_795_000_000);
    socket.routeWhales(hubWhaleRoute(h.feed));
    const unsub = book.subscribe(() => {});
    await h.flush();

    h.open();
    h.reply({ type: "subscribed", ...WHALES, symbolId: 10, epoch: 41 });
    h.push({ kind: "snapshot", venue: "combined", symbol: 10, sequence: 1, body: { channel: "whales", data: { reset: true, watchedCount: 2_650, events: [whaleRow()], summaries: [summaryRow()] } } });
    const epochBefore = book.getSnapshot().epoch;
    expect(book.getSnapshot()).toMatchObject({ availability: "ready", watchedCount: 2_650 });

    h.close(1006, "");
    expect(book.getSnapshot()).toMatchObject({ availability: "interrupted", watchedCount: 2_650 });
    expect(book.getSnapshot().events).toHaveLength(1);

    h.advance(RECONNECT_DELAYS_MS[0]);
    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...WHALES, symbolId: 10, epoch: 41 });
    expect(book.getSnapshot()).toMatchObject({ availability: "ready", epoch: epochBefore, watchedCount: 2_650 });
    expect(book.getSnapshot().events).toHaveLength(1);
    unsub();
  });
});
