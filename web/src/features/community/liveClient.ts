import {
  type BroadcastItem,
  type BroadcastKind,
  type BroadcastSeverity,
  type ChatAuthorSanctionItem,
  type ChatMessageItem,
  type ChatReplyItem,
  type ImageItem,
  type InboxNotificationItem,
  type PostItem,
  type PostKind,
  type SanctionDuration,
  sendLiveFocus,
} from "../../api/community";
import { useCommPanelStore } from "../../stores/commPanel";

export const LIVE_CHANNEL_NAME = "tikk-live-v1";
export const LIVE_SSE_URL = "/v1/live";

const ELECTION_DELAY_MS = 350;
const HEARTBEAT_INTERVAL_MS = 2000;
const LEADER_TIMEOUT_MS = 5500;

export type LiveEvent =
  | { readonly type: "ready"; readonly connectionId: string; readonly onlineCount?: number }
  | { readonly type: "chat"; readonly message: ChatMessageItem; readonly eventId?: number }
  | { readonly type: "chat_deleted"; readonly id: number }
  | { readonly type: "chat_voted"; readonly id: number; readonly voteCount: number }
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
  | { readonly kind: "event"; readonly event: LiveEvent; readonly lastEventId: number | null }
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function parseOptionalNullableNumber(value: unknown): { readonly ok: true; readonly value: number | null | undefined } | { readonly ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null) return { ok: true, value: null };
  if (typeof value === "number" && Number.isFinite(value)) return { ok: true, value };
  return { ok: false };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isPostKind(value: unknown): value is PostKind {
  return value === "analysis" || value === "symbol_note" || value === "notice";
}

function isBroadcastKind(value: unknown): value is BroadcastKind {
  return value === "broadcast" || value === "notice" || value === "both";
}

function isBroadcastSeverity(value: unknown): value is BroadcastSeverity {
  return value === "normal" || value === "important";
}

function isSanctionDuration(value: unknown): value is SanctionDuration {
  return value === "1d" || value === "7d" || value === "permanent";
}

function parseChatReplyItem(raw: unknown): ChatReplyItem | null | undefined {
  if (raw === undefined) return null;
  if (raw === null) return null;
  if (!isRecord(raw)) return undefined;
  if (raw.status === "available") {
    if (
      typeof raw.id !== "number" ||
      typeof raw.authorName !== "string" ||
      typeof raw.excerpt !== "string"
    ) {
      return undefined;
    }
    return {
      status: "available",
      id: raw.id,
      authorName: raw.authorName,
      excerpt: raw.excerpt,
    };
  }
  if (raw.status === "unavailable") {
    const id = raw.id === null || raw.id === undefined ? null : typeof raw.id === "number" ? raw.id : undefined;
    if (id === undefined) return undefined;
    return { status: "unavailable", id };
  }
  return undefined;
}

function parseChatAuthorSanctionItem(raw: unknown): ChatAuthorSanctionItem | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (!isRecord(raw)) return undefined;
  if (typeof raw.id !== "string" || !isSanctionDuration(raw.duration)) return undefined;
  if (raw.expiresAtMs !== null && raw.expiresAtMs !== undefined && typeof raw.expiresAtMs !== "number") {
    return undefined;
  }
  return {
    id: raw.id,
    duration: raw.duration,
    expiresAtMs: typeof raw.expiresAtMs === "number" ? raw.expiresAtMs : null,
  };
}

function parseEventId(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
    }
  }
  return null;
}

function parseImageItem(raw: unknown): ImageItem | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== "string" ||
    typeof raw.mime !== "string" ||
    typeof raw.width !== "number" ||
    typeof raw.height !== "number" ||
    typeof raw.url !== "string"
  ) {
    return null;
  }
  return { id: raw.id, mime: raw.mime, width: raw.width, height: raw.height, url: raw.url };
}

