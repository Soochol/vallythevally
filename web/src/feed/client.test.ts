import { describe, expect, test } from "vitest";
import type { FeedFrame } from "../api/generated/contract/FeedFrame";
import type { FeedServerMessage } from "../api/generated/contract/FeedServerMessage";
import { HubFeed, type PageLife, type WorkerLink } from "./client";
import { encodeFeedFrame } from "./frame";
import { FeedHub, type HubSocketEvents, type TabPort } from "./hub";
import type { HubEvent, StreamRef, TabMessage, WorkerMessage } from "./protocol";

const TRADES: StreamRef = { channel: "trades", venue: "combined", symbol: "005930" };
const BOOK: StreamRef = { channel: "book", venue: "combined", symbol: "005930" };

function harness() {
  const posted: TabMessage[] = [];
  let toTab: (message: WorkerMessage) => void = () => {};
  const link: WorkerLink = { post: (m) => posted.push(m), listen: (handler) => (toTab = handler) };
  let visible = true;
  const hooks: { change: (() => void)[]; leave: (() => void)[]; tick: (() => void)[] } = { change: [], leave: [], tick: [] };
  const page: PageLife = { visible: () => visible, onChange: (h) => hooks.change.push(h), onLeave: (h) => hooks.leave.push(h), every: (run) => hooks.tick.push(run) };
  let tickets = 0;
  const feed = new HubFeed(link, async () => ({ url: "wss://rt.example/v1/feed", ticket: `t${++tickets}` }), page);
  return {
    feed,
    posted,
    send: (m: WorkerMessage) => toTab(m),
    hide: () => {
      visible = false;
      for (const h of hooks.change) h();
    },
    show: () => {
      visible = true;
      for (const h of hooks.change) h();
    },
    leave: () => hooks.leave.forEach((h) => h()),
    tick: () => hooks.tick.forEach((h) => h()),
    tickets: () => tickets,
  };
}

const states = (posted: TabMessage[]) => posted.filter((m) => m.type === "state");

