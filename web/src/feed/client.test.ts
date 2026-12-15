import { describe, expect, test, vi } from "vitest";
import { HubFeed, type PageLife, type WorkerLink } from "./client";
import { createConnectedFeedHarness } from "./feedTestHarness";
import type { HubEvent, StreamRef, TabMessage, WorkerMessage } from "./protocol";
import { streamId } from "./protocol";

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

  test("가려지면 보이지 않는 상태를 보내고 숨김 중에도 하트비트를 유지하며, 떠나면 bye를 보내고 돌아오면 다시 알린다", () => {
    const h = harness();
    h.feed.subscribe(TRADES, () => {});
    h.hide();
    expect(h.posted.at(-1)).toEqual({ type: "state", visible: false, wants: [TRADES] });
    const beforeHiddenTick = h.posted.length;
    h.tick();
    expect(h.posted.length).toBe(beforeHiddenTick + 1);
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

  test("떠난 직후 숨김 전환이 뒤따라도 state를 다시 보내지 않고, 다시 보일 때만 복귀한다", () => {
    const h = harness();
    h.feed.subscribe(TRADES, () => {});
    h.leave();
    expect(h.posted.at(-1)).toEqual({ type: "bye" });
    const afterLeave = h.posted.length;
    h.hide();
    h.tick();
    expect(h.posted).toHaveLength(afterLeave);
    expect(h.posted.at(-1)).toEqual({ type: "bye" });
    h.show();
    expect(h.posted.at(-1)).toEqual({ type: "state", visible: true, wants: [TRADES] });
    const afterShow = h.posted.length;
    h.tick();
    expect(h.posted).toHaveLength(afterShow + 1);
    expect(h.posted.at(-1)).toEqual({ type: "state", visible: true, wants: [TRADES] });
  });

  test("떠난 직후 숨김 전환이 와도 숨김 유지 채널을 중복 구독하지 않고, 다시 보일 때만 재구독한다", async () => {
    const h = createConnectedFeedHarness();
    h.feed.subscribe(TRADES, () => {});
    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...TRADES, symbolId: 1, epoch: 1 });

    h.leave();
    h.hide();
    const subscribes = () => h.sent().filter((m) => m.type === "subscribe");
    expect(subscribes()).toEqual([{ type: "subscribe", ...TRADES }]);
    expect(h.hub.tabCount()).toBe(0);
    expect(h.hub.upstreamCount()).toBe(0);

    h.show();
    expect(subscribes()).toEqual([
      { type: "subscribe", ...TRADES },
      { type: "subscribe", ...TRADES },
    ]);
    expect(h.hub.tabCount()).toBe(1);
    expect(h.hub.upstreamCount()).toBe(1);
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
        frame: { kind: "cache", venue: "combined", symbol: 1, sequence: 3, body: { channel: "after_hours", data: { atMs: 1_000, totalAsk: 120, totalBid: 340 } } },
      },
    ]);

    h.send({ type: "event", event: { type: "link", stream: AFTER, live: false, atMs: 2_000, reason: "connection_limit" } });
    h.send({ type: "socket", open: false });
    const third: HubEvent[] = [];
    h.feed.subscribe(AFTER, (event) => third.push(event));
    expect(third).toEqual([{ type: "link", stream: AFTER, live: false, atMs: 2_000, reason: "connection_limit" }]);

    h.send({ type: "socket", open: true });
    h.send({ type: "event", event: { type: "rejected", stream: AFTER, reason: "subscription_limit" } });
    const fourth: HubEvent[] = [];
    h.feed.subscribe(AFTER, (event) => fourth.push(event));
    expect(fourth).toEqual([{ type: "rejected", stream: AFTER, reason: "subscription_limit" }]);
  });

  test("탭이 숨김으로 캐시를 비웠다가 동일 epoch subscribed만으로 복귀해도 같은 탭의 두 번째 창이 캐시 스냅샷을 받는다", async () => {
    const AFTER: StreamRef = { channel: "after_hours", venue: "combined", symbol: "005930" };
    const h = createConnectedFeedHarness();

    h.feed.subscribe(AFTER, () => {});
    await h.flush();
    h.open();
    const body = { channel: "after_hours" as const, data: { atMs: 1_000, totalAsk: 120, totalBid: 340 } };
    h.reply({ type: "subscribed", ...AFTER, symbolId: 12, epoch: 11 });
    h.push({ kind: "delta", venue: "combined", symbol: 12, sequence: 3, body });

    h.hide();
    h.show();
    h.reply({ type: "subscribed", ...AFTER, symbolId: 15, epoch: 11 });

    const second: HubEvent[] = [];
    h.feed.subscribe(AFTER, (event) => second.push(event));
    expect(second).toEqual([
      { type: "subscribed", stream: AFTER },
      { type: "frame", stream: AFTER, frame: { kind: "cache", venue: "combined", symbol: 15, sequence: 3, body } },
    ]);
  });

  test("하네스 flush는 고정 틱 수에 기대지 않고 여러 단계 비동기 입장권 응답이 끝날 때까지 기다린다", async () => {
    const h = createConnectedFeedHarness({
      ticket: async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        return { url: "wss://rt.example/v1/feed", ticket: "slow-ticket" };
      },
    });
    h.feed.subscribe(TRADES, () => {});
    await h.flush();
    h.open();
    expect(h.sent()).toEqual([{ type: "subscribe", ...TRADES }]);
  });

  test("단일 구독 체결 스트림은 탭에서 500건 캐시 복사를 0번 수행하고 두 번째 구독자가 붙으면 워커 캐시를 요청한다", async () => {
    const h = createConnectedFeedHarness();
    const first: HubEvent[] = [];
    const stopFirst = h.feed.subscribe(TRADES, (event) => first.push(event));
    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...TRADES, symbolId: 3, epoch: 11 });
    h.push({ kind: "snapshot", venue: "combined", symbol: 3, sequence: 1, body: { channel: "trades", data: [{ atMs: 1_000, price: 70_000, quantity: 1, side: "buy", venue: "krx" }] } });

    const sliceSpy = vi.spyOn(Array.prototype, "slice");
    for (let i = 0; i < 100; i++) {
      h.push({ kind: "delta", venue: "combined", symbol: 3, sequence: i + 2, body: { channel: "trades", data: [{ atMs: 2_000 + i, price: 70_100 + i, quantity: 1, side: "buy", venue: "krx" }] } });
    }
    expect(sliceSpy).not.toHaveBeenCalled();
    sliceSpy.mockRestore();

    const second: HubEvent[] = [];
    const stopSecond = h.feed.subscribe(TRADES, (event) => second.push(event));
    expect(second[0]).toEqual({ type: "subscribed", stream: TRADES });
    const replayed = second.find((event): event is Extract<HubEvent, { type: "frame" }> => event.type === "frame");
    expect(replayed?.frame.kind).toBe("cache");
    if (replayed?.frame.body.channel === "trades") {
      expect(replayed.frame.body.data).toHaveLength(101);
      expect(replayed.frame.body.data.at(-1)?.price).toBe(70_199);
    }
    stopFirst();
    stopSecond();
  });

  test("batch는 여러 구독·해지를 state 메시지 한 번으로 묶고 중첩 호출도 가장 바깥에서만 보낸다", () => {
    const h = harness();
    const QUOTE_A: StreamRef = { channel: "quote", venue: "combined", symbol: "005930" };
    const QUOTE_B: StreamRef = { channel: "quote", venue: "combined", symbol: "000660" };
    const before = states(h.posted).length;
    let stopA = () => {};
    let stopB = () => {};
    h.feed.batch(() => {
      stopA = h.feed.subscribe(QUOTE_A, () => {}, { tier: "watch" });
      h.feed.batch(() => {
        stopB = h.feed.subscribe(QUOTE_B, () => {}, { tier: "heatmap" });
      });
      expect(states(h.posted)).toHaveLength(before);
    });
    expect(states(h.posted)).toHaveLength(before + 1);
    expect(states(h.posted).at(-1)).toEqual({
      type: "state",
      visible: true,
      wants: [QUOTE_A, QUOTE_B],
      tiers: {
        [streamId(QUOTE_A)]: "watch",
        [streamId(QUOTE_B)]: "heatmap",
      },
    });
    h.feed.batch(() => {
      stopA();
      stopB();
    });
    expect(states(h.posted)).toHaveLength(before + 2);
    expect(states(h.posted).at(-1)).toEqual({ type: "state", visible: true, wants: [] });
  });

  test("같은 스트림의 여러 핸들러는 가장 높은 우선순위 tier를 대표로 보내고 tier가 바뀌면 즉시 state를 갱신한다", () => {
    const h = harness();
    const QUOTE: StreamRef = { channel: "quote", venue: "combined", symbol: "005930" };
    const stopHeat = h.feed.subscribe(QUOTE, () => {}, { tier: "heatmap" });
    expect(states(h.posted).at(-1)).toEqual({
      type: "state",
      visible: true,
      wants: [QUOTE],
      tiers: { [streamId(QUOTE)]: "heatmap" },
    });

    const stopScreener = h.feed.subscribe(QUOTE, () => {}, { tier: "screener" });
    expect(states(h.posted).at(-1)).toEqual({
      type: "state",
      visible: true,
      wants: [QUOTE],
      tiers: { [streamId(QUOTE)]: "screener" },
    });

    const stopWatch = h.feed.subscribe(QUOTE, () => {}, { tier: "watch" });
    expect(states(h.posted).at(-1)).toEqual({
      type: "state",
      visible: true,
      wants: [QUOTE],
      tiers: { [streamId(QUOTE)]: "watch" },
    });

    stopWatch();
    expect(states(h.posted).at(-1)).toEqual({
      type: "state",
      visible: true,
      wants: [QUOTE],
      tiers: { [streamId(QUOTE)]: "screener" },
    });

    stopScreener();
    expect(states(h.posted).at(-1)).toEqual({
      type: "state",
      visible: true,
      wants: [QUOTE],
      tiers: { [streamId(QUOTE)]: "heatmap" },
    });

    stopHeat();
    expect(states(h.posted).at(-1)).toEqual({ type: "state", visible: true, wants: [] });
  });
});
