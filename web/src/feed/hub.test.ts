import { beforeEach, describe, expect, test } from "vitest";
import type { FeedClientMessage } from "../api/generated/contract/FeedClientMessage";
import type { FeedFrame } from "../api/generated/contract/FeedFrame";
import type { FeedServerMessage } from "../api/generated/contract/FeedServerMessage";
import type { ProgramRow } from "../api/generated/contract/ProgramRow";
import type { ViRow } from "../api/generated/contract/ViRow";
import { feedOriginOf, useFeedOriginStore } from "../stores/feedOrigin";
import { createConnectedFeedHarness } from "./feedTestHarness";
import { encodeFeedFrame, VI_STREAM_SYMBOL, WHALE_STREAM_SYMBOL } from "./frame";
import { FeedHub, type HubSocketEvents, type TabPort } from "./hub";
import { CONNECTION_LIMIT_CLOSE_CODE, CONNECTION_LIMIT_RETRY_MS, type HubEvent, RECENT_PROGRAM_ROWS, RECONNECT_DELAYS_MS, type StreamRef, TAB_SILENCE_MS, TICKET_WAIT_MS, type WorkerMessage } from "./protocol";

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

const sourceState = (state: string, ref: StreamRef = TRADES) => socket().on.text(JSON.stringify({ type: "source", symbolId: 3, channel: ref.channel, venue: ref.venue, state }));

