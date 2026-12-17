import { afterEach, describe, expect, test, vi } from "vitest";
import type { EngineReply, EngineSink, EngineState } from "../enginePort";
import { FakeClock } from "../../vault/engine/testkit";
import { DirectMarketClient, type MarketEngineChannel } from "./marketClient";

class FakeChannel implements MarketEngineChannel {
  private readonly sinks = new Set<EngineSink>();
  private nextId = 1;
  readonly sent: { readonly id: number; readonly message: Record<string, unknown> }[] = [];
  readonly cancelled: number[] = [];
  ready = true;

  request(message: Record<string, unknown>): number | null {
    if (!this.ready) return null;
    const id = this.nextId++;
    this.sent.push({ id, message });
    return id;
  }

  cancelMarketQuery(id: number): void {
    this.cancelled.push(id);
  }

  subscribe(sink: EngineSink): () => void {
    this.sinks.add(sink);
    return () => this.sinks.delete(sink);
  }

  emitReply(reply: EngineReply): void {
    for (const sink of [...this.sinks]) sink.reply?.(reply);
  }

  emitState(state: EngineState): void {
    this.ready = state === "ready";
    for (const sink of [...this.sinks]) sink.state?.(state);
  }
}

describe("DirectMarketClient.query", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("returns exact error reasons without calling fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected fetch"));
    const channel = new FakeChannel();
    const clock = new FakeClock();
    let usable = false;
    const client = new DirectMarketClient(channel, {
      usable: () => usable,
      nowSec: () => 1_794_214_800,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      timeoutMs: 1_000,
    });

    await expect(client.query({ type: "news_list", date: "2026-12-18", symbol: null, cursor: null })).resolves.toEqual({
      status: "err",
      reason: "not_connected",
    });

    usable = true;
    const rateLimited = client.query({ type: "news_list", date: "2026-12-18", symbol: "005930", cursor: null });
    channel.emitReply({
      type: "market_query_result",
      id: channel.sent.at(-1)!.id,
      outcome: { status: "err", reason: "rate_limited" },
    });
    await expect(rateLimited).resolves.toEqual({ status: "err", reason: "rate_limited" });

    const timedOut = client.query({
      type: "news_article",
      date: "2026-12-18",
      seq: "1",
      pressCode: "01",
      categoryCode: "10",
    });
    const timedOutId = channel.sent.at(-1)!.id;
    clock.advance(1_000);
    await expect(timedOut).resolves.toEqual({ status: "err", reason: "broker_unavailable" });
    expect(channel.cancelled).toContain(timedOutId);

    const failed = client.query({ type: "news_list", date: "2026-12-18", symbol: null, cursor: null });
    channel.emitReply({ type: "failed", id: channel.sent.at(-1)!.id, code: "not_ready" });
    await expect(failed).resolves.toEqual({ status: "err", reason: "broker_unavailable" });

    const disconnected = client.query({ type: "news_list", date: "2026-12-18", symbol: null, cursor: null });
    channel.emitState("off");
    await expect(disconnected).resolves.toEqual({ status: "err", reason: "not_connected" });

    client.dispose();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
