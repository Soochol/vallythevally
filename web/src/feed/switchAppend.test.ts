import { describe, expect, test } from "vitest";
import type { ProgramRow } from "../api/generated/contract/ProgramRow";
import type { TradePrint } from "../api/generated/contract/TradePrint";
import type { HubFeed } from "./client";
import { EngineFeed } from "./direct/engineFeed";
import { hubFeedRoute } from "./hubRoutes";
import type { FeedEvent } from "./marketSocket";
import { type HubEvent, type HubFrameKind, RECENT_PRINTS, type StreamRef } from "./protocol";
import { directFeedRoute, HANDOVER_MAX_MS, UPGRADE_HYSTERESIS_MS } from "./router";
import { SeatWants } from "./seats";

const SYMBOL = "005930";
const START = Date.parse("2026-12-15T13:06:00+09:00");
const STEP_MS = 100;
const microtasks = () => new Promise((resolve) => setTimeout(resolve, 0));
const secondOf = (atMs: number) => Math.floor(atMs / 1000) * 1000;

type Kind = "trades" | "program";

const tradeOf = (n: number, atMs: number): TradePrint => ({ atMs: secondOf(atMs), price: n, quantity: 1, side: "buy", venue: "krx", strengthCenti: 10_000 });
const programOf = (n: number, atMs: number): ProgramRow => ({ atMs: secondOf(atMs), price: n, sellQty: 0, sellAmountMw: 0, buyQty: n, buyAmountMw: 1, netQty: n, netQtyChange: 1, netAmountMw: 1, netAmountChangeMw: 1 });

async function world(kind: Kind, options: { readonly seated: boolean; readonly hubLagMs: number; readonly hubReplyMs: number; readonly hubHistory?: boolean }) {
  const stream: StreamRef = { channel: kind, venue: "combined", symbol: SYMBOL };
  let now = START;
  let nextTimer = 1;
  const timers = new Map<number, { readonly at: number; readonly run: () => void }>();
  const deps = {
    now: () => now,
    setTimer: (run: () => void, ms: number) => {
      const id = nextTimer++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimer: (handle: unknown) => void timers.delete(handle as number),
  };
  const bodyOf = (made: readonly { readonly n: number; readonly atMs: number }[]) =>
    kind === "trades" ? { channel: "trades" as const, data: made.map((item) => tradeOf(item.n, item.atMs)) } : { channel: "program" as const, data: made.map((item) => programOf(item.n, item.atMs)) };

  const made: { readonly n: number; readonly atMs: number }[] = [];
  const hubStored: { readonly n: number; readonly atMs: number }[] = [];
  let hubHandler: ((event: HubEvent) => void) | null = null;
  let hubUp = false;
  const hubFrame = (frameKind: HubFrameKind, items: typeof made): void => hubHandler?.({ type: "frame", stream, frame: { kind: frameKind, venue: "combined", symbol: 0, sequence: 1, body: bodyOf(items) } });
  const hub: Pick<HubFeed, "subscribe"> = {
    subscribe: (_ref, handler) => {
      hubHandler = handler;
      hubUp = false;
      deps.setTimer(() => {
        if (hubHandler !== handler) return;
        hubUp = true;
        handler({ type: "subscribed", stream });
        hubFrame("snapshot", options.hubHistory === false ? [] : hubStored.slice(-RECENT_PRINTS));
      }, options.hubReplyMs);
      return () => {
        if (hubHandler === handler) hubHandler = null;
      };
    },
  };

  const engineFeed = new EngineFeed({ now: () => now });
  let seated = false;
  const listeners = new Set<() => void>();
  const seat = (next: boolean): void => {
    seated = next;
    engineFeed.setSeats(new Set(next ? [SYMBOL] : []), true);
    for (const listener of [...listeners]) listener();
  };
  const engine = {
    feed: engineFeed,
    presence: { direct: () => seated, subscribe: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)) },
    wants: new SeatWants(() => {}, deps),
  };

  const shown: number[] = [];
  const events: FeedEvent[] = [];
  if (options.seated) seat(true);
  const route = directFeedRoute(engine, hubFeedRoute(hub), deps);
  const stop = route.subscribe({ symbol: SYMBOL, kind }, "s", (event) => {
    events.push(event);
    if (event.type === "feed_trades") shown.push(...event.trades.map((trade) => trade.price));
    if (event.type === "feed_program") shown.push(event.row.price ?? 0);
  });
  await microtasks();

  const advance = async (ms: number) => {
    now += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at > now || !timers.delete(id)) continue;
      timer.run();
    }
    await microtasks();
  };
  const make = (): void => {
    const item = { n: made.length + 1, atMs: now };
    made.push(item);
    if (seated) {
      if (kind === "trades") engineFeed.receiveMarket([{ type: "trades", symbol: SYMBOL, venue: "combined", prints: [tradeOf(item.n, item.atMs)] }]);
      else engineFeed.receiveMarket([{ type: "program", symbol: SYMBOL, rows: [programOf(item.n, item.atMs)] }]);
    }
    const reachHub = () => {
      hubStored.push(item);
      if (hubUp) hubFrame("delta", [item]);
    };
    if (options.hubLagMs === 0) reachHub();
    else deps.setTimer(reachHub, options.hubLagMs);
  };
  const trade = async (count: number) => {
    for (let i = 0; i < count; i++) {
      await advance(STEP_MS);
      make();
    }
  };
  return { trade, advance, seat, stop, shown, made, gaps: () => events.filter((event) => event.type === "resync").length, hubOpen: () => hubHandler !== null };
}