beforeEach(() => {
  useFeedOriginStore.setState({ secondary: new Map(), restSecondary: false, dismissed: false });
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

describe("확장 채널 캐시", () => {
  const programRow = (index: number): ProgramRow => ({
    atMs: 1_795_000_000_000 + index * 1_000,
    price: 70_000 + index,
    sellQty: index,
    sellAmountMw: index * 2,
    buyQty: index * 3,
    buyAmountMw: index * 4,
    netQty: index * 2,
    netQtyChange: 10,
    netAmountMw: index * 2,
    netAmountChangeMw: 1,
  });

  const viRow = (code: string, market: "krx" | "nxt", active: boolean): ViRow => ({
    code,
    market,
    active,
    direction: active ? "up" : null,
    triggerPrice: 71_000,
    base: 70_000,
    triggeredAtMs: 1_795_000_000_000,
    releasedAtMs: active ? null : 1_795_000_120_000,
  });

  test("프로그램 스트림은 최근 500줄을 이어 붙여 늦게 붙은 탭에 스냅샷으로 준다", () => {
    const PROGRAM: StreamRef = { channel: "program", venue: "combined", symbol: "005930" };
    const a = new Tab();
    state(a, true, [PROGRAM]);
    openWith(a);
    socket().reply({ type: "subscribed", ...PROGRAM, symbolId: 7, epoch: 11 });
    const initial = Array.from({ length: RECENT_PROGRAM_ROWS }, (_, i) => programRow(i + 1));
    socket().frame({ kind: "snapshot", venue: "combined", symbol: 7, sequence: 1, body: { channel: "program", data: initial } });
    socket().frame({ kind: "delta", venue: "combined", symbol: 7, sequence: 2, body: { channel: "program", data: [programRow(501), programRow(502)] } });
    const b = new Tab();
    state(b, true, [PROGRAM]);
    const snapshot = b.events()[1];
    expect(snapshot?.type).toBe("frame");
    if (snapshot?.type === "frame" && snapshot.frame.body.channel === "program") {
      expect(snapshot.frame.kind).toBe("snapshot");
      expect(snapshot.frame.body.data).toHaveLength(RECENT_PROGRAM_ROWS);
      expect(snapshot.frame.body.data[0]?.price).toBe(70_003);
      expect(snapshot.frame.body.data.at(-1)?.price).toBe(70_502);
    }
  });

  test("VI 스트림은 (종목, 시장) 단위로 행을 병합하고 reset 프레임이 오면 기존 행을 비운다", () => {
    const VI: StreamRef = { channel: "vi", venue: "combined", symbol: VI_STREAM_SYMBOL };
    const a = new Tab();
    state(a, true, [VI]);
    openWith(a);
    socket().reply({ type: "subscribed", ...VI, symbolId: 9, epoch: 11 });
    socket().frame({ kind: "snapshot", venue: "combined", symbol: 9, sequence: 1, body: { channel: "vi", data: { reset: true, rows: [viRow("005930", "krx", true), viRow("000660", "krx", true)] } } });
    socket().frame({ kind: "delta", venue: "combined", symbol: 9, sequence: 2, body: { channel: "vi", data: { reset: false, rows: [viRow("005930", "krx", false), viRow("005930", "nxt", true)] } } });
    const b = new Tab();
    state(b, true, [VI]);
    expect(b.events()[1]).toEqual({
      type: "frame",
      stream: VI,
      frame: {
        kind: "snapshot",
        venue: "combined",
        symbol: 9,
        sequence: 2,
        body: {
          channel: "vi",
          data: {
            reset: true,
            rows: [viRow("005930", "krx", false), viRow("000660", "krx", true), viRow("005930", "nxt", true)],
          },
        },
      },
    });

    socket().frame({ kind: "delta", venue: "combined", symbol: 9, sequence: 3, body: { channel: "vi", data: { reset: true, rows: [viRow("035420", "krx", true)] } } });
    const c = new Tab();
    state(c, true, [VI]);
    expect(c.events()[1]).toEqual({
      type: "frame",
      stream: VI,
      frame: {
        kind: "snapshot",
        venue: "combined",
        symbol: 9,
        sequence: 3,
        body: {
          channel: "vi",
          data: {
            reset: true,
            rows: [viRow("035420", "krx", true)],
          },
        },
      },
    });
  });

  test("지수·거래원·시간외 스트림은 최신 값을 캐시해 늦게 붙은 탭에 준다", () => {
    const INDEX: StreamRef = { channel: "index", venue: "combined", symbol: "IDX:001" };
    const BROKERS: StreamRef = { channel: "brokers", venue: "combined", symbol: "005930" };
    const AFTER: StreamRef = { channel: "after_hours", venue: "combined", symbol: "005930" };
    const a = new Tab();
    state(a, true, [INDEX, BROKERS, AFTER]);
    openWith(a);
    socket().reply({ type: "subscribed", ...INDEX, symbolId: 10, epoch: 11 });
    socket().reply({ type: "subscribed", ...BROKERS, symbolId: 11, epoch: 11 });
    socket().reply({ type: "subscribed", ...AFTER, symbolId: 12, epoch: 11 });
    socket().frame({ kind: "snapshot", venue: "combined", symbol: 10, sequence: 1, body: { channel: "index", data: { atMs: 1_000, levelCenti: 250_000, changeCenti: 100, cumulativeVolume: 10 } } });
    socket().frame({ kind: "delta", venue: "combined", symbol: 10, sequence: 2, body: { channel: "index", data: { atMs: 2_000, levelCenti: 251_000, changeCenti: 200, cumulativeVolume: 20 } } });
    socket().frame({ kind: "delta", venue: "combined", symbol: 11, sequence: 1, body: { channel: "brokers", data: { atMs: 3_000, sells: [], buys: [{ code: "001", name: "키움", cumulativeQty: 50, changeQty: 5 }], foreignNet: 10, foreignChange: null } } });
    socket().frame({ kind: "delta", venue: "combined", symbol: 12, sequence: 1, body: { channel: "after_hours", data: { atMs: 4_000, totalAsk: 123, totalBid: 456 } } });

    const b = new Tab();
    state(b, true, [INDEX, BROKERS, AFTER]);
    const frames = b.events().filter((e) => e.type === "frame").map((e) => e.frame.body);
    expect(frames).toEqual([
      { channel: "index", data: { atMs: 2_000, levelCenti: 251_000, changeCenti: 200, cumulativeVolume: 20 } },
      { channel: "brokers", data: { atMs: 3_000, sells: [], buys: [{ code: "001", name: "키움", cumulativeQty: 50, changeQty: 5 }], foreignNet: 10, foreignChange: null } },
      { channel: "after_hours", data: { atMs: 4_000, totalAsk: 123, totalBid: 456 } },
    ]);
  });

  test("지수 델타에 changeCenti가 비어 있어도 같은 날 직전 스냅샷 기준가로 changeCenti를 보존해 캐시한다", () => {
    const INDEX: StreamRef = { channel: "index", venue: "combined", symbol: "IDX:001" };
    const day1 = Date.parse("2026-11-09T10:00:00+09:00");
    const day2 = Date.parse("2026-11-10T09:00:01+09:00");
    const a = new Tab();
    state(a, true, [INDEX]);
    openWith(a);
    socket().reply({ type: "subscribed", ...INDEX, symbolId: 10, epoch: 11 });
    socket().frame({ kind: "snapshot", venue: "combined", symbol: 10, sequence: 1, body: { channel: "index", data: { atMs: day1, levelCenti: 250_000, changeCenti: 1_000, cumulativeVolume: 10 } } });
    socket().frame({ kind: "delta", venue: "combined", symbol: 10, sequence: 2, body: { channel: "index", data: { atMs: day1 + 1_000, levelCenti: 251_500, changeCenti: null, cumulativeVolume: 20 } } });
    const b = new Tab();
    state(b, true, [INDEX]);
    expect(b.events()[1]).toMatchObject({
      type: "frame",
      frame: { kind: "snapshot", body: { channel: "index", data: { atMs: day1 + 1_000, levelCenti: 251_500, changeCenti: 2_500, cumulativeVolume: 20 } } },
    });

    socket().frame({ kind: "delta", venue: "combined", symbol: 10, sequence: 3, body: { channel: "index", data: { atMs: day2, levelCenti: 255_000, changeCenti: null, cumulativeVolume: 30 } } });
    const c = new Tab();
    state(c, true, [INDEX]);
    expect(c.events()[1]).toMatchObject({
      type: "frame",
      frame: { kind: "snapshot", body: { channel: "index", data: { atMs: day2, levelCenti: 255_000, changeCenti: null, cumulativeVolume: 30 } } },
    });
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
      { type: "link", stream: TRADES, live: true, origin: "primary", atMs: now },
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
    socket().frame(trades(6, 70_100));
    socket().frame(trades(7, 70_200));
    socket().frame(trades(8, 70_300));
    const sequences = a.events().flatMap((e) => (e.type === "frame" && e.frame.kind !== "cache" ? [e.frame.sequence] : []));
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

  test("4029 connection_limit 닫힘을 받으면 사유와 함께 끊김을 알리고 60초 뒤에야 다시 시도한다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    socket().on.close(CONNECTION_LIMIT_CLOSE_CODE, "connection_limit");
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now, reason: "connection_limit" });
    expect(a.ticketAsks()).toBe(1);

    const late = new Tab();
    state(late, true, [TRADES]);
    expect(late.events()).toEqual([{ type: "link", stream: TRADES, live: false, atMs: now, reason: "connection_limit" }]);

    advance(CONNECTION_LIMIT_RETRY_MS - 1);
    expect(a.ticketAsks() + late.ticketAsks()).toBe(1);
    advance(1);
    expect(a.ticketAsks() + late.ticketAsks()).toBe(2);

    openWith(a);
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    socket().on.close();
    advance(RECONNECT_DELAYS_MS[0]);
    expect(a.ticketAsks() + late.ticketAsks()).toBe(3);
  });

  test("closing connection_limit 메시지 뒤 인자 없는 close도 60초 간격과 사유로 처리한다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    socket().reply({ type: "closing", reason: "connection_limit" });
    socket().on.close();
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now, reason: "connection_limit" });
    advance(CONNECTION_LIMIT_RETRY_MS - 1);
    expect(a.ticketAsks()).toBe(1);
    advance(1);
    expect(a.ticketAsks()).toBe(2);
  });

  test("마지막 보이는 탭이 가려졌다가 resumeAfter로 복귀해도 캐시가 유지되어 후발 탭에 전체 VI 스냅샷이 전달된다", () => {
    const VI: StreamRef = { channel: "vi", venue: "combined", symbol: "VI:ALL" };
    const rowA = { code: "005930", market: "krx" as const, active: true, direction: "up" as const, triggerPrice: 77_000, base: 70_000, triggeredAtMs: 1_000, releasedAtMs: null };
    const rowB = { code: "000660", market: "nxt" as const, active: true, direction: "down" as const, triggerPrice: 180_000, base: 200_000, triggeredAtMs: 2_000, releasedAtMs: null };
    const a = new Tab();
    state(a, true, [VI]);
    openWith(a);
    socket().reply({ type: "subscribed", ...VI, symbolId: 9, epoch: 11 });
    socket().frame({ kind: "snapshot", venue: "combined", symbol: 9, sequence: 1, body: { channel: "vi", data: { reset: true, rows: [rowA] } } });

    state(a, false, [VI]);
    state(a, true, [VI]);
    socket().reply({ type: "subscribed", ...VI, symbolId: 9, epoch: 11 });

    const b = new Tab();
    state(b, true, [VI]);
    expect(b.events().at(-1)).toEqual({
      type: "frame",
      stream: VI,
      frame: { kind: "snapshot", venue: "combined", symbol: 9, sequence: 1, body: { channel: "vi", data: { reset: true, rows: [rowA] } } },
    });

    socket().frame({ kind: "delta", venue: "combined", symbol: 9, sequence: 2, body: { channel: "vi", data: { reset: false, rows: [rowB] } } });
    const c = new Tab();
    state(c, true, [VI]);
    expect(c.events().at(-1)).toEqual({
      type: "frame",
      stream: VI,
      frame: { kind: "snapshot", venue: "combined", symbol: 9, sequence: 2, body: { channel: "vi", data: { reset: true, rows: [rowA, rowB] } } },
    });
  });

  test("4029 백오프 뒤 재시도가 입장권 실패나 비-4029 종료로 일반 재시도로 바뀌면 connection_limit 사유를 지운다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    socket().on.close(CONNECTION_LIMIT_CLOSE_CODE, "connection_limit");
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now, reason: "connection_limit" });

    advance(CONNECTION_LIMIT_RETRY_MS);
    expect(a.ticketAsks()).toBe(2);
    hub.receive(a, { type: "ticket", grant: null });
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now });

    advance(RECONNECT_DELAYS_MS[0]);
    openWith(a);
    socket().on.close(CONNECTION_LIMIT_CLOSE_CODE, "connection_limit");
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now, reason: "connection_limit" });

    advance(CONNECTION_LIMIT_RETRY_MS);
    hub.receive(a, { type: "ticket", grant: { url: "wss://rt.example/v1/feed", ticket: "t-next" } });
    socket().on.close(1006, "");
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now });
  });

  test("4029 백오프 중 탭이 숨겨졌다가 60초 뒤 복귀해 일반 재시도로 전환해도 connection_limit 사유를 지운다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    socket().on.close(CONNECTION_LIMIT_CLOSE_CODE, "connection_limit");
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now, reason: "connection_limit" });

    state(a, false, [TRADES]);
    advance(CONNECTION_LIMIT_RETRY_MS);
    state(a, true, [TRADES]);
    expect(a.ticketAsks()).toBe(2);
    hub.receive(a, { type: "ticket", grant: null });
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now });

    advance(RECONNECT_DELAYS_MS[0]);
    openWith(a);
    socket().on.close(CONNECTION_LIMIT_CLOSE_CODE, "connection_limit");
    state(a, false, [TRADES]);
    advance(CONNECTION_LIMIT_RETRY_MS);
    state(a, true, [TRADES]);
    hub.receive(a, { type: "ticket", grant: { url: URL_BASE, ticket: "t-next" } });
    socket().on.close(1006, "");
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now });
  });

  test("4029 백오프 중 숨긴 탭이 이탈하거나 다른 탭이 창을 닫고 일반 백오프로 전환해도 각 탭의 connection_limit 수명주기가 정확하다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    socket().on.close(CONNECTION_LIMIT_CLOSE_CODE, "connection_limit");
    state(a, false, [TRADES]);
    advance(TAB_SILENCE_MS + 1);
    hub.sweep();
    advance(CONNECTION_LIMIT_RETRY_MS);
    const fresh = new Tab();
    state(fresh, true, [TRADES]);
    hub.receive(fresh, { type: "ticket", grant: null });
    expect(fresh.events()).toEqual([]);

    advance(RECONNECT_DELAYS_MS[0]);
    openWith(fresh);
    const hidden = new Tab();
    state(hidden, true, [TRADES]);
    socket().on.close(CONNECTION_LIMIT_CLOSE_CODE, "connection_limit");
    state(hidden, false, [TRADES]);
    state(fresh, true, []);
    advance(CONNECTION_LIMIT_RETRY_MS);
    state(hidden, true, [TRADES]);
    hub.receive(fresh, { type: "ticket", grant: null });
    expect(hidden.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now });

    advance(RECONNECT_DELAYS_MS[0]);
    openWith(fresh);
    const active = new Tab();
    state(active, true, [TRADES]);
    socket().on.close(CONNECTION_LIMIT_CLOSE_CODE, "connection_limit");
    state(hidden, false, [TRADES]);
    state(fresh, false, []);
    advance(CONNECTION_LIMIT_RETRY_MS);
    hub.receive(active, { type: "ticket", grant: null });
    expect(active.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now });
    state(hidden, true, [TRADES]);
    expect(hidden.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now });
  });

  test("재구독 응답 전 합류한 탭에는 선행 subscribed를 보내지 않고, 거절 뒤에 합류한 탭에는 rejected를 즉시 전달한다", () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    socket().frame(trades(5, 70_000, "snapshot"));

    state(a, false, [TRADES]);
    state(a, true, [TRADES]);
    const b = new Tab();
    state(b, true, [TRADES]);
    expect(b.events()).toEqual([]);

    socket().reply({ type: "subscribed", ...TRADES, symbolId: 9, epoch: 11 });
    expect(b.events()).toEqual([
      { type: "subscribed", stream: TRADES },
      { type: "frame", stream: TRADES, frame: { kind: "snapshot", venue: "combined", symbol: 9, sequence: 5, body: { channel: "trades", data: [{ atMs: 5_000, price: 70_000, quantity: 1, side: "buy", venue: "unknown" }] } } },
    ]);

    state(a, false, [TRADES]);
    state(b, false, [TRADES]);
    state(a, true, [TRADES]);
    socket().reply({ type: "rejected", ...TRADES, reason: "subscription_limit" });
    const c = new Tab();
    state(c, true, [TRADES]);
    expect(c.events()).toEqual([{ type: "rejected", stream: TRADES, reason: "subscription_limit" }]);

    state(a, true, []);
    state(c, true, []);
    const d = new Tab();
    state(d, true, [TRADES]);
    expect(socket().sent.at(-1)).toEqual({ type: "subscribe", ...TRADES });
  });

  test("탭 A가 bye로 떠난 뒤 열린 새 탭 B가 동일 epoch subscribed만 받아도 캐시 스냅샷을 수신한다", () => {
    const BROKERS: StreamRef = { channel: "brokers", venue: "combined", symbol: "005930" };
    const body = {
      channel: "brokers" as const,
      data: {
        atMs: 3_000,
        sells: [],
        buys: [{ code: "001", name: "키움", cumulativeQty: 50, changeQty: 5 }],
        foreignNet: 10,
        foreignChange: null,
      },
    };
    const a = new Tab();
    state(a, true, [BROKERS]);
    openWith(a);
    socket().reply({ type: "subscribed", ...BROKERS, symbolId: 11, epoch: 11 });
    socket().frame({ kind: "delta", venue: "combined", symbol: 11, sequence: 1, body });

    hub.receive(a, { type: "bye" });
    const b = new Tab();
    state(b, true, [BROKERS]);
    expect(socket().sent.at(-1)).toEqual({ type: "subscribe", ...BROKERS, resumeAfter: 1, resumeEpoch: 11 });

    socket().reply({ type: "subscribed", ...BROKERS, symbolId: 14, epoch: 11 });
    expect(b.events()).toEqual([
      { type: "subscribed", stream: BROKERS },
      { type: "frame", stream: BROKERS, frame: { kind: "snapshot", venue: "combined", symbol: 14, sequence: 1, body } },
    ]);
  });

  test("고래 채널은 스냅샷과 뒤섞인 델타를 병합·정렬해 늦게 붙은 탭에 캐시 스냅샷으로 전달하고 reset으로 교체한다", () => {
    const WHALES: StreamRef = { channel: "whales", venue: "combined", symbol: WHALE_STREAM_SYMBOL };
    const e1 = { id: 1, at: 1_795_000_100, code: "005930", side: "buy" as const, price: 75_000, quantity: 2_000, amountWon: 150_000_000 };
    const s1 = { code: "005930", buyCount: 1, sellCount: 0, buyWon: 150_000_000, sellWon: 0, maxBuyWon: 150_000_000, maxSellWon: 0, lastPrice: 75_000, lastAt: 1_795_000_100 };
    const e2 = { id: 2, at: 1_795_000_050, code: "000660", side: "sell" as const, price: 180_000, quantity: 1_000, amountWon: 180_000_000 };
    const s2 = { code: "000660", buyCount: 0, sellCount: 1, buyWon: 0, sellWon: 180_000_000, maxBuyWon: 0, maxSellWon: 180_000_000, lastPrice: 180_000, lastAt: 1_795_000_050 };

    const a = new Tab();
    state(a, true, [WHALES]);
    openWith(a);
    socket().reply({ type: "subscribed", ...WHALES, symbolId: 10, epoch: 11 });
    socket().frame({ kind: "snapshot", venue: "combined", symbol: 10, sequence: 1, body: { channel: "whales", data: { reset: true, watchedCount: 2_650, events: [e1], summaries: [s1] } } });
    socket().frame({ kind: "delta", venue: "combined", symbol: 10, sequence: 2, body: { channel: "whales", data: { reset: false, watchedCount: 2_650, events: [e2], summaries: [s2] } } });

    const late = new Tab();
    state(late, true, [WHALES]);
    expect(late.events().at(-1)).toEqual({
      type: "frame",
      stream: WHALES,
      frame: {
        kind: "snapshot",
        venue: "combined",
        symbol: 10,
        sequence: 2,
        body: { channel: "whales", data: { reset: true, watchedCount: 2_650, events: [e1, e2], summaries: [s1, s2] } },
      },
    });

    socket().frame({ kind: "delta", venue: "combined", symbol: 10, sequence: 3, body: { channel: "whales", data: { reset: true, watchedCount: 2_700, events: [], summaries: [] } } });
    const afterReset = new Tab();
    state(afterReset, true, [WHALES]);
    expect(afterReset.events().at(-1)).toEqual({
      type: "frame",
      stream: WHALES,
      frame: {
        kind: "snapshot",
        venue: "combined",
        symbol: 10,
        sequence: 3,
        body: { channel: "whales", data: { reset: true, watchedCount: 2_700, events: [], summaries: [] } },
      },
    });
  });
});

