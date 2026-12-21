import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BroadcastItem, ChatMessageItem } from "../../api/community";
import { hydrateCommPanelFromStorage, useCommPanelStore } from "../../stores/commPanel";
import {
  type BroadcastChannelLike,
  createLiveClient,
  type EventSourceLike,
  type LiveEvent,
} from "./liveClient";

class FakeEventSource implements EventSourceLike {
  readonly listeners = new Map<string, ((event: MessageEvent<string>) => void)[]>();
  closed = false;

  constructor(readonly url: string = "/v1/live") {}

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  emit(type: string, payload: unknown, lastEventId = ""): void {
    const data = JSON.stringify(payload);
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data, lastEventId } as MessageEvent<string>);
    }
  }

  close(): void {
    this.closed = true;
  }
}

class FakeChannelBus {
  readonly peers = new Set<FakeChannel>();

  connect(): BroadcastChannelLike {
    const peer = new FakeChannel(this);
    this.peers.add(peer);
    return peer;
  }

  broadcast(sender: FakeChannel, message: unknown): void {
    for (const peer of this.peers) {
      if (peer === sender || peer.closed) continue;
      peer.onmessage?.({ data: message } as MessageEvent<unknown>);
    }
  }
}

class FakeChannel implements BroadcastChannelLike {
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  closed = false;

  constructor(private readonly bus: FakeChannelBus) {}

  postMessage(message: unknown): void {
    if (this.closed) return;
    this.bus.broadcast(this, message);
  }

  close(): void {
    this.closed = true;
    this.bus.peers.delete(this);
  }
}

const SAMPLE_NORMAL_BROADCAST: BroadcastItem = {
  id: "b-normal",
  kind: "broadcast",
  severity: "normal",
  title: "일반 안내",
  body: "소식 탭에만 표시됩니다",
  createdAtMs: 1000,
  visibleUntilMs: 9999999,
};

const SAMPLE_IMPORTANT_BROADCAST: BroadcastItem = {
  id: "b-important",
  kind: "broadcast",
  severity: "important",
  title: "긴급 공지",
  body: "상단 띠로 한 번 표시됩니다",
  createdAtMs: 2000,
  visibleUntilMs: 9999999,
};

const SAMPLE_CHAT: ChatMessageItem = {
  id: 1,
  accountId: "acc-1",
  authorName: "테스터",
  authorIsOperator: false,
  isMine: false,
  body: "$005930 거래량 증가",
  hidden: false,
  createdAtMs: 3000,
  voteCount: 0,
  voted: false,
  replyTo: null,
};

