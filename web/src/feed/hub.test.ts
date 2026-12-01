import { beforeEach, describe, expect, test } from "vitest";
import type { FeedClientMessage } from "../api/generated/contract/FeedClientMessage";
import type { FeedFrame } from "../api/generated/contract/FeedFrame";
import type { FeedServerMessage } from "../api/generated/contract/FeedServerMessage";
import { encodeFeedFrame } from "./frame";
import { FeedHub, type HubSocketEvents, type TabPort } from "./hub";
import { type HubEvent, RECONNECT_DELAYS_MS, type StreamRef, TAB_SILENCE_MS, TICKET_WAIT_MS, type WorkerMessage } from "./protocol";

const TRADES: StreamRef = { channel: "trades", venue: "combined", symbol: "005930" };
const BOOK: StreamRef = { channel: "book", venue: "krx", symbol: "005930" };
const URL_BASE = "ws://127.0.0.1:9/v1/feed";

class FakeSocket {
  readonly sent: FeedClientMessage[] = [];
  closed = false;
  constructor(
    readonly url: string,
    readonly on: HubSocketEvents,
  ) {}
  send(text: string) {
    this.sent.push(JSON.parse(text) as FeedClientMessage);
  }
  close() {
    this.closed = true;
  }
  reply(message: FeedServerMessage) {
    this.on.text(JSON.stringify(message));
  }
  frame(frame: FeedFrame) {
    const bytes = encodeFeedFrame(frame);
    this.on.binary(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  }
}

class Tab implements TabPort {
  readonly got: WorkerMessage[] = [];
  post(message: WorkerMessage) {
    this.got.push(message);
  }
  events(): HubEvent[] {
    return this.got.flatMap((m) => (m.type === "event" ? [m.event] : []));
  }
  ticketAsks(): number {
    return this.got.filter((m) => m.type === "need_ticket").length;
  }
}

let now = 0;
let timers: { at: number; run: () => void; live: boolean }[] = [];
let sockets: FakeSocket[] = [];
let hub: FeedHub;

function advance(ms: number) {
  now += ms;
  for (const timer of timers.filter((t) => t.live && t.at <= now)) {
    timer.live = false;
    timer.run();
  }
}

const socket = () => sockets.at(-1)!;
const state = (tab: Tab, visible: boolean, wants: StreamRef[]) => hub.receive(tab, { type: "state", visible, wants });
const grant = (tab: Tab) => hub.receive(tab, { type: "ticket", grant: { url: URL_BASE, ticket: "t/1+" } });
const trades = (sequence: number, price: number, kind: "snapshot" | "delta" = "delta"): FeedFrame => ({ kind, venue: "combined", symbol: 3, sequence, body: { channel: "trades", data: [{ atMs: 1_000 * sequence, price, quantity: 1, side: "buy", venue: "unknown" }] } });

function openWith(tab: Tab) {
  grant(tab);
  socket().on.open();
}

beforeEach(() => {
  now = 1_000_000;
  timers = [];
  sockets = [];
  hub = new FeedHub({
    connect: (url, on) => {
      const s = new FakeSocket(url, on);
      sockets.push(s);
      return s;
    },
    now: () => now,
    later: (run, ms) => {
      const timer = { at: now + ms, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  });
});

describe("탭 여럿이 소켓 하나를 나눈다", () => {
  test("두 탭이 같은 스트림을 원해도 입장권 요청·소켓·구독이 하나다", () => {
    const a = new Tab();
    const b = new Tab();
    state(a, true, [TRADES]);
    state(b, true, [TRADES]);
    expect(a.ticketAsks() + b.ticketAsks()).toBe(1);
    openWith(a);
    expect(sockets).toHaveLength(1);
    expect(socket().url).toBe(`${URL_BASE}?ticket=t%2F1%2B`);
    expect(socket().sent).toEqual([{ type: "subscribe", ...TRADES }]);

    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    socket().frame(trades(1, 70_000, "snapshot"));
    socket().frame(trades(2, 70_100));
    for (const tab of [a, b]) expect(tab.events().map((e) => e.type)).toEqual(["subscribed", "frame", "frame"]);
  });

  test("늦게 붙은 탭은 구독을 다시 보내지 않고 쌓아 둔 스냅샷을 받는다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    socket().frame(trades(1, 70_000, "snapshot"));
    socket().frame(trades(2, 70_100));
    const b = new Tab();
    state(b, true, [TRADES]);
    expect(socket().sent).toHaveLength(1);
    const [subscribed, frame] = b.events();
    expect(subscribed?.type).toBe("subscribed");
    expect(frame).toMatchObject({ type: "frame", frame: { kind: "snapshot", sequence: 2, body: { channel: "trades", data: [{ price: 70_000 }, { price: 70_100 }] } } });
  });

  test("입장권을 줄 탭이 떠나면 다른 탭에 다시 묻는다", () => {
    const a = new Tab();
    const b = new Tab();
    state(a, true, [TRADES]);
    state(b, false, [TRADES]);
    expect(a.ticketAsks()).toBe(1);
    hub.receive(a, { type: "bye" });
    expect(sockets).toHaveLength(0);
    state(b, true, [TRADES]);
    expect(b.ticketAsks()).toBe(1);
  });
});

describe("분봉 스트림", () => {
  test("늦게 붙은 탭은 쌓인 분봉을 합친 스냅샷을 받고, 받기 범위가 바뀌면 옛 분봉을 버린다", () => {
    const BARS: StreamRef = { channel: "bars", venue: "combined", symbol: "005930" };
    const bar = (start: number, close: number) => ({ startMs: start * 60_000, open: close, high: close, low: close, close, volume: 1 });
    const frame = (sequence: number, kind: "snapshot" | "delta", coveredFromMs: number, bars: ReturnType<typeof bar>[]): FeedFrame => ({ kind, venue: "combined", symbol: 3, sequence, body: { channel: "bars", data: { coveredFromMs, bars } } });
    const a = new Tab();
    state(a, true, [BARS]);
    openWith(a);
    socket().reply({ type: "subscribed", ...BARS, symbolId: 3, epoch: 11 });
    socket().frame(frame(1, "snapshot", 0, [bar(1, 70_000), bar(2, 70_100)]));
    socket().frame(frame(2, "delta", 0, [bar(2, 70_200), bar(3, 70_300)]));
    const b = new Tab();
    state(b, true, [BARS]);
    expect(b.events()[1]).toMatchObject({ frame: { kind: "snapshot", body: { data: { coveredFromMs: 0, bars: [bar(1, 70_000), bar(2, 70_200), bar(3, 70_300)] } } } });
    socket().frame(frame(3, "delta", 240_000, [bar(4, 70_400)]));
    const c = new Tab();
    state(c, true, [BARS]);
    expect(c.events()[1]).toMatchObject({ frame: { body: { data: { coveredFromMs: 240_000, bars: [bar(4, 70_400)] } } } });
  });
});

describe("가려진 탭", () => {
  test("모든 탭이 가려져야 구독을 내리고, 다시 보이면 마지막 순번부터 이어 받는다", () => {
    const a = new Tab();
    const b = new Tab();
    state(a, true, [TRADES, BOOK]);
    state(b, true, [TRADES]);
    openWith(a);
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    socket().frame(trades(4, 70_000, "snapshot"));
    state(b, false, [TRADES]);
    expect(socket().sent.filter((m) => m.type === "unsubscribe")).toEqual([]);
    state(a, false, [TRADES, BOOK]);
    expect(socket().sent.filter((m) => m.type === "unsubscribe")).toEqual([
      { type: "unsubscribe", ...TRADES },
      { type: "unsubscribe", ...BOOK },
    ]);
    expect(hub.upstreamCount()).toBe(0);

    socket().frame(trades(5, 70_200));
    expect(a.events().filter((e) => e.type === "frame")).toHaveLength(1);

    state(a, true, [TRADES]);
    expect(socket().sent.at(-1)).toEqual({ type: "subscribe", ...TRADES, resumeAfter: 4, resumeEpoch: 11 });
  });

  test("가려진 탭에는 프레임을 보내지 않는다", () => {
    const a = new Tab();
    const b = new Tab();
    state(a, true, [TRADES]);
    state(b, true, [TRADES]);
    openWith(a);
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    state(b, false, [TRADES]);
    socket().frame(trades(1, 70_000, "snapshot"));
    expect(a.events().filter((e) => e.type === "frame")).toHaveLength(1);
    expect(b.events().filter((e) => e.type === "frame")).toHaveLength(0);
  });

  test("소식이 끊긴 탭은 정리되고 그 구독도 내려간다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    advance(TAB_SILENCE_MS + 1);
    hub.sweep();
    expect(hub.tabCount()).toBe(0);
    expect(socket().sent.at(-1)).toEqual({ type: "unsubscribe", ...TRADES });
  });
});

describe("끊김과 이어 받기", () => {
  test("끊기면 끊김을 알리고 물러섰다가 새 입장권으로 붙어 이어 받는다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    socket().frame(trades(7, 70_000, "snapshot"));
    socket().on.close();
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now });
    expect(a.got.at(-1)).toEqual({ type: "socket", open: false });
    expect(a.ticketAsks()).toBe(1);
    advance(RECONNECT_DELAYS_MS[0] - 1);
    expect(a.ticketAsks()).toBe(1);
    advance(1);
    expect(a.ticketAsks()).toBe(2);
    openWith(a);
    expect(socket().sent).toEqual([{ type: "subscribe", ...TRADES, resumeAfter: 7, resumeEpoch: 11 }]);
  });

  test("epoch가 바뀌면 옛 순번을 버린다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    socket().frame(trades(7, 70_000, "snapshot"));
    socket().on.close();
    advance(RECONNECT_DELAYS_MS[0]);
    openWith(a);
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 9, epoch: 12 });
    socket().on.close();
    advance(RECONNECT_DELAYS_MS[0]);
    openWith(a);
    expect(socket().sent).toEqual([{ type: "subscribe", ...TRADES }]);
  });

  test("입장권을 못 받으면 물러섰다가 다시 묻는다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    hub.receive(a, { type: "ticket", grant: null });
    expect(sockets).toHaveLength(0);
    advance(RECONNECT_DELAYS_MS[0]);
    expect(a.ticketAsks()).toBe(2);
    advance(TICKET_WAIT_MS);
    advance(RECONNECT_DELAYS_MS[1]);
    expect(a.ticketAsks()).toBe(3);
  });

  test("원천 끊김·이어짐과 거절을 그 스트림을 보는 탭에 알린다", () => {
    const a = new Tab();
    state(a, true, [TRADES, BOOK]);
    openWith(a);
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    socket().reply({ type: "rejected", ...BOOK, reason: "subscription_limit" });
    socket().reply({ type: "source", symbolId: 3, channel: "trades", venue: "combined", state: "interrupted" });
    socket().reply({ type: "source", symbolId: 3, channel: "trades", venue: "combined", state: "restored" });
    expect(a.events().slice(1)).toEqual([
      { type: "rejected", stream: BOOK, reason: "subscription_limit" },
      { type: "link", stream: TRADES, live: false, atMs: now },
      { type: "link", stream: TRADES, live: true, atMs: now },
    ]);
    state(a, true, [TRADES]);
    expect(socket().sent.filter((m) => m.type === "unsubscribe")).toEqual([]);
  });

  test("구독하지 않은 스트림의 프레임과 깨진 프레임은 버린다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    socket().frame(trades(1, 70_000));
    socket().on.binary(new Uint8Array([1, 2, 3]).buffer);
    socket().on.text("{");
    expect(a.events()).toEqual([]);
  });

  test("다시 구독한 뒤 늦게 온 옛 델타는 버린다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    socket().frame(trades(5, 70_000, "snapshot"));
    socket().frame(trades(6, 70_100));
    state(a, false, [TRADES]);
    state(a, true, [TRADES]);
    expect(socket().sent.at(-1)).toEqual({ type: "subscribe", ...TRADES, resumeAfter: 6, resumeEpoch: 11 });
    socket().frame(trades(7, 70_200));
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    socket().frame(trades(7, 70_200));
    socket().frame(trades(8, 70_300));
    const sequences = a.events().flatMap((e) => (e.type === "frame" ? [e.frame.sequence] : []));
    expect(sequences).toEqual([5, 6, 7, 8]);
  });

  test("창을 닫아 원하지 않게 된 스트림은 다음 구독 때 이어 받지 않는다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    socket().frame(trades(5, 70_000, "snapshot"));
    state(a, true, []);
    state(a, true, [TRADES]);
    expect(socket().sent.at(-1)).toEqual({ type: "subscribe", ...TRADES });
  });

  test("돌아온 탭에는 지금 연결 상태를 알린다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    state(a, false, [TRADES]);
    advance(TAB_SILENCE_MS + 1);
    hub.sweep();
    socket().on.close();
    expect(a.got.filter((m) => m.type === "socket").at(-1)).toEqual({ type: "socket", open: true });
    state(a, true, [TRADES]);
    expect(a.got.filter((m) => m.type === "socket").at(-1)).toEqual({ type: "socket", open: false });
  });
});
