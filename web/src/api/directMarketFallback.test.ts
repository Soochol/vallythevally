import { afterEach, describe, expect, test, vi } from "vitest";
import { DirectMarketClient, type MarketEngineChannel } from "../feed/direct/marketClient";
import type { EngineReply, EngineSink, EngineState } from "../feed/enginePort";
import type { EngineKeyListing } from "../vault/protocol";
import { directKiwoomUsable } from "../stores/keyPresence";
import { FakeClock } from "../vault/engine/testkit";
import { ApiRequestError, getJson, installApiSession, installDirectMarketRoute, resetApiSession, sendJson } from "./http";
import { useOutageStore } from "./outage/outageStore";
import { useServerModeStore } from "./serverMode";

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

  emitKeys(keys: readonly EngineKeyListing[]): void {
    for (const sink of [...this.sinks]) sink.keys?.(keys);
  }
}

describe("directMarketFallback", () => {
  afterEach(() => {
    installDirectMarketRoute(null);
    resetApiSession();
    useServerModeStore.setState({ kind: "local", marketClosedToday: null });
    useOutageStore.getState().clearOutage();
    vi.restoreAllMocks();
  });

  test("direct hit returns JSON with zero front-door fetches and notifies brokerAnswered and outage recovery", async () => {
    const channel = new FakeChannel();
    const clock = new FakeClock();
    const client = new DirectMarketClient(channel, {
      usable: () => true,
      nowSec: () => 1_794_214_800,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    let answered = 0;
    installApiSession({
      isMockEnvironment: () => false,
      signedOut: () => {},
      brokerStopped: () => {},
      brokerNotice: () => {},
      brokerAnswered: () => {
        answered += 1;
      },
      documents: null,
      accountFetch: (input, init) => fetch(input, init),
    });
    useOutageStore.getState().reportOutage(1_794_214_700, null);
    installDirectMarketRoute(client);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const promise = getJson<{ symbol: string }>("/api/bars?symbol=005930&venue=combined&period=1m&limit=10");
    expect(channel.sent).toHaveLength(1);
    const { id } = channel.sent[0]!;
    channel.emitReply({ type: "market_query_result", id, outcome: { status: "ok", json: JSON.stringify({ symbol: "005930" }) } });

    await expect(promise).resolves.toEqual({ symbol: "005930" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(answered).toBe(1);
    expect(useOutageStore.getState().outage).toBeNull();
    client.dispose();
  });

  test("falls back transparently to front-door on engine error, disconnect, and timeout", async () => {
    const channel = new FakeChannel();
    const clock = new FakeClock();
    const client = new DirectMarketClient(channel, {
      usable: () => true,
      nowSec: () => 1_794_214_800,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      timeoutMs: 1_000,
    });
    installDirectMarketRoute(client);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(JSON.stringify({ source: "front-door" }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );

    const errReq = getJson<{ source: string }>("/api/symbols/005930/fundamentals");
    channel.emitReply({ type: "market_query_result", id: channel.sent[0]!.id, outcome: { status: "err", reason: "broker_unavailable" } });
    await expect(errReq).resolves.toEqual({ source: "front-door" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const discReq = getJson<{ source: string }>("/api/symbols/005930/order-book?venue=combined");
    channel.emitState("unavailable");
    await expect(discReq).resolves.toEqual({ source: "front-door" });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    channel.emitState("ready");
    const timeoutReq = getJson<{ source: string }>("/api/symbols/005930/day-summary?venue=combined");
    const timedId = channel.sent[2]!.id;
    clock.advance(1_000);
    await expect(timeoutReq).resolves.toEqual({ source: "front-door" });
    expect(channel.cancelled).toContain(timedId);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    client.dispose();
  });

  test("falls back transparently on beyond_direct_range, unknown_symbol for non-NXT venue=nxt, and empty keys drain", async () => {
    const channel = new FakeChannel();
    const clock = new FakeClock();
    const client = new DirectMarketClient(channel, {
      usable: () => true,
      nowSec: () => 1_794_214_800,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    installDirectMarketRoute(client);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input) => new Response(JSON.stringify({ source: "front-door", path: String(input) }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );

    const beyondReq = getJson<{ source: string }>("/api/bars?symbol=005930&venue=combined&period=1m&before=1794000000&limit=100");
    channel.emitReply({ type: "market_query_result", id: channel.sent[0]!.id, outcome: { status: "err", reason: "beyond_direct_range" } });
    await expect(beyondReq).resolves.toMatchObject({ source: "front-door" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const nxtBookReq = getJson<{ source: string }>("/api/symbols/005935/order-book?venue=nxt");
    channel.emitReply({ type: "market_query_result", id: channel.sent[1]!.id, outcome: { status: "err", reason: "unknown_symbol" } });
    await expect(nxtBookReq).resolves.toMatchObject({ source: "front-door" });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const inflightA = getJson<{ source: string }>("/api/symbols/005930/day-summary?venue=combined");
    const inflightB = getJson<{ source: string }>("/api/symbols/005930/trades?venue=combined");
    expect(channel.sent).toHaveLength(4);
    channel.emitKeys([]);
    await expect(inflightA).resolves.toMatchObject({ source: "front-door" });
    await expect(inflightB).resolves.toMatchObject({ source: "front-door" });
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    client.dispose();
  });

  test("propagates AbortSignal without falling back to front-door and cancels in engine", async () => {
    const channel = new FakeChannel();
    const clock = new FakeClock();
    const client = new DirectMarketClient(channel, {
      usable: () => true,
      nowSec: () => 1_794_214_800,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    installDirectMarketRoute(client);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const controller = new AbortController();
    const pending = getJson("/api/symbols/005930/trades?venue=combined", controller.signal);
    const sentId = channel.sent[0]!.id;
    controller.abort(new DOMException("cancelled", "AbortError"));
    await expect(pending).rejects.toThrow("cancelled");
    expect(channel.cancelled).toEqual([sentId]);
    expect(fetchSpy).not.toHaveBeenCalled();

    const preAborted = new AbortController();
    preAborted.abort(new DOMException("already aborted", "AbortError"));
    await expect(getJson("/api/symbols/005930/fundamentals", preAborted.signal)).rejects.toThrow("already aborted");
    expect(channel.sent).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    client.dispose();
  });

  test("bypasses front-door RetryHold when direct succeeds and never intercepts POST", async () => {
    useServerModeStore.setState({ kind: "public", marketClosedToday: null });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "rate_limited", message: "busy", retryAt: Math.floor(Date.now() / 1000) + 60 }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await expect(getJson("/api/bars?symbol=005930&venue=combined&period=1m&limit=10")).rejects.toBeInstanceOf(ApiRequestError);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const channel = new FakeChannel();
    const clock = new FakeClock();
    const client = new DirectMarketClient(channel, {
      usable: () => true,
      nowSec: () => 1_794_214_800,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    installDirectMarketRoute(client);

    const directHit = getJson<{ ok: boolean }>("/api/bars?symbol=005930&venue=combined&period=1m&limit=10");
    channel.emitReply({ type: "market_query_result", id: channel.sent[0]!.id, outcome: { status: "ok", json: JSON.stringify({ ok: true }) } });
    await expect(directHit).resolves.toEqual({ ok: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { "Content-Type": "application/json" } }));
    await expect(sendJson("POST", "/api/rankings", "{}")).resolves.toEqual({ rows: [] });
    expect(channel.sent).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    client.dispose();
  });

  test("shared news routes always go to front-door even when direct Kiwoom client is usable", async () => {
    const channel = new FakeChannel();
    const clock = new FakeClock();
    const client = new DirectMarketClient(channel, {
      usable: () => true,
      nowSec: () => 1_794_214_800,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    installDirectMarketRoute(client);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200, headers: { "Content-Type": "application/json" } }),
      ),
    );

    await expect(getJson("/api/news?date=2026-11-09&symbol=005930")).resolves.toEqual({ items: [], nextCursor: null });
    await expect(getJson("/api/news/article?date=2026-11-09&seq=0001&pressCode=01&categoryCode=10")).resolves.toEqual({ items: [], nextCursor: null });

    expect(channel.sent).toEqual([]);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    client.dispose();
  });

  test("directKiwoomUsable requires an owned ready kiwoom key", () => {
    expect(
      directKiwoomUsable({
        engine: "ready",
        pool: { type: "running" },
        keys: [{ id: "k1", broker: "kis", alias: "kis", view: { type: "ready" }, owner: "owned", ownerDetail: null, account: "1", disabled: false }],
      }),
    ).toBe(false);
    expect(
      directKiwoomUsable({
        engine: "ready",
        pool: { type: "running" },
        keys: [{ id: "k2", broker: "kiwoom", alias: "kw", view: { type: "ready" }, owner: "owned", ownerDetail: null, account: "1", disabled: false }],
      }),
    ).toBe(true);
    expect(
      directKiwoomUsable({
        engine: "ready",
        pool: { type: "ip_registration_needed", sinceMs: 1 },
        keys: [{ id: "k2", broker: "kiwoom", alias: "kw", view: { type: "ready" }, owner: "owned", ownerDetail: null, account: "1", disabled: false }],
      }),
    ).toBe(false);
  });
});