function parseChatMessageItem(raw: unknown): ChatMessageItem | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== "number" ||
    !isNullableString(raw.accountId) ||
    typeof raw.authorName !== "string" ||
    typeof raw.authorIsOperator !== "boolean" ||
    typeof raw.isMine !== "boolean" ||
    typeof raw.body !== "string" ||
    typeof raw.hidden !== "boolean" ||
    typeof raw.createdAtMs !== "number"
  ) {
    return null;
  }
  const voteCount = raw.voteCount === undefined ? 0 : typeof raw.voteCount === "number" ? raw.voteCount : null;
  const voted = raw.voted === undefined ? false : typeof raw.voted === "boolean" ? raw.voted : null;
  const replyTo = parseChatReplyItem(raw.replyTo);
  if (voteCount === null || voted === null || replyTo === undefined) return null;
  const authorSanction = parseChatAuthorSanctionItem(raw.authorSanction);
  const authorLevel = parseOptionalNullableNumber(raw.authorLevel);
  const authorAttendanceDays = parseOptionalNullableNumber(raw.authorAttendanceDays);
  if (!authorLevel.ok || !authorAttendanceDays.ok) return null;
  return {
    id: raw.id,
    accountId: raw.accountId,
    authorName: raw.authorName,
    authorIsOperator: raw.authorIsOperator,
    ...(authorLevel.value !== undefined ? { authorLevel: authorLevel.value } : {}),
    ...(authorAttendanceDays.value !== undefined ? { authorAttendanceDays: authorAttendanceDays.value } : {}),
    isMine: raw.isMine,
    body: raw.body,
    hidden: raw.hidden,
    createdAtMs: raw.createdAtMs,
    voteCount,
    voted,
    replyTo,
    ...(authorSanction !== undefined ? { authorSanction } : {}),
  };
}

function parsePostItem(raw: unknown): PostItem | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== "string" ||
    !isPostKind(raw.kind) ||
    typeof raw.category !== "string" ||
    typeof raw.title !== "string" ||
    typeof raw.body !== "string" ||
    !isStringArray(raw.symbols) ||
    !Array.isArray(raw.images) ||
    !isNullableString(raw.authorAccount) ||
    typeof raw.authorName !== "string" ||
    typeof raw.authorIsOperator !== "boolean" ||
    typeof raw.isMine !== "boolean" ||
    typeof raw.pinnedNotice !== "boolean" ||
    typeof raw.editorPick !== "boolean" ||
    typeof raw.hidden !== "boolean" ||
    !isNullableString(raw.hiddenReason) ||
    typeof raw.folded !== "boolean" ||
    typeof raw.voteCount !== "number" ||
    typeof raw.voted !== "boolean" ||
    typeof raw.commentCount !== "number" ||
    typeof raw.reportCount !== "number" ||
    typeof raw.createdAtMs !== "number" ||
    typeof raw.updatedAtMs !== "number"
  ) {
    return null;
  }
  const images: ImageItem[] = [];
  for (const entry of raw.images) {
    const img = parseImageItem(entry);
    if (img === null) return null;
    images.push(img);
  }
  const authorLevel = parseOptionalNullableNumber(raw.authorLevel);
  if (!authorLevel.ok) return null;
  return {
    id: raw.id,
    kind: raw.kind,
    category: raw.category,
    title: raw.title,
    body: raw.body,
    symbols: raw.symbols,
    images,
    authorAccount: raw.authorAccount,
    authorName: raw.authorName,
    authorIsOperator: raw.authorIsOperator,
    ...(authorLevel.value !== undefined ? { authorLevel: authorLevel.value } : {}),
    isMine: raw.isMine,
    pinnedNotice: raw.pinnedNotice,
    editorPick: raw.editorPick,
    hidden: raw.hidden,
    hiddenReason: raw.hiddenReason,
    folded: raw.folded,
    voteCount: raw.voteCount,
    voted: raw.voted,
    commentCount: raw.commentCount,
    reportCount: raw.reportCount,
    createdAtMs: raw.createdAtMs,
    updatedAtMs: raw.updatedAtMs,
  };
}

