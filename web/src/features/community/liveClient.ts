import {
  type BroadcastItem,
  type ChatMessageItem,
  type InboxNotificationItem,
  type PostItem,
  sendLiveFocus,
} from "../../api/community";
import { useCommPanelStore } from "../../stores/commPanel";

export const LIVE_CHANNEL_NAME = "tikk-live-v1";
export const LIVE_SSE_URL = "/v1/live";

const ELECTION_DELAY_MS = 350;
const HEARTBEAT_INTERVAL_MS = 2000;
const LEADER_TIMEOUT_MS = 5500;

export type LiveEvent =
  | { readonly type: "ready"; readonly connectionId: string }
  | { readonly type: "chat"; readonly message: ChatMessageItem; readonly eventId?: number }
  | { readonly type: "chat_deleted"; readonly id: number }
  | { readonly type: "symbol_note"; readonly post: PostItem }
  | { readonly type: "broadcast"; readonly broadcast: BroadcastItem }
  | { readonly type: "broadcast_retracted"; readonly id: string }
  | { readonly type: "broadcast_dismissed"; readonly id: string }
  | { readonly type: "inbox"; readonly notification: InboxNotificationItem };

export type LiveListener = (event: LiveEvent) => void;

type ChannelEnvelope =
  | { readonly kind: "hello"; readonly tabId: string }
  | { readonly kind: "heartbeat"; readonly leaderId: string; readonly connectionId: string | null; readonly ts: number }
  | { readonly kind: "claim"; readonly leaderId: string; readonly ts: number }
  | { readonly kind: "resign"; readonly leaderId: string }
  | { readonly kind: "event"; readonly event: LiveEvent }
  | { readonly kind: "focus"; readonly symbol: string | null };

export interface EventSourceLike {
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
  close(): void;
}

export interface BroadcastChannelLike {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

export interface LiveClientOptions {
  readonly tabId?: string;
  readonly createEventSource?: (url: string) => EventSourceLike;
  readonly createChannel?: (name: string) => BroadcastChannelLike | null;
  readonly postFocus?: (connectionId: string, symbol: string | null) => Promise<void>;
  readonly onStoreEvent?: (event: LiveEvent) => void;
  readonly electionDelayMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly leaderTimeoutMs?: number;
}

export interface LiveClient {
  subscribe(listener: LiveListener): () => void;
  start(): void;
  stop(): void;
  setFocusSymbol(symbol: string | null): void;
  getConnectionId(): string | null;
  isLeader(): boolean;
}

function defaultEventSource(url: string): EventSourceLike {
  return new EventSource(url);
}

function defaultChannel(name: string): BroadcastChannelLike | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    return new BroadcastChannel(name);
  } catch {
    return null;
  }
}

function makeTabId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function parseLiveEvent(type: string, raw: string): LiveEvent | null {
  const parsed = asRecord(parseJson(raw));
  if (parsed === null) return null;
  switch (type) {
    case "ready": {
      if (typeof parsed.connectionId !== "string") return null;
      return { type: "ready", connectionId: parsed.connectionId };
    }
    case "chat": {
      const msg = (asRecord(parsed.message) ?? parsed) as unknown as ChatMessageItem;
      if (typeof msg.id !== "number") return null;
      const eventId = typeof parsed.eventId === "number" ? parsed.eventId : undefined;
      return { type: "chat", message: msg, eventId };
    }
    case "chat_deleted": {
      if (typeof parsed.id !== "number") return null;
      return { type: "chat_deleted", id: parsed.id };
    }
    case "symbol_note": {
      const post = (asRecord(parsed.post) ?? parsed) as unknown as PostItem;
      if (typeof post.id !== "string") return null;
      return { type: "symbol_note", post };
    }
    case "broadcast": {
      const broadcast = (asRecord(parsed.broadcast) ?? parsed) as unknown as BroadcastItem;
      if (typeof broadcast.id !== "string") return null;
      return { type: "broadcast", broadcast };
    }
    case "broadcast_retracted": {
      const id = typeof parsed.broadcastId === "string" ? parsed.broadcastId : typeof parsed.id === "string" ? parsed.id : null;
      if (id === null) return null;
      return { type: "broadcast_retracted", id };
    }
    case "broadcast_dismissed": {
      const id = typeof parsed.broadcastId === "string" ? parsed.broadcastId : typeof parsed.id === "string" ? parsed.id : null;
      if (id === null) return null;
      return { type: "broadcast_dismissed", id };
    }
    case "inbox": {
      const notification = (asRecord(parsed.notification) ?? parsed) as unknown as InboxNotificationItem;
      if (typeof notification.id !== "string") return null;
      return { type: "inbox", notification };
    }
    default:
      return null;
  }
}

