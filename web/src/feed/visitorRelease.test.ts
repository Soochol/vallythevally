import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FeedClientMessage } from "../api/generated/contract/FeedClientMessage";
import { HubFeed } from "./client";
import { FeedHub, type TabPort } from "./hub";
import type { StreamRef, WorkerMessage } from "./protocol";
import { VISITOR_HIDDEN_RELEASE_MS } from "./start";

const TRADES: StreamRef = { channel: "trades", venue: "combined", symbol: "005930" };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function browser() {
  const sockets: { sent: FeedClientMessage[]; closed: boolean }[] = [];
  const hub = new FeedHub({
    random: () => 0,
    connect: (_url, on) => {
      const socket = { sent: [] as FeedClientMessage[], closed: false };
      sockets.push(socket);
      queueMicrotask(() => on.open());
      return { send: (text) => void socket.sent.push(JSON.parse(text) as FeedClientMessage), close: () => void (socket.closed = true) };
    },
    now: () => Date.now(),
    later: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  const openTab = () => {
    let visible = true;
    const changed: (() => void)[] = [];
    let toTab: (message: WorkerMessage) => void = () => {};
    const port: TabPort = { post: (message) => toTab(message) };
    const feed = new HubFeed(
      { post: (message) => hub.receive(port, message), listen: (handler) => void (toTab = handler) },
      async () => ({ url: "ws://hub.test", ticket: "t", holder: "account" }),
      { visible: () => visible, onChange: (handler) => void changed.push(handler), onLeave: () => {}, every: (run, ms) => void setInterval(run, ms) },
      {
        afterMs: VISITOR_HIDDEN_RELEASE_MS,
        later: (run, ms) => {
          const timer = setTimeout(run, ms);
          return () => clearTimeout(timer);
        },
      },
    );
    feed.subscribe(TRADES, () => {});
    return {
      feed,
      show: (next: boolean) => {
        visible = next;
        for (const handler of changed) handler();
      },
    };
  };
  return { sockets, hub, openTab };
}

const elapse = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("방문자 탭이 오래 가려지면 연결을 놓는다", () => {
  test("10분 전까지는 구독을 두고, 10분이 지나면 연결을 닫고, 다시 보이면 새로 잇는다", async () => {
    const { sockets, hub, openTab } = browser();
    const tab = openTab();
    await elapse(0);
    tab.show(false);

    await elapse(VISITOR_HIDDEN_RELEASE_MS - 1);
    expect(sockets[0]?.closed).toBe(false);
    expect(hub.upstreamCount()).toBe(1);

    await elapse(1);
    expect(sockets[0]?.closed).toBe(true);
    expect(hub.upstreamCount()).toBe(0);

    await elapse(VISITOR_HIDDEN_RELEASE_MS);
    expect(sockets).toHaveLength(1);

    tab.show(true);
    await elapse(0);
    expect(sockets).toHaveLength(2);
    expect(sockets[1]?.sent).toEqual([{ type: "subscribe", ...TRADES }]);
  });

  test("10분 안에 돌아오면 같은 연결을 계속 쓰고 시간은 처음부터 다시 잰다", async () => {
    const { sockets, openTab } = browser();
    const tab = openTab();
    await elapse(0);
    tab.show(false);
    await elapse(VISITOR_HIDDEN_RELEASE_MS - 1);
    tab.show(true);
    tab.show(false);
    await elapse(VISITOR_HIDDEN_RELEASE_MS - 1);

    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.closed).toBe(false);
  });

  test("같은 브라우저의 다른 탭이 보이면 그 탭의 연결은 남는다", async () => {
    const { sockets, hub, openTab } = browser();
    const hidden = openTab();
    openTab();
    await elapse(0);
    hidden.show(false);
    await elapse(VISITOR_HIDDEN_RELEASE_MS);

    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.closed).toBe(false);
    expect(hub.upstreamCount()).toBe(1);
  });
});

describe("방문자 범위가 실시간이 아니면 연결을 닫는다", () => {
  test("닫으면 연결을 끊고, 하트비트와 다시 보임은 되살리지 않으며, 열면 새로 잇는다", async () => {
    const { sockets, hub, openTab } = browser();
    const tab = openTab();
    await elapse(0);

    tab.feed.close();
    expect(sockets[0]?.closed).toBe(true);
    expect(hub.upstreamCount()).toBe(0);

    tab.show(false);
    tab.show(true);
    tab.feed.subscribe({ ...TRADES, channel: "book" }, () => {});
    await elapse(VISITOR_HIDDEN_RELEASE_MS);
    expect(sockets).toHaveLength(1);
    expect(hub.upstreamCount()).toBe(0);

    tab.feed.open();
    await elapse(0);
    expect(sockets).toHaveLength(2);
    expect(sockets[1]?.sent).toEqual([{ type: "subscribe", ...TRADES }, { type: "subscribe", ...TRADES, channel: "book" }]);
  });

  test("닫은 탭이 있어도 아직 닫지 않은 탭의 연결은 남는다", async () => {
    const { sockets, hub, openTab } = browser();
    const closing = openTab();
    openTab();
    await elapse(0);

    closing.feed.close();

    expect(sockets[0]?.closed).toBe(false);
    expect(hub.upstreamCount()).toBe(1);
  });
});