function parseBroadcastItem(raw: unknown): BroadcastItem | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== "string" ||
    !isBroadcastKind(raw.kind) ||
    !isBroadcastSeverity(raw.severity) ||
    typeof raw.title !== "string" ||
    typeof raw.body !== "string" ||
    typeof raw.visibleUntilMs !== "number" ||
    typeof raw.createdAtMs !== "number"
  ) {
    return null;
  }
  return {
    id: raw.id,
    kind: raw.kind,
    severity: raw.severity,
    title: raw.title,
    body: raw.body,
    noticePostId: typeof raw.noticePostId === "string" ? raw.noticePostId : raw.noticePostId === null ? null : undefined,
    visibleUntilMs: raw.visibleUntilMs,
    createdBy: typeof raw.createdBy === "string" ? raw.createdBy : undefined,
    createdAtMs: raw.createdAtMs,
    retractedAtMs: typeof raw.retractedAtMs === "number" ? raw.retractedAtMs : raw.retractedAtMs === null ? null : undefined,
    retractedBy: typeof raw.retractedBy === "string" ? raw.retractedBy : raw.retractedBy === null ? null : undefined,
    dismissed: typeof raw.dismissed === "boolean" ? raw.dismissed : undefined,
    read: typeof raw.read === "boolean" ? raw.read : undefined,
  };
}

function parseInboxNotificationItem(raw: unknown): InboxNotificationItem | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== "string" ||
    typeof raw.kind !== "string" ||
    typeof raw.title !== "string" ||
    typeof raw.body !== "string" ||
    typeof raw.createdAtMs !== "number"
  ) {
    return null;
  }
  return {
    id: raw.id,
    kind: raw.kind,
    title: raw.title,
    body: raw.body,
    refId: typeof raw.refId === "string" ? raw.refId : null,
    readAtMs: typeof raw.readAtMs === "number" ? raw.readAtMs : null,
    createdAtMs: raw.createdAtMs,
  };
}

function parseLiveEventRecord(type: string, parsed: Record<string, unknown>): LiveEvent | null {
  switch (type) {
    case "ready": {
      if (typeof parsed.connectionId !== "string") return null;
      const onlineCount = typeof parsed.onlineCount === "number" ? parsed.onlineCount : undefined;
      return onlineCount !== undefined
        ? { type: "ready", connectionId: parsed.connectionId, onlineCount }
        : { type: "ready", connectionId: parsed.connectionId };
    }
    case "chat": {
      const candidate = isRecord(parsed.message) ? parsed.message : parsed;
      const msg = parseChatMessageItem(candidate);
      if (msg === null) return null;
      const eventId = typeof parsed.eventId === "number" ? parsed.eventId : undefined;
      return { type: "chat", message: msg, eventId };
    }
    case "chat_deleted": {
      if (typeof parsed.id !== "number") return null;
      return { type: "chat_deleted", id: parsed.id };
    }
    case "chat_voted": {
      if (typeof parsed.id !== "number" || typeof parsed.voteCount !== "number") return null;
      return { type: "chat_voted", id: parsed.id, voteCount: parsed.voteCount };
    }
    case "symbol_note": {
      const candidate = isRecord(parsed.post) ? parsed.post : parsed;
      const post = parsePostItem(candidate);
      if (post === null) return null;
      return { type: "symbol_note", post };
    }
    case "broadcast": {
      const candidate = isRecord(parsed.broadcast) ? parsed.broadcast : parsed;
      const broadcast = parseBroadcastItem(candidate);
      if (broadcast === null) return null;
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
      const candidate = isRecord(parsed.notification) ? parsed.notification : parsed;
      const notification = parseInboxNotificationItem(candidate);
      if (notification === null) return null;
      return { type: "inbox", notification };
    }
    default:
      return null;
  }
}

function parseLiveEvent(type: string, raw: string): LiveEvent | null {
  const parsed = parseJson(raw);
  if (!isRecord(parsed)) return null;
  return parseLiveEventRecord(type, parsed);
}

function parseRelayedLiveEvent(raw: unknown): LiveEvent | null {
  if (!isRecord(raw) || typeof raw.type !== "string") return null;
  return parseLiveEventRecord(raw.type, raw);
}