describe("보조 원천", () => {
  const subscribedTab = () => {
    const a = new Tab();
    state(a, true, [TRADES]);
    openWith(a);
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    return a;
  };

  test("secondary를 받으면 live이고 원천 등급이 secondary다", () => {
    const a = subscribedTab();
    sourceState("secondary");
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: true, origin: "secondary", atMs: now });
  });

  test("모르는 상태 값은 끊김으로 본다", () => {
    const a = subscribedTab();
    sourceState("secondary");
    sourceState("tertiary");
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: now });
  });

  test("restored는 주 원천으로 돌아온 live다", () => {
    const a = subscribedTab();
    sourceState("secondary");
    sourceState("restored");
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: true, origin: "primary", atMs: now });
  });

  test("보조 원천 중에 합류하거나 다시 보이는 탭도 secondary를 받는다", () => {
    const a = subscribedTab();
    sourceState("secondary");
    const late = new Tab();
    state(late, true, [TRADES]);
    expect(late.events()).toEqual([
      { type: "subscribed", stream: TRADES },
      { type: "link", stream: TRADES, live: true, origin: "secondary", atMs: now },
    ]);
    state(a, false, [TRADES]);
    state(a, true, [TRADES]);
    expect(a.events().at(-1)).toEqual({ type: "link", stream: TRADES, live: true, origin: "secondary", atMs: now });
  });

  test("끊김 뒤 합류하는 탭에는 secondary를 알리지 않는다", () => {
    subscribedTab();
    sourceState("secondary");
    sourceState("interrupted");
    const late = new Tab();
    state(late, true, [TRADES]);
    expect(late.events()).toEqual([{ type: "subscribed", stream: TRADES }]);
  });

  test("소켓이 끊기고 다시 구독하면 주 원천으로 시작한다", () => {
    subscribedTab();
    sourceState("secondary");
    socket().on.close(1006);
    advance(RECONNECT_DELAYS_MS[0]);
    openWith(new Tab());
    socket().reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 12 });
    const late = new Tab();
    state(late, true, [TRADES]);
    expect(late.events().filter((e) => e.type === "link")).toEqual([]);
  });
});