describe("탭 쪽 시세 허브", () => {
  test("같은 스트림을 여러 창이 봐도 워커에는 한 번만 알린다", () => {
    const h = harness();
    const stopA = h.feed.subscribe(TRADES, () => {});
    const stopB = h.feed.subscribe(TRADES, () => {});
    h.feed.subscribe(BOOK, () => {});
    expect(states(h.posted).map((m) => m.wants)).toEqual([[], [TRADES], [TRADES, BOOK]]);
    stopA();
    expect(states(h.posted)).toHaveLength(3);
    stopB();
    expect(states(h.posted).at(-1)).toEqual({ type: "state", visible: true, wants: [BOOK] });
  });

  test("가려지면 보이지 않는 상태를, 떠나면 bye를 보내고 돌아오면 다시 알린다", () => {
    const h = harness();
    h.feed.subscribe(TRADES, () => {});
    h.hide();
    expect(h.posted.at(-1)).toEqual({ type: "state", visible: false, wants: [TRADES] });
    h.leave();
    expect(h.posted.at(-1)).toEqual({ type: "bye" });
    h.tick();
    expect(h.posted.at(-1)).toEqual({ type: "bye" });
    h.show();
    expect(h.posted.at(-1)).toEqual({ type: "state", visible: true, wants: [TRADES] });
    h.tick();
    expect(h.posted.at(-1)).toEqual({ type: "state", visible: true, wants: [TRADES] });
  });

  test("워커가 입장권을 물으면 한 번만 받아 돌려준다", async () => {
    const h = harness();
    h.send({ type: "need_ticket" });
    h.send({ type: "need_ticket" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.tickets()).toBe(1);
    expect(h.posted.filter((m) => m.type === "ticket")).toEqual([{ type: "ticket", grant: { url: "wss://rt.example/v1/feed", ticket: "t1" } }]);
  });

  test("사건은 그 스트림을 구독한 창에만 간다", () => {
    const h = harness();
    const trades: HubEvent[] = [];
    const book: HubEvent[] = [];
    h.feed.subscribe(TRADES, (e) => trades.push(e));
    h.feed.subscribe(BOOK, (e) => book.push(e));
    h.send({ type: "event", event: { type: "subscribed", stream: TRADES } });
    expect([trades.length, book.length]).toEqual([1, 0]);
    const opens: boolean[] = [];
    h.feed.watchSocket((open) => opens.push(open));
    h.send({ type: "socket", open: true });
    h.send({ type: "socket", open: true });
    expect(opens).toEqual([false, true]);
  });

  test("같은 탭에서 두 번째 창이 이미 구독 중인 스트림에 붙으면 subscribed·캐시 스냅샷·끊김 사유를 즉시 재전달한다", () => {
    const h = harness();
    const AFTER: StreamRef = { channel: "after_hours", venue: "combined", symbol: "005930" };
    const first: HubEvent[] = [];
    const second: HubEvent[] = [];
    h.feed.subscribe(AFTER, (event) => first.push(event));
    h.send({ type: "socket", open: true });
    h.send({ type: "event", event: { type: "subscribed", stream: AFTER } });
    h.send({
      type: "event",
      event: {
        type: "frame",
        stream: AFTER,
        frame: { kind: "delta", venue: "combined", symbol: 1, sequence: 3, body: { channel: "after_hours", data: { atMs: 1_000, totalAsk: 120, totalBid: 340 } } },
      },
    });

    h.feed.subscribe(AFTER, (event) => second.push(event));
    expect(second).toEqual([
      { type: "subscribed", stream: AFTER },
      {
        type: "frame",
        stream: AFTER,
        frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 3, body: { channel: "after_hours", data: { atMs: 1_000, totalAsk: 120, totalBid: 340 } } },
      },
    ]);

    h.send({ type: "event", event: { type: "link", stream: AFTER, live: false, atMs: 2_000, reason: "connection_limit" } });
    h.send({ type: "socket", open: false });
    const third: HubEvent[] = [];
    h.feed.subscribe(AFTER, (event) => third.push(event));
    expect(third).toEqual([{ type: "link", stream: AFTER, live: false, atMs: 2_000, reason: "connection_limit" }]);
  });

  test("탭이 숨김으로 캐시를 비웠다가 동일 epoch subscribed만으로 복귀해도 같은 탭의 두 번째 창이 캐시 스냅샷을 받는다", async () => {
    const AFTER: StreamRef = { channel: "after_hours", venue: "combined", symbol: "005930" };
    let socketEvents: HubSocketEvents | null = null;
    const hub = new FeedHub({
      connect: (_url, on) => {
        socketEvents = on;
        return { send: () => {}, close: () => {} };
      },
      now: () => 1_000_000,
      later: () => () => {},
    });
    let toTab: (message: WorkerMessage) => void = () => {};
    const port: TabPort = { post: (message) => toTab(message) };
    const worker: WorkerLink = {
      post: (message) => hub.receive(port, message),
      listen: (handler) => {
        toTab = handler;
      },
    };
    let visible = true;
    const onChange: (() => void)[] = [];
    const page: PageLife = {
      visible: () => visible,
      onChange: (handler) => onChange.push(handler),
      onLeave: () => {},
      every: () => {},
    };
    const feed = new HubFeed(worker, async () => ({ url: "wss://rt.example/v1/feed", ticket: "t1" }), page);

    feed.subscribe(AFTER, () => {});
    await Promise.resolve();
    socketEvents!.open();
    const reply = (message: FeedServerMessage) => socketEvents!.text(JSON.stringify(message));
    const push = (frame: FeedFrame) => {
      const bytes = encodeFeedFrame(frame);
      socketEvents!.binary(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    };
    const body = { channel: "after_hours" as const, data: { atMs: 1_000, totalAsk: 120, totalBid: 340 } };
    reply({ type: "subscribed", ...AFTER, symbolId: 12, epoch: 11 });
    push({ kind: "delta", venue: "combined", symbol: 12, sequence: 3, body });

    visible = false;
    for (const handler of onChange) handler();
    visible = true;
    for (const handler of onChange) handler();
    reply({ type: "subscribed", ...AFTER, symbolId: 15, epoch: 11 });

    const second: HubEvent[] = [];
    feed.subscribe(AFTER, (event) => second.push(event));
    expect(second).toEqual([
      { type: "subscribed", stream: AFTER },
      { type: "frame", stream: AFTER, frame: { kind: "snapshot", venue: "combined", symbol: 15, sequence: 3, body } },
    ]);
  });
});
