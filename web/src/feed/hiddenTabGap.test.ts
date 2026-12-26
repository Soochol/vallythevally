import { describe, expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { FeedClientMessage } from "../api/generated/contract/FeedClientMessage";
import type { FeedFrame } from "../api/generated/contract/FeedFrame";
import type { ProgramRow } from "../api/generated/contract/ProgramRow";
import type { TradePrint } from "../api/generated/contract/TradePrint";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { BarsPage } from "../api/generated/BarsPage";
import { BarFeed, displayBars, type History } from "../chart/barFeed";
import { ChartMicroFeeds } from "../chart/microFeeds";
import type { IndicatorLayer } from "../chart/indicators/layer";
import { MicroIndicatorController } from "../chart/indicators/microFamily";
import { SAVED_CHART_BASE_SETTINGS, type IndicatorConfig } from "../chart/settings";
import type { ThemeTokens } from "../chart/theme";
import { createTodayBrokerFeed } from "../features/brokers/dayFeed";
import { PALETTE_HEX } from "../lib/colors";
import { shownVenue } from "../lib/venue";
import { encodeMarketBatch } from "../vault/engine/marketWireEncode.testkit";
import { ENGINE_VERSION } from "../vault/protocol";
import { HubFeed } from "./client";
import { EngineFeed } from "./direct/engineFeed";
import { EnginePort, type FrameMessageEvent, type WorkerPort } from "./enginePort";
import { encodeFeedFrame } from "./frame";
import { ACCOUNT_SYMBOL_QUOTA, FeedHub, type HubSocketEvents, type TabPort } from "./hub";
import { hubFeedRoute } from "./hubRoutes";
import { createFeedLossGate, recordFeedGap, type FeedLossDeps } from "./lossGate";
import type { FeedRequest, MarketSocketLike } from "./marketSocket";
import { type HubEvent, type QuoteTier, RECENT_PRINTS, RECENT_PROGRAM_ROWS, type StreamId, type StreamRef, TAB_HEARTBEAT_MS, TAB_SILENCE_MS, type WorkerMessage, streamId } from "./protocol";
import { directBarRoute, directFeedRoute, directQuoteSource } from "./router";
import { SeatWants, WANT_DEBOUNCE_MS, WANT_PRIORITY } from "./seats";

const START = Date.parse("2026-12-15T13:06:00+09:00");
const SERVER_IDLE_EVICT_MS = 30_000;
const LONG_HIDDEN_MS = 600_000;
const SYMBOL = "005930" as SymbolCode;
const OTHER_SYMBOL = "000660" as SymbolCode;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const TOKENS = {
  chartBg: "#000000",
  text: "#ffffff",
  text2: "#aaaaaa",
  text3: "#888888",
  line: "#333333",
  paneLine: "#444444",
  grid: "#222222",
  gridH: "#222222",
  daySep: "#222222",
  dayBand: "rgba(255,255,255,0.07)",
  raised: "#111111",
  onData: "#ffffff",
  accent: "#00ff00",
  accentInk: "#000000",
  warning: "#ebc470",
  warningSoft: "rgba(235, 196, 112, 0.14)",
  crosshair: "#666666",
  up: "#ff0000",
  down: "#0000ff",
  upVol: "#ff0000",
  downVol: "#0000ff",
  candleUp: "#ff0000",
  candleDown: "#0000ff",
  candleUpDim: "#4d0000",
  candleDownDim: "#00004d",
  candleUpVol: "#ff0000",
  candleDownVol: "#0000ff",
  candleUpVolDim: "#240000",
  candleDownVolDim: "#000024",
  seriesLine: "#ffffff",
  seriesFill: "#ffffff",
  fontFamily: "sans-serif",
  fontSize: 12,
  ind: {
    "ind-1": "#111111",
    "ind-2": "#222222",
    "ind-3": "#333333",
    "ind-4": "#444444",
    "ind-5": "#555555",
    "ind-6": "#666666",
    "ind-7": "#777777",
    "ind-8": "#888888",
    "ind-9": "#999999",
    "ind-10": "#aaaaaa",
    "ind-11": "#bbbbbb",
    "ind-12": "#cccccc",
    "ind-13": "#987949",
    "ind-14": "#e24701",
    "ind-15": "#7d77aa",
    "ind-16": "#ad7280",
    "ind-17": "#e6229c",
    "ind-18": "#518c00",
    "ind-19": "#058e6d",
    "ind-20": "#ffbcbc",
    "ind-21": "#f2d1ff",
    "ind-22": "#8661ff",
    "ind-23": "#ff1f6c",
    "ind-24": "#fe0132",
  },
  pal: PALETTE_HEX.dark,
  cmp: { 1: "#111111", 2: "#222222", 3: "#333333" },
} satisfies ThemeTokens;

type StreamKind = "trades" | "program" | "brokers";

interface ServerStreamState {
  epoch: number;
  idleSince: number | null;
  subscribed: boolean;
  seq: number;
  ring: { seq: number; body: FeedFrame["body"] }[];
  trades: TradePrint[];
  program: ProgramRow[];
  brokers: { atMs: number; sells: []; buys: { code: string; name: string; cumulativeQty: number; changeQty: number }[]; foreignNet: number; foreignChange: number } | null;
}

function createHubWorld() {
  let now = START;
  let timers: { at: number; run: () => void }[] = [];
  let on: HubSocketEvents | null = null;
  let emittedCount = 0;
  let nextEpoch = 11;
  const sentMessages: FeedClientMessage[] = [];
  const symbolIds: Record<StreamKind | "book" | "quote", number> = { trades: 3, program: 4, brokers: 5, book: 6, quote: 7 };
  const serverStreams: Record<StreamKind, ServerStreamState> = {
    trades: { epoch: nextEpoch++, idleSince: null, subscribed: false, seq: 0, ring: [], trades: [], program: [], brokers: null },
    program: { epoch: nextEpoch++, idleSince: null, subscribed: false, seq: 0, ring: [], trades: [], program: [], brokers: null },
    brokers: { epoch: nextEpoch++, idleSince: null, subscribed: false, seq: 0, ring: [], trades: [], program: [], brokers: null },
  };

  const sendBinary = (frame: FeedFrame) => {
    const bytes = encodeFeedFrame(frame);
    on!.binary(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  };

  const evictIdleStreams = () => {
    for (const kind of ["trades", "program", "brokers"] as const) {
      const s = serverStreams[kind];
      if (!s.subscribed && s.idleSince !== null && now - s.idleSince > SERVER_IDLE_EVICT_MS) {
        s.epoch = nextEpoch++;
        s.idleSince = null;
        if (kind === "brokers") {
          s.seq = 0;
          s.ring = [];
          s.brokers = null;
        }
      }
    }
  };

  const server = (text: string) => {
    const m = JSON.parse(text) as FeedClientMessage;
    sentMessages.push(m);
    evictIdleStreams();
    if (m.channel !== "trades" && m.channel !== "program" && m.channel !== "brokers") {
      if (m.type === "subscribe") {
        const id = m.channel === "book" ? symbolIds.book : symbolIds.quote;
        on!.text(JSON.stringify({ type: "subscribed", channel: m.channel, venue: m.venue, symbol: m.symbol, symbolId: id, epoch: 99 }));
      }
      return;
    }
    const s = serverStreams[m.channel];
    if (m.type === "unsubscribe") {
      s.subscribed = false;
      s.idleSince = now;
      return;
    }
    s.subscribed = true;
    s.idleSince = null;
    on!.text(JSON.stringify({ type: "subscribed", channel: m.channel, venue: m.venue, symbol: m.symbol, symbolId: symbolIds[m.channel], epoch: s.epoch }));
    if (s.seq === 0) return;
    const canResume = m.resumeAfter !== undefined && m.resumeEpoch === s.epoch && (m.resumeAfter === s.seq || (s.ring.length > 0 && s.ring[0]!.seq <= m.resumeAfter + 1));
    if (canResume && m.resumeAfter !== undefined) {
      for (const entry of s.ring) {
        if (entry.seq > m.resumeAfter) {
          sendBinary({ kind: "delta", venue: "combined", symbol: symbolIds[m.channel], sequence: entry.seq, body: entry.body });
        }
      }
      return;
    }
    if (m.channel === "trades" && s.trades.length > 0) {
      sendBinary({ kind: "snapshot", venue: "combined", symbol: symbolIds.trades, sequence: s.seq, body: { channel: "trades", data: s.trades.slice(-RECENT_PRINTS) } });
    } else if (m.channel === "program" && s.program.length > 0) {
      sendBinary({ kind: "snapshot", venue: "combined", symbol: symbolIds.program, sequence: s.seq, body: { channel: "program", data: s.program.slice(-RECENT_PROGRAM_ROWS) } });
    } else if (m.channel === "brokers" && s.brokers !== null) {
      sendBinary({ kind: "snapshot", venue: "combined", symbol: symbolIds.brokers, sequence: s.seq, body: { channel: "brokers", data: s.brokers } });
    }
  };

  const hub = new FeedHub({
    random: () => 0,
    connect: (_url, events) => {
      on = events;
      queueMicrotask(() => events.open());
      return { send: server, close: () => {} };
    },
    now: () => now,
    later: (run, ms) => {
      const t = { at: now + ms, run };
      timers.push(t);
      return () => {
        timers = timers.filter((x) => x !== t);
      };
    },
  });

  const emitTick = () => {
    evictIdleStreams();
    emittedCount++;
    const n = emittedCount;
    const print: TradePrint = { atMs: now, price: 70_000 + n, quantity: 10, side: "buy", venue: "krx", strengthCenti: 10_000 + n * 10 };
    const programRow: ProgramRow = {
      atMs: now,
      price: 70_000 + n,
      sellQty: 0,
      sellAmountMw: 0,
      buyQty: n * 100,
      buyAmountMw: n * 10,
      netQty: n * 100,
      netQtyChange: 100,
      netAmountMw: n * 10,
      netAmountChangeMw: 10,
    };
    const brokerState = {
      atMs: now,
      sells: [] as [],
      buys: [{ code: "036", name: "모건스탠리", cumulativeQty: n * 50, changeQty: 50 }],
      foreignNet: n * 50,
      foreignChange: 50,
    };

    const tStream = serverStreams.trades;
    tStream.seq++;
    tStream.trades.push(print);
    if (tStream.trades.length > RECENT_PRINTS) tStream.trades.shift();
    const tBody: FeedFrame["body"] = { channel: "trades", data: [print] };
    tStream.ring.push({ seq: tStream.seq, body: tBody });
    if (tStream.ring.length > 600) tStream.ring.shift();
    if (tStream.subscribed) sendBinary({ kind: "delta", venue: "combined", symbol: symbolIds.trades, sequence: tStream.seq, body: tBody });

    const pStream = serverStreams.program;
    pStream.seq++;
    pStream.program.push(programRow);
    if (pStream.program.length > RECENT_PROGRAM_ROWS) pStream.program.shift();
    const pBody: FeedFrame["body"] = { channel: "program", data: [programRow] };
    pStream.ring.push({ seq: pStream.seq, body: pBody });
    if (pStream.ring.length > 600) pStream.ring.shift();
    if (pStream.subscribed) sendBinary({ kind: "delta", venue: "combined", symbol: symbolIds.program, sequence: pStream.seq, body: pBody });

    const bStream = serverStreams.brokers;
    if (bStream.subscribed || bStream.idleSince !== null) {
      bStream.seq++;
      bStream.brokers = brokerState;
      const bBody: FeedFrame["body"] = { channel: "brokers", data: brokerState };
      bStream.ring = [{ seq: bStream.seq, body: bBody }];
      if (bStream.subscribed) sendBinary({ kind: "delta", venue: "combined", symbol: symbolIds.brokers, sequence: bStream.seq, body: bBody });
    }
  };

  const tabs: { feed: HubFeed; show: (next: boolean) => void; beat: () => void; freeze: (on: boolean) => void; leave: () => void }[] = [];
  const openTab = () => {
    let visible = true;
    let frozen = false;
    const changed: (() => void)[] = [];
    const leaves: (() => void)[] = [];
    let beat = () => {};
    let toTab: (m: WorkerMessage) => void = () => {};
    const port: TabPort = { post: (m) => toTab(m) };
    const feed = new HubFeed(
      { post: (m) => hub.receive(port, m), listen: (h) => void (toTab = h) },
      async () => ({ url: "ws://hub.test", ticket: "t", holder: "account" }),
      {
        visible: () => visible,
        onChange: (h) => void changed.push(h),
        onLeave: (h) => void leaves.push(h),
        every: (run) => void (beat = run),
      },
    );
    const tab = {
      feed,
      show: (next: boolean) => {
        visible = next;
        for (const h of changed) h();
      },
      beat: () => {
        if (!frozen) beat();
      },
      freeze: (next: boolean) => {
        frozen = next;
      },
      leave: () => {
        for (const h of leaves) h();
      },
    };
    tabs.push(tab);
    return tab;
  };

  const lossDeps: FeedLossDeps = {
    now: () => now / 1000,
    closedToday: () => undefined,
    offline: () => false,
    setTimer: () => 0,
    clearTimer: () => {},
    watch: () => () => {},
  };

  const run = (seconds: number, tickEvery = 5) => {
    for (let s = 1; s <= seconds; s++) {
      now += 1000;
      if (tickEvery > 0 && s % tickEvery === 0) emitTick();
      if (((now - START) / 1000) % (TAB_HEARTBEAT_MS / 1000) === 0) {
        for (const t of tabs) t.beat();
        hub.sweep();
      }
      for (const t of timers.filter((x) => x.at <= now)) {
        timers = timers.filter((x) => x !== t);
        t.run();
      }
    }
  };

  return { hub, openTab, run, emitTick, lossDeps, sentMessages, emittedCount: () => emittedCount, now: () => now };
}

function subscribeTape(tab: { feed: HubFeed }, kind: "trades" | "program", lossDeps: FeedLossDeps) {
  const gaps: string[] = [];
  const seen: number[] = [];
  const gate = createFeedLossGate(
    "s",
    (event) => {
      recordFeedGap(event, { open: (_at, cause) => void gaps.push(cause) });
      if (event.type === "feed_trades") seen.push(...event.trades.map((t) => t.price));
      if (event.type === "feed_program") seen.push(event.row.price ?? 0);
    },
    lossDeps,
  );
  const req: FeedRequest = kind === "trades" ? { kind: "trades", symbol: SYMBOL, venue: "combined" } : { kind: "program", symbol: SYMBOL };
  const stop = hubFeedRoute(tab.feed).subscribe(req, "s", (event) => gate.receive(event));
  return { gaps, seen, stop };
}

function missingFrom(seen: readonly number[], latestCount: number): number[] {
  const first = seen[0] ?? 70_001;
  const last = 70_000 + latestCount;
  const expected: number[] = [];
  for (let price = first; price <= last; price++) expected.push(price);
  return expected.filter((price) => !seen.includes(price));
}

describe("허브 경로 가린 탭 체결·프로그램 연속성", () => {
  describe.each(["trades", "program"] as const)("%s", (kind) => {
    test.each([
      ["10초 가림, 단독", 10, false, 5],
      ["50초 가림, 단독", 50, false, 5],
      ["50초 가림, 그동안 체결 없음", 50, false, 0],
      ["5분 가림, 단독", 300, false, 5],
      ["10초 가림, 다른 탭 같은 종목", 10, true, 5],
      ["50초 가림, 다른 탭 같은 종목", 50, true, 5],
      ["5분 가림, 다른 탭 같은 종목", 300, true, 5],
    ])("%s에서 끊김 줄 0개, 빠진 행 0개다", async (_label, hiddenSeconds, otherTab, tickEvery) => {
      const w = createHubWorld();
      w.emitTick();
      const a = w.openTab();
      const recA = subscribeTape(a, kind, w.lossDeps);
      if (otherTab) {
        const b = w.openTab();
        subscribeTape(b, kind, w.lossDeps);
      }
      await settle();
      w.run(30, 5);
      a.show(false);
      w.run(hiddenSeconds, tickEvery);
      a.show(true);
      await settle();
      w.run(20, 5);

      expect(recA.gaps).toEqual([]);
      expect(missingFrom(recA.seen, w.emittedCount())).toEqual([]);
      expect(recA.seen.length).toBe(new Set(recA.seen).size);
    });
  });

  test("호가와 관심종목 현재가만 쓰는 종목은 허브 경로에서 탭을 가리면 구독을 놓는다", async () => {
    const w = createHubWorld();
    const tab = w.openTab();
    tab.feed.subscribe({ channel: "book", venue: "combined", symbol: SYMBOL }, () => {});
    tab.feed.subscribe({ channel: "quote", venue: "combined", symbol: OTHER_SYMBOL }, () => {});
    await settle();
    expect(w.hub.upstreamCount()).toBe(2);

    tab.show(false);
    expect(w.hub.upstreamCount()).toBe(0);
    expect(w.sentMessages.filter((m) => m.type === "unsubscribe")).toEqual([
      { type: "unsubscribe", channel: "book", venue: "combined", symbol: SYMBOL },
      { type: "unsubscribe", channel: "quote", venue: "combined", symbol: OTHER_SYMBOL },
    ]);

    tab.show(true);
    expect(w.hub.upstreamCount()).toBe(2);
  });

  test("가린 탭의 종목 때문에 보이는 탭의 종목이 허브 100종목 몫에서 밀려나지 않는다", () => {
    let now = START;
    const sent: FeedClientMessage[] = [];
    const hub = new FeedHub({
      random: () => 0,
      connect: (_url, on) => {
        queueMicrotask(() => on.open());
        return { send: (text) => void sent.push(JSON.parse(text) as FeedClientMessage), close: () => {} };
      },
      now: () => now,
      later: () => () => {},
    });
    const makePort = () => {
      const events: HubEvent[] = [];
      const port: TabPort = {
        post: (m) => {
          if (m.type === "event") events.push(m.event);
        },
      };
      return { port, events };
    };
    const sym = (n: number) => String(n).padStart(6, "0") as SymbolCode;
    const hiddenTab = makePort();
    const visibleTab = makePort();
    const hiddenTrades: StreamRef[] = Array.from({ length: 50 }, (_, i) => ({ channel: "trades", venue: "combined", symbol: sym(i) }));
    const visibleQuotes: StreamRef[] = Array.from({ length: ACCOUNT_SYMBOL_QUOTA }, (_, i) => ({ channel: "quote", venue: "combined", symbol: sym(1000 + i) }));
    const tiers: Record<StreamId, QuoteTier> = {};
    for (const ref of visibleQuotes) tiers[streamId(ref)] = "heatmap";

    hub.receive(hiddenTab.port, { type: "state", visible: true, wants: hiddenTrades });
    hub.receive(hiddenTab.port, { type: "ticket", grant: { url: "ws://hub.test", ticket: "t", holder: "account" } });
    hub.receive(hiddenTab.port, { type: "state", visible: false, wants: hiddenTrades });
    hub.receive(visibleTab.port, { type: "state", visible: true, wants: visibleQuotes, tiers });

    expect(visibleTab.events.filter((e) => e.type === "rejected")).toEqual([]);
    const hiddenRejected = hiddenTab.events.filter((e) => e.type === "rejected" && e.reason === "subscription_limit");
    expect(hiddenRejected).toHaveLength(50);

    const visibleTab2 = makePort();
    const visibleSubset = visibleQuotes.slice(0, ACCOUNT_SYMBOL_QUOTA - 30);
    hub.receive(visibleTab.port, { type: "bye" });
    hub.receive(hiddenTab.port, { type: "state", visible: true, wants: hiddenTrades });
    hub.receive(visibleTab2.port, { type: "state", visible: true, wants: visibleSubset, tiers });
    expect(visibleTab2.events.filter((e) => e.type === "rejected")).toHaveLength(20);
    visibleTab2.events.length = 0;

    hub.receive(hiddenTab.port, { type: "state", visible: false, wants: hiddenTrades });
    expect(visibleTab2.events.filter((e) => e.type === "rejected")).toEqual([]);
    now += 1000;
  });

  test("닫혔거나 멈춰서 응답하지 않는 가린 탭은 정리되어 구독이 남지 않는다", async () => {
    const w = createHubWorld();
    const closedTab = w.openTab();
    closedTab.feed.subscribe({ channel: "trades", venue: "combined", symbol: SYMBOL }, () => {});
    closedTab.feed.subscribe({ channel: "program", venue: "combined", symbol: SYMBOL }, () => {});
    closedTab.feed.subscribe({ channel: "brokers", venue: "combined", symbol: SYMBOL }, () => {});
    await settle();
    closedTab.show(false);
    expect(w.hub.upstreamCount()).toBe(3);

    closedTab.leave();
    expect(w.hub.tabCount()).toBe(0);
    expect(w.hub.upstreamCount()).toBe(0);

    const frozenTab = w.openTab();
    frozenTab.feed.subscribe({ channel: "trades", venue: "combined", symbol: SYMBOL }, () => {});
    frozenTab.feed.subscribe({ channel: "program", venue: "combined", symbol: SYMBOL }, () => {});
    await settle();
    frozenTab.show(false);
    frozenTab.freeze(true);
    expect(w.hub.upstreamCount()).toBe(2);

    w.run(Math.ceil((TAB_SILENCE_MS + 10_000) / 1000), 0);
    expect(w.hub.tabCount()).toBe(0);
    expect(w.hub.upstreamCount()).toBe(0);
  });
});

describe("허브 경로 스냅샷 복구와 끊김 줄 판정", () => {
  test.each(["trades", "program"] as const)("%s 수신이 멈췄다 돌아오면 빠진 행 0개·10개를 중복 없이 시간순으로 채우고 끊김 줄을 띄우지 않는다", async (kind) => {
    const w = createHubWorld();
    w.emitTick();
    const keeper = w.openTab();
    subscribeTape(keeper, kind, w.lossDeps);
    const tab = w.openTab();
    const rec = subscribeTape(tab, kind, w.lossDeps);
    await settle();
    w.run(15, 5);
    const beforeZeroPause = rec.seen.slice();

    tab.show(false);
    tab.freeze(true);
    w.run(40, 0);
    tab.freeze(false);
    tab.show(true);
    await settle();
    expect(rec.gaps).toEqual([]);
    expect(rec.seen).toEqual(beforeZeroPause);

    tab.show(false);
    tab.freeze(true);
    w.run(50, 5);
    tab.freeze(false);
    tab.show(true);
    await settle();

    expect(rec.gaps).toEqual([]);
    expect(missingFrom(rec.seen, w.emittedCount())).toEqual([]);
    expect(rec.seen.length).toBe(beforeZeroPause.length + 10);
    for (let i = 1; i < rec.seen.length; i++) {
      expect(rec.seen[i]!).toBeGreaterThan(rec.seen[i - 1]!);
    }
  });

  test.each(["trades", "program"] as const)("%s 스냅샷으로 다 채우지 못하면(500건 초과 누락) 끊김 줄이 한 번 뜬다", async (kind) => {
    const w = createHubWorld();
    w.emitTick();
    const keeper = w.openTab();
    subscribeTape(keeper, kind, w.lossDeps);
    const tab = w.openTab();
    const rec = subscribeTape(tab, kind, w.lossDeps);
    await settle();
    w.run(10, 5);

    tab.show(false);
    tab.freeze(true);
    w.run(40, 0);
    for (let i = 0; i < 501; i++) w.emitTick();
    tab.freeze(false);
    tab.show(true);
    await settle();

    expect(rec.gaps).toEqual(["snapshot_resync"]);
  });
});

function createDirectRig() {
  let now = START;
  let hidden = false;
  let visHandler: (() => void) | null = null;
  let frameHandler: ((event: FrameMessageEvent) => void) | null = null;
  const timers = new Map<number, { at: number; run: () => void }>();
  let nextTimer = 1;
  const frameWindow = { postMessage: () => {} };
  let workerOnMsg: ((event: { readonly data: unknown }) => void) | null = null;
  let directSeats = new Set<string>();
  const seatListeners = new Set<() => void>();
  const wantCommands: (readonly string[])[] = [];

  const feed = new EngineFeed({
    now: () => now,
  });
  const workerPort: WorkerPort = {
    postMessage: (m: unknown) => {
      const msg = m as { type?: string; command?: { type?: string; symbols?: readonly string[]; held?: readonly string[] } };
      if (msg.type === "command" && msg.command?.type === "want_symbols") {
        wantCommands.push(msg.command.symbols ?? []);
        directSeats = new Set([...(msg.command.symbols ?? []), ...(msg.command.held ?? [])]);
        feed.setSeats(directSeats, true);
        for (const listener of seatListeners) listener();
      }
    },
    set onmessage(handler: ((event: { readonly data: unknown }) => void) | null) {
      workerOnMsg = handler;
    },
    start: () => {},
    close: () => {},
  };

  const port = new EnginePort({
    vault: { url: "https://vault.test/vault.html", origin: "https://vault.test" },
    mountFrame: () => ({ contentWindow: frameWindow, remove: () => {} }),
    listen: (handler) => {
      frameHandler = handler;
      return () => {};
    },
    setTimer: (run, ms) => {
      const id = nextTimer++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
    visibility: {
      hidden: () => hidden,
      onChange: (handler) => {
        visHandler = handler;
        return () => {};
      },
    },
  });
  port.subscribe({ market: (data) => feed.receiveMarket(data) });
  const wants = new SeatWants((symbols, held, windows) => port.setWants(symbols, held, windows), {
    setTimer: (run, ms) => {
      const id = nextTimer++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
  });

  port.start();
  frameHandler!({ origin: "https://vault.test", source: frameWindow as unknown as MessageEventSource, data: { type: "ready", status: { keys: 1, brokers: ["kiwoom"], connected: true } } });
  frameHandler!({ origin: "https://vault.test", source: frameWindow as unknown as MessageEventSource, data: { type: "engine_port", version: ENGINE_VERSION }, ports: [workerPort] });
  workerOnMsg!({ data: { type: "ready", version: ENGINE_VERSION } });

  const engine = {
    feed,
    presence: {
      direct: (symbol: string) => directSeats.has(symbol),
      subscribe: (listener: () => void) => {
        seatListeners.add(listener);
        return () => seatListeners.delete(listener);
      },
    },
    wants,
  };
  const routerDeps = {
    now: () => now,
    setTimer: (run: () => void, ms: number) => {
      const id = nextTimer++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimer: (handle: unknown) => {
      timers.delete(handle as number);
    },
  };
  const lossDeps: FeedLossDeps = {
    now: () => now / 1000,
    closedToday: () => undefined,
    offline: () => false,
    setTimer: () => 0,
    clearTimer: () => {},
    watch: () => () => {},
  };

  return {
    port,
    engine,
    routerDeps,
    lossDeps,
    wantCommands,
    hasSeat: (symbol: string) => directSeats.has(symbol),
    giveSeats: (symbols: readonly string[]) => {
      directSeats = new Set(symbols);
      feed.setSeats(directSeats, true);
      for (const listener of [...seatListeners]) listener();
    },
    now: () => now,
    setHidden: (next: boolean) => {
      hidden = next;
      visHandler?.();
    },
    advance: (ms: number) => {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.run();
        }
      }
    },
    pushMarket: (items: Parameters<typeof encodeMarketBatch>[0]) => {
      workerOnMsg!({ data: { type: "market_bin", buffer: encodeMarketBatch(items) } });
    },
  };
}

describe("직결 경로 가린 탭 자리 유지와 반납", () => {
  test.each(["trades", "program", "brokers"] as const)("직결 %s 종목은 60초 넘게 가려도 자리를 반납하지 않고 끊김·누락이 0이다", async (kind) => {
    const r = createDirectRig();
    const route = directFeedRoute(r.engine, { handles: () => true, subscribe: () => () => {} }, r.routerDeps);
    const gaps: string[] = [];
    const seen: number[] = [];
    const gate = createFeedLossGate(
      "d1",
      (event) => {
        recordFeedGap(event, { open: (_at, cause) => void gaps.push(cause) });
        if (event.type === "feed_trades") seen.push(...event.trades.map((t) => t.price));
        if (event.type === "feed_program") seen.push(event.row.price ?? 0);
        if (event.type === "feed_brokers") seen.push(event.brokers.foreignEstNetQty ?? 0);
      },
      r.lossDeps,
    );
    const req: FeedRequest = kind === "trades" ? { symbol: SYMBOL, kind: "trades", venue: "combined" } : { symbol: SYMBOL, kind };
    route.subscribe(req, "d1", (event) => gate.receive(event));
    r.advance(WANT_DEBOUNCE_MS);
    await settle();
    expect(r.hasSeat(SYMBOL)).toBe(true);

    const pushSample = (val: number) => {
      if (kind === "trades") r.pushMarket([{ type: "trades", symbol: SYMBOL, venue: "combined", prints: [{ atMs: r.now(), price: val, quantity: 1, side: "buy", venue: "krx" }] }]);
      else if (kind === "program") r.pushMarket([{ type: "program", symbol: SYMBOL, rows: [{ atMs: r.now(), price: val, sellQty: 0, sellAmountMw: 0, buyQty: val, buyAmountMw: 1, netQty: val, netQtyChange: 1, netAmountMw: 1, netAmountChangeMw: 1 }] }]);
      else r.pushMarket([{ type: "brokers", symbol: SYMBOL, state: { atMs: r.now(), sells: [], buys: [{ code: "001", name: "키움", cumulativeQty: val, changeQty: 1 }], foreignNet: val, foreignChange: 1 } }]);
    };

    pushSample(101);
    r.setHidden(true);
    r.advance(LONG_HIDDEN_MS + 10_000);
    expect(r.hasSeat(SYMBOL)).toBe(true);
    pushSample(102);
    r.advance(60_000);
    pushSample(103);
    r.setHidden(false);
    r.advance(WANT_DEBOUNCE_MS);
    await settle();

    expect(gaps).toEqual([]);
    expect(seen).toEqual([101, 102, 103]);
  });

  test("직결 경로에서 호가와 관심종목 현재가만 쓰는 종목도 오래 가려도 자리를 지킨다", async () => {
    const r = createDirectRig();
    const feedRoute = directFeedRoute(r.engine, { handles: () => true, subscribe: () => () => {} }, r.routerDeps);
    const quoteSource = directQuoteSource(r.engine, null, r.routerDeps);
    const links: boolean[] = [];

    feedRoute.subscribe({ symbol: OTHER_SYMBOL, kind: "book", venue: "combined" }, "b1", () => {});
    quoteSource.subscribe({ channel: "quote", venue: "combined", symbol: "035420" as SymbolCode }, (event) => void (event.type === "link" && links.push(event.live)), { priority: WANT_PRIORITY.watch });
    r.advance(WANT_DEBOUNCE_MS);
    await settle();

    r.setHidden(true);
    r.advance(LONG_HIDDEN_MS);
    expect(r.hasSeat(OTHER_SYMBOL)).toBe(true);
    expect(r.hasSeat("035420")).toBe(true);
    r.setHidden(false);
    expect(links).toEqual([]);
  });

  test("다른 화면에 갔다 돌아온 창은 허브를 거치지 않고 그동안 받은 최신 값으로 이어진다", async () => {
    const r = createDirectRig();
    const hub: string[] = [];
    const route = directFeedRoute(r.engine, { handles: () => true, subscribe: (request) => { hub.push(request.symbol); return () => {}; } }, r.routerDeps);
    const request: FeedRequest = { symbol: SYMBOL, kind: "book", venue: "combined" };
    const pushBook = (price: number) => r.pushMarket([{ type: "book", symbol: SYMBOL, venue: "combined", state: { atMs: r.now(), asks: [{ price, quantity: 1 }], bids: [], totalAskQuantity: 1, totalBidQuantity: 0, expected: null } }]);
    const leave = route.subscribe(request, "t1", () => {});
    r.advance(WANT_DEBOUNCE_MS);
    await settle();
    pushBook(101);
    leave();
    r.advance(LONG_HIDDEN_MS);
    expect(r.hasSeat(SYMBOL)).toBe(true);
    pushBook(102);
    hub.length = 0;

    const seen: (number | undefined)[] = [];
    route.subscribe(request, "t2", (event) => {
      if (event.type === "feed_book") seen.push(event.book.asks[0]?.price);
    });
    await settle();
    pushBook(103);
    expect(hub).toEqual([]);
    expect(seen).toEqual([102, 103]);
  });
});

async function directMinuteCharts(chartCount: number) {
  const r = createDirectRig();
  const traded: Bar[] = [];
  let price = 70_000;
  let latestPages = 0;
  const trade = () => {
    const t = Math.floor(r.now() / 60_000) * 60;
    const last = traded.at(-1);
    price += 1;
    if (last?.t === t) traded[traded.length - 1] = { ...last, h: price, c: price, v: last.v + 1 };
    else traded.push({ t, o: price, h: price, l: price, c: price, v: 1 });
    if (r.hasSeat(SYMBOL)) r.pushMarket([{ type: "trades", symbol: SYMBOL, venue: "combined", prints: [{ atMs: r.now(), price, quantity: 1, side: "buy", venue: "krx" }] }]);
  };
  const past = async (q: { readonly limit?: number }): Promise<BarsPage> => {
    if (q.limit !== 1) latestPages += 1;
    return { symbol: SYMBOL, venue: "combined", period: "1m", bars: traded.slice(0, -1), current: traded.at(-1) ?? null, nextBefore: null, seq: null };
  };
  trade();
  const route = directBarRoute(r.engine, { handles: () => true, subscribe: () => () => {} }, past, r.routerDeps);
  const shown: History[] = [];
  for (let chart = 0; chart < chartCount; chart++) {
    const keep = (history: History) => void (shown[chart] = history);
    const feed = new BarFeed(
      past,
      { reset: keep, prepended: keep, live: keep, confirmed: keep, failed: () => {}, olderFailed: () => {}, subError: () => {} },
      { subscribe: (key, handler) => route.subscribe(key, `c${chart}`, handler) },
    );
    feed.open({ symbol: SYMBOL, venue: "combined", period: "1m" });
  }
  await settle();
  const run = async (seconds: number) => {
    for (let second = 0; second < seconds; second++) {
      r.advance(1000);
      trade();
      await settle();
    }
  };
  return {
    rig: r,
    run,
    latestPages: () => latestPages,
    expectNoMissingBars: () => {
      for (const history of shown) expect(displayBars(history).map((bar) => bar.t)).toEqual(traded.map((bar) => bar.t));
    },
  };
}

describe("직결 분봉 차트의 빈 구간", () => {
  test("60초 넘게 가려도 자리를 지켜 돌아왔을 때 빠진 봉도 다시 받기도 없다", async () => {
    const c = await directMinuteCharts(1);
    await c.run(10);
    c.rig.setHidden(true);
    await c.run(LONG_HIDDEN_MS / 1000 + 70);
    expect(c.rig.hasSeat(SYMBOL)).toBe(true);
    c.rig.setHidden(false);
    await c.run(5);
    c.expectNoMissingBars();
    expect(c.latestPages()).toBe(1);
  });

  test("직결 자리를 잃은 동안 분이 바뀌면 되찾은 뒤 차트마다 한 번만 다시 받아 빠진 봉을 채운다", async () => {
    const charts = 3;
    const c = await directMinuteCharts(charts);
    await c.run(10);
    expect(c.latestPages()).toBe(charts);
    c.rig.giveSeats([]);
    await c.run(130);
    c.rig.giveSeats([SYMBOL]);
    await c.run(10);
    c.expectNoMissingBars();
    expect(c.latestPages()).toBe(charts * 2);
  });
});

describe("실시간 거래원 창과 차트 지표 가린 탭 검증", () => {
  test("실시간만 쓰는 거래원 창은 50초 가렸다가 돌아와도 끊김 표시가 없고 마지막 값이 최신이다", async () => {
    const w = createHubWorld();
    w.emitTick();
    const tab = w.openTab();
    const route = hubFeedRoute(tab.feed);
    const frames: (() => void)[] = [];
    const brokerFeed = createTodayBrokerFeed(SYMBOL, {
      fetchDay: async () => ({ symbol: SYMBOL, date: "20261215", source: "none", cursor: "", reset: false, live: true, snapshots: [], gaps: [] }),
      subscribeLive: (code, listener) => {
        const gate = createFeedLossGate("b1", listener, w.lossDeps);
        return route.subscribe({ symbol: code, kind: "brokers" }, "b1", (event) => gate.receive(event));
      },
      setTimer: () => 0,
      clearTimer: () => {},
      requestFrame: (fn) => {
        frames.push(fn);
        return frames.length;
      },
      cancelFrame: () => {},
      isDocumentVisible: () => true,
      onVisibilityChange: () => () => {},
    });

    brokerFeed.configure({ date: "20261215", enabled: true, active: true });
    await settle();
    await settle();
    w.run(10, 5);
    for (const run of frames.splice(0)) run();

    tab.show(false);
    w.run(50, 5);
    tab.show(true);
    await settle();
    for (const run of frames.splice(0)) run();

    const snap = brokerFeed.snapshot();
    expect(snap.mode).toBe("live");
    expect(snap.state.gapPending).toBe(false);
    expect(snap.state.grid.gapBefore.every((gap) => !gap)).toBe(true);
    expect(snap.state.grid.snapshots.at(-1)?.foreignEstNetQty).toBe(w.emittedCount() * 50);
    brokerFeed.dispose();
  });

  test("차트 지표(체결 CVD, 체결 속도, 프로그램, 외국계)는 50초 가린 경우와 계속 본 경우의 값이 같다", async () => {
    const w = createHubWorld();
    w.emitTick();
    const t0 = Math.floor(START / 1000) as UnixSeconds;
    const t1 = (t0 + 60) as UnixSeconds;
    const bars: Bar[] = [
      { t: t0, o: 70_000, h: 70_100, l: 70_000, c: 70_050, v: 100 },
      { t: t1, o: 70_050, h: 70_200, l: 70_050, c: 70_150, v: 200 },
    ];
    const configs: IndicatorConfig[] = [
      { id: "cvd", spec: { kind: "tickCvd", showWhale: true, showLarge: true, showMid: true, showRetail: true }, panel: "p1", visible: true, style: { colors: ["ind-1", "ind-2", "ind-3", "ind-4"], width: 1 } },
      { id: "tv", spec: { kind: "tapeVelocity", metric: "tps", showStrength: true }, panel: "p2", visible: true, style: { colors: ["ind-5", "ind-6"], width: 1 } },
      { id: "pg", spec: { kind: "programFlow", view: "area", displayMode: "histogram", aggregation: "cumulative", unit: "eok", showShare: true }, panel: "p3", visible: true, style: { colors: ["ind-7", "ind-8"], width: 1 } },
      { id: "fb", spec: { kind: "foreignBrokerFlow", view: "lineOscillator", source: "auto", displayMode: "both" }, panel: "p4", visible: true, style: { colors: ["ind-9", "ind-10"], width: 1 } },
    ];

    const mountChart = () => {
      const tab = w.openTab();
      const route = hubFeedRoute(tab.feed);
      const controller = new MicroIndicatorController(
        {
          bars: () => bars,
          tokens: () => TOKENS,
          configs: () => configs,
          onTickCvdChanged: () => {},
          onProgramChanged: () => {},
          onTapeVelocityChanged: () => {},
          onForeignBrokerChanged: () => {},
        },
        {
          fetchTickCvd: async () => ({ symbol: SYMBOL, period: "1m", state: "ready", points: [] }),
          fetchProgramSeries: async () => ({ symbol: SYMBOL, period: "1m", state: "ready", points: [] }),
          fetchTapeVelocity: async () => ({ symbol: SYMBOL, period: "1m", state: "ready", points: [] }),
          fetchForeignBrokerSeries: async () => ({ symbol: SYMBOL, period: "1m", state: "ready", points: [] }),
        },
      );
      controller.setTarget({ symbol: SYMBOL, period: "1m" }, true);
      const socket = {
        subscribeFeed: (request: FeedRequest, handler: (event: unknown) => void) => {
          const gate = createFeedLossGate("m1", handler as never, w.lossDeps);
          return route.subscribe(request, "m1", (event) => gate.receive(event));
        },
      } as unknown as MarketSocketLike;
      const layer = {
        setMicroLive: (on: boolean) => controller.setLiveEnabled(on),
        applyLiveTrades: (s: SymbolCode, trades: never) => controller.applyLiveTrades(s, trades),
        applyLiveProgram: (s: SymbolCode, row: never) => controller.applyLiveProgram(s, row),
        applyLiveBrokers: (s: SymbolCode, brokers: never) => controller.applyLiveBrokers(s, brokers),
      } as unknown as IndicatorLayer;
      const feeds = new ChartMicroFeeds(socket, layer, () => false);
      feeds.sync(
        {
          symbol: SYMBOL,
          venue: shownVenue(SYMBOL, "combined", undefined),
          period: "1m",
          info: undefined,
          settings: { ...SAVED_CHART_BASE_SETTINGS, indicators: configs, panels: [] },
        },
        true,
        true,
      );
      return { tab, controller, feeds };
    };

    const alwaysVisible = mountChart();
    const hiddenTab = mountChart();
    await settle();
    w.run(20, 5);
    hiddenTab.tab.show(false);
    w.run(50, 5);
    hiddenTab.tab.show(true);
    await settle();
    w.run(10, 5);

    const snapshotOf = (ctrl: MicroIndicatorController) => ({
      cvd0: ctrl.cvdPointAt(t0),
      cvd1: ctrl.cvdPointAt(t1),
      tape0: ctrl.tapePointAt(t0),
      tape1: ctrl.tapePointAt(t1),
      program0: ctrl.programPointAt(t0),
      program1: ctrl.programPointAt(t1),
      foreignBroker0: ctrl.foreignBrokerPointAt(t0),
      foreignBroker1: ctrl.foreignBrokerPointAt(t1),
    });

    expect(snapshotOf(hiddenTab.controller)).toEqual(snapshotOf(alwaysVisible.controller));
    alwaysVisible.feeds.stop();
    hiddenTab.feeds.stop();
  });
});