describe("탭의 원천 스토어", () => {
  const OUTSIDE: StreamRef = { channel: "book", venue: "krx", symbol: "000660" };

  async function connected() {
    const h = createConnectedFeedHarness();
    const stop = h.feed.subscribe(TRADES, () => {});
    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    return { h, stop };
  }

  const send = (h: Awaited<ReturnType<typeof connected>>["h"], state: string) => h.reply({ type: "source", symbolId: 3, channel: "trades", venue: "combined", state } as unknown as FeedServerMessage);

  test("스트림마다 원천 등급을 둔다", async () => {
    const { h } = await connected();
    expect(feedOriginOf(TRADES)).toBe("primary");
    send(h, "secondary");
    expect(feedOriginOf(TRADES)).toBe("secondary");
    expect(feedOriginOf(OUTSIDE)).toBe("primary");
    send(h, "restored");
    expect(feedOriginOf(TRADES)).toBe("primary");
  });

  test("끊김은 secondary를 지운다", async () => {
    const { h } = await connected();
    send(h, "secondary");
    send(h, "interrupted");
    expect(feedOriginOf(TRADES)).toBe("primary");
  });

  test("구독을 끝내면 원천 등급을 잊는다", async () => {
    const { h, stop } = await connected();
    send(h, "secondary");
    stop();
    expect(useFeedOriginStore.getState().secondary.size).toBe(0);
  });

  test("숨기면 원천 등급을 비우고 다시 보일 때 서버가 알린 등급을 따른다", async () => {
    const { h } = await connected();
    send(h, "secondary");
    h.hide();
    expect(feedOriginOf(TRADES)).toBe("primary");
    h.show();
    h.reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    expect(feedOriginOf(TRADES)).toBe("primary");
    send(h, "secondary");
    expect(feedOriginOf(TRADES)).toBe("secondary");
  });
});