describe("liveClient", () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  beforeEach(() => {
    vi.useFakeTimers();
    const map = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => {
          map.set(k, v);
        },
        removeItem: (k: string) => {
          map.delete(k);
        },
        clear: () => {
          map.clear();
        },
        key: (index: number) => Array.from(map.keys())[index] ?? null,
        get length() {
          return map.size;
        },
      },
      configurable: true,
      writable: true,
    });
    hydrateCommPanelFromStorage();
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
    } else {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  it("relays SSE events from leader tab to follower tab over BroadcastChannel and forwards focus", async () => {
    const bus = new FakeChannelBus();
    const sources: FakeEventSource[] = [];
    const focusCalls: { connectionId: string; symbol: string | null }[] = [];

    const leaderTab = createLiveClient({
      tabId: "a-leader",
      createChannel: () => bus.connect(),
      createEventSource: () => {
        const es = new FakeEventSource();
        sources.push(es);
        return es;
      },
      postFocus: async (connectionId, symbol) => {
        focusCalls.push({ connectionId, symbol });
      },
      electionDelayMs: 100,
    });

    const followerTab = createLiveClient({
      tabId: "b-follower",
      createChannel: () => bus.connect(),
      createEventSource: () => {
        const es = new FakeEventSource();
        sources.push(es);
        return es;
      },
      postFocus: async (connectionId, symbol) => {
        focusCalls.push({ connectionId, symbol });
      },
      electionDelayMs: 100,
    });

    const followerEvents: LiveEvent[] = [];
    followerTab.subscribe((event) => followerEvents.push(event));

    leaderTab.start();
    vi.advanceTimersByTime(120);
    expect(leaderTab.isLeader()).toBe(true);
    expect(sources).toHaveLength(1);

    followerTab.start();
    vi.advanceTimersByTime(250);
    expect(followerTab.isLeader()).toBe(false);
    expect(sources).toHaveLength(1);

    sources[0]!.emit("ready", { connectionId: "conn-42" });
    expect(leaderTab.getConnectionId()).toBe("conn-42");

    followerTab.setFocusSymbol("005930");
    expect(focusCalls).toEqual([{ connectionId: "conn-42", symbol: "005930" }]);

    sources[0]!.emit("chat", { ...SAMPLE_CHAT, authorLevel: 16, authorAttendanceDays: 42 });
    const received = followerEvents.find((e) => e.type === "chat" && e.message.id === 1);
    expect(received?.type).toBe("chat");
    if (received?.type === "chat") {
      expect(received.message.authorLevel).toBe(16);
      expect(received.message.authorAttendanceDays).toBe(42);
    }

    leaderTab.stop();
    followerTab.stop();
  });

  it("routes normal broadcasts only to unread news badge and important broadcasts to banner + badge", () => {
    const source = new FakeEventSource();
    const client = createLiveClient({
      tabId: "solo",
      createChannel: () => null,
      createEventSource: () => source,
      postFocus: async () => {},
    });

    client.start();
    expect(client.isLeader()).toBe(true);

    source.emit("broadcast", { broadcast: SAMPLE_NORMAL_BROADCAST });
    expect(useCommPanelStore.getState().importantBanner).toBeNull();
    expect(useCommPanelStore.getState().unreadNews).toBe(1);

    source.emit("broadcast", { broadcast: SAMPLE_IMPORTANT_BROADCAST });
    expect(useCommPanelStore.getState().importantBanner?.id).toBe("b-important");
    expect(useCommPanelStore.getState().unreadNews).toBe(2);

    source.emit("broadcast_retracted", { broadcastId: "b-important" });
    expect(useCommPanelStore.getState().importantBanner).toBeNull();

    source.emit("broadcast", { broadcast: SAMPLE_IMPORTANT_BROADCAST });
    expect(useCommPanelStore.getState().importantBanner?.id).toBe("b-important");

    source.emit("broadcast_dismissed", { broadcastId: "b-important" });
    expect(useCommPanelStore.getState().importantBanner).toBeNull();

    client.stop();
  });

  it("increments unreadChat only when floating chat window is closed", () => {
    const source = new FakeEventSource();
    const client = createLiveClient({
      tabId: "chat-test",
      createChannel: () => null,
      createEventSource: () => source,
      postFocus: async () => {},
    });

    client.start();
    useCommPanelStore.getState().openTab("news");
    source.emit("chat", { message: SAMPLE_CHAT });
    expect(useCommPanelStore.getState().unreadChat).toBe(1);

    useCommPanelStore.getState().openChat();
    expect(useCommPanelStore.getState().unreadChat).toBe(0);

    source.emit("chat", { ...SAMPLE_CHAT, id: 2 });
    expect(useCommPanelStore.getState().unreadChat).toBe(0);

    useCommPanelStore.getState().closeChat();
    source.emit("chat", { ...SAMPLE_CHAT, id: 3 });
    expect(useCommPanelStore.getState().unreadChat).toBe(1);

    useCommPanelStore.getState().addMutedAccount("acc-1");
    source.emit("chat", { ...SAMPLE_CHAT, id: 4 });
    expect(useCommPanelStore.getState().unreadChat).toBe(1);

    source.emit("chat", { ...SAMPLE_CHAT, id: 5, accountId: "acc-me", isMine: true });
    expect(useCommPanelStore.getState().unreadChat).toBe(1);

    client.stop();
  });

  it("handles chat_voted events and ready onlineCount", () => {
    const source = new FakeEventSource();
    const events: LiveEvent[] = [];
    const client = createLiveClient({
      tabId: "vote-test",
      createChannel: () => null,
      createEventSource: () => source,
      postFocus: async () => {},
    });
    client.subscribe((event) => events.push(event));

    client.start();
    source.emit("ready", { connectionId: "conn-7", onlineCount: 42 });
    expect(useCommPanelStore.getState().onlineCount).toBe(42);

    source.emit("chat_voted", { id: 10, voteCount: 5 });
    expect(events).toContainEqual({ type: "chat_voted", id: 10, voteCount: 5 });

    client.stop();
  });

  it("increments unreadNews only when news tab is not open", () => {
    const source = new FakeEventSource();
    const client = createLiveClient({
      tabId: "news-test",
      createChannel: () => null,
      createEventSource: () => source,
      postFocus: async () => {},
    });

    client.start();
    source.emit("broadcast", { broadcast: SAMPLE_NORMAL_BROADCAST });
    expect(useCommPanelStore.getState().unreadNews).toBe(1);

    useCommPanelStore.getState().openTab("news");
    expect(useCommPanelStore.getState().unreadNews).toBe(0);

    source.emit("broadcast", { broadcast: SAMPLE_NORMAL_BROADCAST });
    expect(useCommPanelStore.getState().unreadNews).toBe(0);

    source.emit("inbox", {
      notification: {
        id: "notif-1",
        kind: "reply",
        title: "새 댓글",
        body: "내 글에 댓글이 달렸습니다",
        refId: "post-1",
        readAtMs: null,
        createdAtMs: 4000,
      },
    });
    expect(useCommPanelStore.getState().unreadNews).toBe(0);

    client.stop();
  });

  it("clears connectionId on stop()", () => {
    const source = new FakeEventSource();
    const client = createLiveClient({
      tabId: "stop-test",
      createChannel: () => null,
      createEventSource: () => source,
      postFocus: async () => {},
    });

    client.start();
    source.emit("ready", { connectionId: "conn-99" });
    expect(client.getConnectionId()).toBe("conn-99");

    client.stop();
    expect(client.getConnectionId()).toBeNull();
  });

  it("passes tracked lastEventId when follower takes over during leader failover", () => {
    const bus = new FakeChannelBus();
    const sources: FakeEventSource[] = [];

    const leaderTab = createLiveClient({
      tabId: "a-leader",
      createChannel: () => bus.connect(),
      createEventSource: (url) => {
        const es = new FakeEventSource(url);
        sources.push(es);
        return es;
      },
      postFocus: async () => {},
      electionDelayMs: 100,
    });

    const followerTab = createLiveClient({
      tabId: "b-follower",
      createChannel: () => bus.connect(),
      createEventSource: (url) => {
        const es = new FakeEventSource(url);
        sources.push(es);
        return es;
      },
      postFocus: async () => {},
      electionDelayMs: 100,
    });

    leaderTab.start();
    vi.advanceTimersByTime(120);
    expect(leaderTab.isLeader()).toBe(true);
    expect(sources[0]!.url).toBe("/v1/live");

    followerTab.start();
    vi.advanceTimersByTime(250);
    expect(followerTab.isLeader()).toBe(false);

    sources[0]!.emit("ready", { connectionId: "conn-1" });
    sources[0]!.emit("chat", { message: SAMPLE_CHAT }, "42");
    sources[0]!.emit("broadcast", { broadcast: SAMPLE_NORMAL_BROADCAST }, "47");

    leaderTab.stop();
    expect(leaderTab.getConnectionId()).toBeNull();

    vi.advanceTimersByTime(150);
    expect(followerTab.isLeader()).toBe(true);
    expect(sources).toHaveLength(2);
    expect(sources[1]!.url).toBe("/v1/live?lastEventId=47");

    followerTab.stop();
  });
});
