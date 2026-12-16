import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Connection } from "../api/connection";
import type { Quote } from "../api/generated/Quote";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { HubFeed, type PageLife } from "../feed/client";
import { MarketSocket } from "../feed/marketSocket";
import type { HubLinkState, WorkerMessage } from "../feed/protocol";
import { useKeyPresenceStore } from "./keyPresence";
import { QuoteBook } from "./quoteBook";
import { bindPublicRealtime } from "./realtime";

const KEY = "A".repeat(43);
const presence = () => useKeyPresenceStore.getState();
const page: PageLife = { visible: () => true, onChange: () => {}, onLeave: () => {}, every: () => {} };

function publicSocket() {
  let deliver: (message: WorkerMessage) => void = () => {};
  const hub = new HubFeed({ post: () => {}, listen: (handler) => (deliver = handler) }, () => new Promise(() => {}), page);
  const socket = new MarketSocket({ url: () => "ws://unused" });
  let connection: Connection = { socket: "connecting" };
  const seen: string[] = [];
  socket.watch((next) => {
    connection = next;
    seen.push(next.socket === "open" ? next.status.realtime : next.socket);
  });
  let nowSeconds = 1_000;
  socket.serveWithoutSocket(nowSeconds);
  const stop = bindPublicRealtime(socket, hub, useKeyPresenceStore, () => nowSeconds);
  return {
    socket,
    stop,
    seen,
    at: (seconds: number) => (nowSeconds = seconds),
    hub: (state: HubLinkState) => deliver({ type: "socket", state }),
    connection: () => connection,
    realtime: () => (connection.socket === "open" ? connection.status.realtime : connection.socket),
  };
}

function directConnected() {
  presence().setEngine("ready");
  presence().receiveKeys([{ id: KEY, broker: "kiwoom", alias: "주계좌", disabled: false }]);
  presence().receiveEvent({ type: "key", key: KEY, view: { type: "ready" } });
  presence().setOwner(KEY, "owned");
  presence().receiveEvent({ type: "session", key: KEY, state: "connected" });
}

const directDropped = () => presence().receiveEvent({ type: "session", key: KEY, state: "reconnecting" });

beforeEach(() => {
  presence().receiveKeys([]);
  presence().setEngine("off");
});

afterEach(() => {
  vi.useRealTimers();
  presence().receiveKeys([]);
  presence().setEngine("off");
});

describe("공개 모드 전역 실시간 상태", () => {
  test.each([
    { hub: "open", direct: true, realtime: "live" },
    { hub: "open", direct: false, realtime: "live" },
    { hub: "lost", direct: true, realtime: "live" },
    { hub: "lost", direct: false, realtime: "reconnecting" },
  ] as const)("허브 $hub, 직결 $direct이면 $realtime", ({ hub, direct, realtime }) => {
    const app = publicSocket();
    directConnected();
    if (!direct) directDropped();
    app.hub(hub);
    expect(app.realtime()).toBe(realtime);
    app.stop();
  });

  test("시작 직후 첫 연결을 맺는 동안은 끊김이 아니다", () => {
    const app = publicSocket();
    app.hub("pending");
    expect(app.realtime()).toBe("live");
    expect(app.seen).not.toContain("reconnecting");
    app.stop();
  });

  test("둘 다 끊긴 때부터를 since로 알리고 어느 쪽이든 돌아오면 실시간이다", () => {
    const app = publicSocket();
    directConnected();
    app.hub("open");
    app.at(2_000);
    app.hub("lost");
    expect(app.realtime()).toBe("live");
    app.at(3_000);
    directDropped();
    expect(app.connection()).toEqual({ socket: "open", status: { realtime: "reconnecting", since: 3_000, backfilling: false } });
    presence().receiveEvent({ type: "session", key: KEY, state: "connected" });
    expect(app.realtime()).toBe("live");
    directDropped();
    expect(app.realtime()).toBe("reconnecting");
    app.hub("open");
    expect(app.realtime()).toBe("live");
    app.stop();
  });

  test("바인딩을 풀거나 로컬 모드로 바뀌면 더 알리지 않는다", () => {
    const app = publicSocket();
    app.stop();
    app.hub("lost");
    expect(app.realtime()).toBe("live");
    app.socket.stop();
    app.socket.reportRealtime("live", 1);
    expect(app.realtime()).toBe("closed");
  });

  test("끊김이 이어져도 시세를 주기 조회하지 않고, 돌아오면 앞자리 종목만 한 번 조회한다", async () => {
    vi.useFakeTimers();
    const app = publicSocket();
    const fetched: SymbolCode[][] = [];
    const polled = (symbol: SymbolCode): Quote => ({ symbol, price: 70_000, change: 0, changeRate: 0, volume: 1, tradedMillionWon: 1, t: 1_000, source: "polled", venue: "combined" });
    const book = new QuoteBook({
      socket: app.socket,
      fetchQuotePages: (symbols) => {
        fetched.push([...symbols]);
        return [{ symbols, quotes: Promise.resolve(symbols.map(polled)) }];
      },
    });
    const settle = () => vi.advanceTimersByTimeAsync(5 * 60_000);
    app.hub("open");
    book.lease(["005930"], { front: true });
    book.lease(["035420"]);
    await settle();
    expect(fetched).toEqual([["005930", "035420"]]);

    app.hub("lost");
    await settle();
    expect(fetched).toHaveLength(1);
    expect(book.get("005930").stale).toBe(true);

    book.lease(["000660"]);
    await settle();
    expect(fetched.slice(1)).toEqual([["000660"]]);

    app.hub("open");
    await settle();
    expect(fetched.slice(2)).toEqual([["005930"]]);
    expect(book.get("005930").stale).toBe(false);
    app.stop();
  });
});