export function applyLiveEventToCommPanel(event: LiveEvent): void {
  const store = useCommPanelStore.getState();
  switch (event.type) {
    case "broadcast": {
      store.setUnreadNews(store.unreadNews + 1);
      if (event.broadcast.severity === "important") {
        store.setImportantBanner(event.broadcast);
      }
      return;
    }
    case "broadcast_retracted":
    case "broadcast_dismissed": {
      if (store.importantBanner?.id === event.id) {
        store.setImportantBanner(null);
      }
      return;
    }
    case "chat": {
      if (!(store.open && store.tab === "chat")) {
        store.incrementUnreadChat();
      }
      return;
    }
    case "inbox": {
      store.setUnreadNews(store.unreadNews + 1);
      return;
    }
    default:
      return;
  }
}

const NAMED_SSE_EVENTS = [
  "ready",
  "chat",
  "chat_deleted",
  "symbol_note",
  "broadcast",
  "broadcast_retracted",
  "broadcast_dismissed",
  "inbox",
] as const;

export function createLiveClient(options: LiveClientOptions = {}): LiveClient {
  const tabId = options.tabId ?? makeTabId();
  const makeEs = options.createEventSource ?? defaultEventSource;
  const makeChannel = options.createChannel ?? defaultChannel;
  const postFocus = options.postFocus ?? sendLiveFocus;
  const onStoreEvent = options.onStoreEvent ?? applyLiveEventToCommPanel;
  const electionDelayMs = options.electionDelayMs ?? ELECTION_DELAY_MS;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
  const leaderTimeoutMs = options.leaderTimeoutMs ?? LEADER_TIMEOUT_MS;

  const listeners = new Set<LiveListener>();
  let running = false;
  let leader = false;
  let currentLeaderId: string | null = null;
  let connectionId: string | null = null;
  let desiredSymbol: string | null = null;
  let channel: BroadcastChannelLike | null = null;
  let es: EventSourceLike | null = null;
  let electionTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  let unloadHandler: (() => void) | null = null;

  const clearTimers = () => {
    if (electionTimer !== null) {
      clearTimeout(electionTimer);
      electionTimer = null;
    }
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (watchdogTimer !== null) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
  };

  const emitLocal = (event: LiveEvent) => {
    if (event.type === "ready") {
      connectionId = event.connectionId;
      if (leader && desiredSymbol !== null) {
        void postFocus(connectionId, desiredSymbol).catch(() => {});
      }
    }
    onStoreEvent(event);
    for (const listener of listeners) {
      listener(event);
    }
  };

  const sendChannel = (msg: ChannelEnvelope) => {
    try {
      channel?.postMessage(msg);
    } catch {
      return;
    }
  };

  const closeEventSource = () => {
    if (es !== null) {
      es.close();
      es = null;
    }
  };

  const armWatchdog = () => {
    if (watchdogTimer !== null) clearTimeout(watchdogTimer);
    if (!running || leader) return;
    watchdogTimer = setTimeout(() => {
      if (!running || leader) return;
      currentLeaderId = null;
      becomeLeader();
    }, leaderTimeoutMs);
  };

  const stepDown = (newLeaderId: string) => {
    leader = false;
    currentLeaderId = newLeaderId;
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    closeEventSource();
    armWatchdog();
  };

  const becomeLeader = () => {
    if (!running || leader) return;
    leader = true;
    currentLeaderId = tabId;
    if (electionTimer !== null) {
      clearTimeout(electionTimer);
      electionTimer = null;
    }
    if (watchdogTimer !== null) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
    sendChannel({ kind: "claim", leaderId: tabId, ts: Date.now() });
    closeEventSource();
    if (typeof EventSource !== "undefined" || options.createEventSource !== undefined) {
      const source = makeEs(LIVE_SSE_URL);
      es = source;
      for (const eventName of NAMED_SSE_EVENTS) {
        source.addEventListener(eventName, (rawEvent) => {
          const parsed = parseLiveEvent(eventName, rawEvent.data);
          if (parsed === null) return;
          emitLocal(parsed);
          sendChannel({ kind: "event", event: parsed });
        });
      }
    }
    sendChannel({ kind: "heartbeat", leaderId: tabId, connectionId, ts: Date.now() });
    heartbeatTimer = setInterval(() => {
      if (!running || !leader) return;
      sendChannel({ kind: "heartbeat", leaderId: tabId, connectionId, ts: Date.now() });
    }, heartbeatIntervalMs);
  };

  const handleChannelMessage = (raw: unknown) => {
    const data = asRecord(raw) as ChannelEnvelope | null;
    if (data === null || typeof data.kind !== "string") return;
    switch (data.kind) {
      case "hello": {
        if (leader && data.tabId !== tabId) {
          sendChannel({ kind: "heartbeat", leaderId: tabId, connectionId, ts: Date.now() });
        }
        return;
      }
      case "heartbeat": {
        if (data.leaderId === tabId) return;
        if (leader) {
          if (data.leaderId < tabId) {
            stepDown(data.leaderId);
          } else {
            sendChannel({ kind: "heartbeat", leaderId: tabId, connectionId, ts: Date.now() });
          }
          return;
        }
        currentLeaderId = data.leaderId;
        if (data.connectionId !== null) connectionId = data.connectionId;
        if (electionTimer !== null) {
          clearTimeout(electionTimer);
          electionTimer = null;
        }
        armWatchdog();
        return;
      }
      case "claim": {
        if (data.leaderId === tabId) return;
        if (leader) {
          if (data.leaderId < tabId) {
            stepDown(data.leaderId);
          } else {
            sendChannel({ kind: "heartbeat", leaderId: tabId, connectionId, ts: Date.now() });
          }
        } else {
          currentLeaderId = data.leaderId;
          if (electionTimer !== null) {
            clearTimeout(electionTimer);
            electionTimer = null;
          }
          armWatchdog();
        }
        return;
      }
      case "resign": {
        if (data.leaderId === currentLeaderId && !leader) {
          currentLeaderId = null;
          if (watchdogTimer !== null) {
            clearTimeout(watchdogTimer);
            watchdogTimer = null;
          }
          electionTimer = setTimeout(() => {
            if (running && currentLeaderId === null) becomeLeader();
          }, Math.min(120, electionDelayMs));
        }
        return;
      }
      case "event": {
        if (leader) return;
        emitLocal(data.event);
        return;
      }
      case "focus": {
        desiredSymbol = data.symbol;
        if (leader && connectionId !== null) {
          void postFocus(connectionId, data.symbol).catch(() => {});
        }
        return;
      }
      default:
        return;
    }
  };

  const stop = () => {
    if (!running) return;
    running = false;
    if (leader) {
      sendChannel({ kind: "resign", leaderId: tabId });
    }
    leader = false;
    currentLeaderId = null;
    clearTimers();
    closeEventSource();
    if (channel !== null) {
      channel.onmessage = null;
      channel.close();
      channel = null;
    }
    if (unloadHandler !== null && typeof window !== "undefined") {
      window.removeEventListener("beforeunload", unloadHandler);
      unloadHandler = null;
    }
  };

  const start = () => {
    if (running) return;
    running = true;
    channel = makeChannel(LIVE_CHANNEL_NAME);
    if (channel === null) {
      becomeLeader();
      return;
    }
    channel.onmessage = (event) => handleChannelMessage(event.data);
    sendChannel({ kind: "hello", tabId });
    if (typeof window !== "undefined") {
      unloadHandler = () => stop();
      window.addEventListener("beforeunload", unloadHandler);
    }
    electionTimer = setTimeout(() => {
      if (running && currentLeaderId === null) {
        becomeLeader();
      }
    }, electionDelayMs);
  };

  const setFocusSymbol = (symbol: string | null) => {
    desiredSymbol = symbol;
    if (leader) {
      if (connectionId !== null) {
        void postFocus(connectionId, symbol).catch(() => {});
      }
      return;
    }
    sendChannel({ kind: "focus", symbol });
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    stop,
    setFocusSymbol,
    getConnectionId: () => connectionId,
    isLeader: () => leader,
  };
}

export const liveClient: LiveClient = createLiveClient();
