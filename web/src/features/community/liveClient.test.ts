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
  body: "알림 목록에만 표시됩니다",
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
  mentions: [],
  callsMe: false,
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

  it("relays SSE events from leader tab to follower tab over BroadcastChannel", async () => {
    const bus = new FakeChannelBus();
    const sources: FakeEventSource[] = [];

    const leaderTab = createLiveClient({
      tabId: "a-leader",
      createChannel: () => bus.connect(),
      createEventSource: () => {
        const es = new FakeEventSource();
        sources.push(es);
        return es;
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
    });

    client.start();
    expect(client.isLeader()).toBe(true);

    source.emit("broadcast", { broadcast: SAMPLE_NORMAL_BROADCAST });
    expect(useCommPanelStore.getState().importantBanner).toBeNull();

    source.emit("broadcast", { broadcast: SAMPLE_IMPORTANT_BROADCAST });
    expect(useCommPanelStore.getState().importantBanner?.id).toBe("b-important");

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
    });

    client.start();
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

  it("handles chat_deleted and chat_voted events and ready onlineCount", () => {
    const source = new FakeEventSource();
    const events: LiveEvent[] = [];
    const client = createLiveClient({
      tabId: "vote-test",
      createChannel: () => null,
      createEventSource: () => source,
    });
    client.subscribe((event) => events.push(event));

    client.start();
    source.emit("ready", { connectionId: "conn-7", onlineCount: 42 });
    expect(useCommPanelStore.getState().onlineCount).toBe(42);

    source.emit("chat_deleted", { id: 3 });
    source.emit("chat_deleted", { id: 4, ids: [4, 5] });
    expect(events).toContainEqual({ type: "chat_deleted", ids: [3] });
    expect(events).toContainEqual({ type: "chat_deleted", ids: [4, 5] });
    source.emit("chat_voted", { id: 10, voteCount: 5 });
    expect(events).toContainEqual({ type: "chat_voted", id: 10, voteCount: 5 });

    client.stop();
  });

  it("clears connectionId on stop()", () => {
    const source = new FakeEventSource();
    const client = createLiveClient({
      tabId: "stop-test",
      createChannel: () => null,
      createEventSource: () => source,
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

  it("부르기 자리와 callsMe, 그림, 본 부르기 이벤트를 읽고 틀린 자리나 그림은 그 메시지를 버린다", () => {
    const sources: FakeEventSource[] = [];
    const client = createLiveClient({
      tabId: "solo",
      createChannel: () => new FakeChannelBus().connect(),
      createEventSource: () => {
        const source = new FakeEventSource();
        sources.push(source);
        return source;
      },
      electionDelayMs: 100,
    });
    const events: LiveEvent[] = [];
    client.subscribe((event) => events.push(event));
    client.start();
    vi.advanceTimersByTime(120);
    const source = sources[0]!;

    source.emit("chat", { message: { ...SAMPLE_CHAT, id: 7, body: "@schu 안녕", mentions: [{ start: 0, length: 5, accountId: "acc-me" }], callsMe: true } });
    source.emit("chat", { message: { ...SAMPLE_CHAT, id: 8, mentions: [{ start: "0", length: 5, accountId: "acc-me" }] } });
    const image = { id: "img-1", mime: "image/webp", width: 640, height: 400, url: "/v1/community/images/img-1" };
    source.emit("chat", { message: { ...SAMPLE_CHAT, id: 9, body: "", image } });
    source.emit("chat", { message: { ...SAMPLE_CHAT, id: 10, image: { id: "img-1" } } });
    source.emit("chat_calls_seen", { ids: [7, 9] });

    expect(events.filter((event) => event.type === "chat")).toEqual([
      expect.objectContaining({ message: expect.objectContaining({ id: 7, callsMe: true, mentions: [{ start: 0, length: 5, accountId: "acc-me" }] }) }),
      expect.objectContaining({ message: expect.objectContaining({ id: 9, image }) }),
    ]);
    expect(events).toContainEqual({ type: "chat_calls_seen", ids: [7, 9] });
    client.stop();
  });
});