export function applyLiveEventToCommPanel(event: LiveEvent): void {
  const store = useCommPanelStore.getState();
  switch (event.type) {
    case "broadcast": {
      if (!(store.open && store.tab === "news")) {
        store.setUnreadNews(store.unreadNews + 1);
      }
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
    case "ready": {
      if (event.onlineCount !== undefined) {
        store.setOnlineCount(event.onlineCount);
      }
      return;
    }
    case "chat": {
      const muted = event.message.accountId !== null && store.mutedAccountIds.has(event.message.accountId);
      if (!store.chatOpen && !event.message.isMine && !muted) {
        store.incrementUnreadChat();
      }
      return;
    }
    case "inbox": {
      if (!(store.open && store.tab === "news")) {
        store.setUnreadNews(store.unreadNews + 1);
      }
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
  "chat_voted",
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
  let lastEventId: number | null = null;
  let desiredSymbol: string | null = null;
  let channel: BroadcastChannelLike | null = null;
  let es: EventSourceLike | null = null;
  let electionTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  let unloadHandler: (() => void) | null = null;

  const recordEventId = (id: number | null) => {
    if (id === null) return;
    lastEventId = lastEventId === null ? id : Math.max(lastEventId, id);
  };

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
      const url = lastEventId !== null ? `${LIVE_SSE_URL}?lastEventId=${lastEventId}` : LIVE_SSE_URL;
      const source = makeEs(url);
      es = source;
      for (const eventName of NAMED_SSE_EVENTS) {
        source.addEventListener(eventName, (rawEvent) => {
          const parsed = parseLiveEvent(eventName, rawEvent.data);
          if (parsed === null) return;
          const sseId = parseEventId(rawEvent.lastEventId) ?? (parsed.type === "chat" ? parseEventId(parsed.eventId) : null);
          recordEventId(sseId);
          emitLocal(parsed);
          sendChannel({ kind: "event", event: parsed, lastEventId: sseId ?? lastEventId });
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
    if (!isRecord(raw) || typeof raw.kind !== "string") return;
    switch (raw.kind) {
      case "hello": {
        if (leader && typeof raw.tabId === "string" && raw.tabId !== tabId) {
          sendChannel({ kind: "heartbeat", leaderId: tabId, connectionId, ts: Date.now() });
        }
        return;
      }
      case "heartbeat": {
        if (typeof raw.leaderId !== "string" || raw.leaderId === tabId) return;
        if (leader) {
          if (raw.leaderId < tabId) {
            stepDown(raw.leaderId);
          } else {
            sendChannel({ kind: "heartbeat", leaderId: tabId, connectionId, ts: Date.now() });
          }
          return;
        }
        currentLeaderId = raw.leaderId;
        if (typeof raw.connectionId === "string") connectionId = raw.connectionId;
        if (electionTimer !== null) {
          clearTimeout(electionTimer);
          electionTimer = null;
        }
        armWatchdog();
        return;
      }
      case "claim": {
        if (typeof raw.leaderId !== "string" || raw.leaderId === tabId) return;
        if (leader) {
          if (raw.leaderId < tabId) {
            stepDown(raw.leaderId);
          } else {
            sendChannel({ kind: "heartbeat", leaderId: tabId, connectionId, ts: Date.now() });
          }
        } else {
          currentLeaderId = raw.leaderId;
          if (electionTimer !== null) {
            clearTimeout(electionTimer);
            electionTimer = null;
          }
          armWatchdog();
        }
        return;
      }
      case "resign": {
        if (typeof raw.leaderId === "string" && raw.leaderId === currentLeaderId && !leader) {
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
        const event = parseRelayedLiveEvent(raw.event);
        if (event === null) return;
        const relayedId = parseEventId(raw.lastEventId) ?? (event.type === "chat" ? parseEventId(event.eventId) : null);
        recordEventId(relayedId);
        emitLocal(event);
        return;
      }
      case "focus": {
        if (!isNullableString(raw.symbol)) return;
        desiredSymbol = raw.symbol;
        if (leader && connectionId !== null) {
          void postFocus(connectionId, raw.symbol).catch(() => {});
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
    connectionId = null;
    lastEventId = null;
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