const upTo = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe.each(["trades", "program"] as const)("직결과 허브를 갈아타는 사이의 %s", (kind) => {
  test.each([300, 1500])("직결에서 허브로 내려갈 때 허브 응답이 %dms 걸려도 빠짐과 겹침 없이 잇는다", async (hubReplyMs) => {
    const w = await world(kind, { seated: true, hubLagMs: 0, hubReplyMs });
    await w.trade(20);
    w.seat(false);
    await w.trade(40);
    expect(w.shown).toEqual(upTo(1, 60));
    expect(w.gaps()).toBe(0);
  });

  test("허브가 직결보다 늦어도 이미 보낸 줄을 다시 보내지 않는다", async () => {
    const w = await world(kind, { seated: true, hubLagMs: 350, hubReplyMs: 50 });
    await w.trade(20);
    w.seat(false);
    await w.trade(40);
    await w.advance(1000);
    expect(w.shown).toEqual(upTo(1, 60));
    expect(w.gaps()).toBe(0);
  });

  test("허브의 최근 500건으로 빈 구간을 채울 수 없으면 끊김을 한 번 알린다", async () => {
    const w = await world(kind, { seated: true, hubLagMs: 0, hubReplyMs: (RECENT_PRINTS + 50) * STEP_MS });
    await w.trade(20);
    w.seat(false);
    await w.trade(RECENT_PRINTS + 80);
    expect(w.gaps()).toBe(1);
    expect(w.shown).toEqual([...upTo(1, 20), ...upTo(w.shown[20]!, w.made.length)]);
  });

  test("허브에 모아 둔 줄이 없으면 끊김을 한 번 알리고 새 줄부터 잇는다", async () => {
    const w = await world(kind, { seated: true, hubLagMs: 0, hubReplyMs: 300, hubHistory: false });
    await w.trade(20);
    w.seat(false);
    await w.trade(20);
    expect(w.gaps()).toBe(1);
    expect(w.shown).toEqual([...upTo(1, 20), ...upTo(w.shown[20]!, 40)]);
  });

  test.each([0, 350])("허브가 직결보다 %dms 늦을 때 직결로 올라가도 빠짐과 겹침 없이 잇는다", async (hubLagMs) => {
    const w = await world(kind, { seated: false, hubLagMs, hubReplyMs: 50 });
    await w.trade(60);
    w.seat(true);
    await w.trade(40);
    expect(w.hubOpen()).toBe(false);
    expect(w.shown).toEqual(upTo(w.shown[0]!, 100));
    expect(w.gaps()).toBe(0);
  });

  test("체결이 뜸해도 2초 안에 직결로 올라가고 끊김을 알리지 않는다", async () => {
    const w = await world(kind, { seated: false, hubLagMs: 100, hubReplyMs: 50 });
    await w.trade(60);
    await w.advance(1000);
    w.seat(true);
    await w.advance(HANDOVER_MAX_MS);
    expect(w.hubOpen()).toBe(false);
    await w.trade(5);
    expect(w.shown).toEqual(upTo(w.shown[0]!, 65));
    expect(w.gaps()).toBe(0);
  });

  test("직결과 허브를 여러 번 오가도 빠짐과 겹침이 없다", async () => {
    const w = await world(kind, { seated: true, hubLagMs: 250, hubReplyMs: 300 });
    await w.trade(20);
    for (let round = 0; round < 3; round++) {
      w.seat(false);
      await w.trade(30);
      w.seat(true);
      await w.trade(UPGRADE_HYSTERESIS_MS / STEP_MS + 20);
    }
    expect(w.shown).toEqual(upTo(1, w.made.length));
    expect(w.gaps()).toBe(0);
  });

  test("직결에서 아직 한 줄도 받지 않았으면 허브가 모아 둔 줄 가운데 구독한 뒤의 줄만 보낸다", async () => {
    const w = await world(kind, { seated: true, hubLagMs: 0, hubReplyMs: 1500 });
    w.seat(false);
    await w.trade(40);
    expect(w.shown).toEqual(upTo(w.shown[0]!, 40));
    expect(w.shown[0]).toBeLessThanOrEqual(11);
    expect(w.gaps()).toBe(0);
  });
});
