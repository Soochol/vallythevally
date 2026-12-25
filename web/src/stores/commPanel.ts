import { create } from "zustand";
import { passVisitorGate } from "./visitorGate";
import type { BroadcastItem, InboxResponse } from "../api/community";

export const COMM_PANEL_STORAGE_KEY = "vally.commPanel";

export const CHAT_WINDOW_MIN_WIDTH = 280;
export const CHAT_WINDOW_MIN_HEIGHT = 320;
export const CHAT_WINDOW_DEFAULT_WIDTH = 380;
export const CHAT_WINDOW_DEFAULT_HEIGHT = 660;

export interface ChatWindowRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type SideSheetTab = "alerts" | "news" | "board" | "requests";
export type SheetWidthPreset = "narrow" | "half" | "wide";
export type CommPanelTab = SideSheetTab;
export type CommunityUnreadKey = SideSheetTab | "chat";

export type SheetWidthsMap = Readonly<Record<SideSheetTab, SheetWidthPreset>>;
export type UnreadByTabMap = Readonly<Record<CommunityUnreadKey, number>>;

export const DEFAULT_SHEET_WIDTHS: SheetWidthsMap = {
  alerts: "narrow",
  news: "narrow",
  board: "half",
  requests: "half",
};

export function isSideSheetTab(value: unknown): value is SideSheetTab {
  return value === "alerts" || value === "news" || value === "board" || value === "requests";
}

export function isSheetWidthPreset(value: unknown): value is SheetWidthPreset {
  return value === "narrow" || value === "half" || value === "wide";
}

interface PersistedCommPanel {
  readonly open: boolean;
  readonly tab: CommPanelTab;
  readonly sheetWidths: SheetWidthsMap;
  readonly chatOpen: boolean;
  readonly chatRect: ChatWindowRect | null;
  readonly chatBadgeMuted: boolean;
}

export interface CommPanelState extends PersistedCommPanel {
  readonly sheetDragWidth: number | null;
  readonly unreadByTab: UnreadByTabMap;
  readonly unreadChat: number;
  readonly unreadNews: number;
  readonly selectedNewsId: string | null;
  readonly selectedBoardPostId: string | null;
  readonly selectedRequestId: string | null;
  readonly importantBanner: BroadcastItem | null;
  readonly mutedAccountIds: ReadonlySet<string>;
  readonly onlineCount: number | null;
  toggleTab(tab: CommPanelTab): void;
  openTab(tab: CommPanelTab): void;
  toggleChat(): void;
  openChat(): void;
  closeChat(): void;
  setChatRect(rect: ChatWindowRect): void;
  openNewsItem(broadcastId: string): void;
  openBoardPost(postId: string): void;
  selectBoardPost(postId: string | null): void;
  openRequest(requestId: string): void;
  selectRequest(requestId: string | null): void;
  composeRequest(): void;
  close(): void;
  setSheetDragWidth(width: number | null): void;
  setSheetWidth(tab: SideSheetTab, preset: SheetWidthPreset): void;
  setSelectedNewsId(id: string | null): void;
  setSelectedBoardPostId(id: string | null): void;
  setImportantBanner(banner: BroadcastItem | null): void;
  setUnread(tab: CommunityUnreadKey, count: number): void;
  setUnreadNews(count: number): void;
  incrementUnreadChat(): void;
  clearUnreadChat(): void;
  setChatBadgeMuted(muted: boolean): void;
  setMutedAccountIds(ids: Iterable<string>): void;
  addMutedAccount(accountId: string): void;
  removeMutedAccount(accountId: string): void;
  setOnlineCount(count: number | null): void;
}

function sanitizeSheetDragWidth(width: number | null): number | null {
  if (width === null || !Number.isFinite(width)) return null;
  const rounded = Math.round(width);
  return rounded > 0 ? rounded : null;
}

function sanitizeChatWindowRect(raw: unknown): ChatWindowRect | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const { x, y, width, height } = record;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return null;
  }
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(CHAT_WINDOW_MIN_WIDTH, Math.round(width)),
    height: Math.max(CHAT_WINDOW_MIN_HEIGHT, Math.round(height)),
  };
}

function emptyUnreadByTab(): UnreadByTabMap {
  return {
    alerts: 0,
    news: 0,
    board: 0,
    requests: 0,
    chat: 0,
  };
}

function parseSheetWidths(raw: unknown): SheetWidthsMap {
  if (typeof raw !== "object" || raw === null) {
    return { ...DEFAULT_SHEET_WIDTHS };
  }
  const record = raw as Record<string, unknown>;
  return {
    alerts: isSheetWidthPreset(record.alerts) ? record.alerts : DEFAULT_SHEET_WIDTHS.alerts,
    news: isSheetWidthPreset(record.news) ? record.news : DEFAULT_SHEET_WIDTHS.news,
    board: isSheetWidthPreset(record.board) ? record.board : DEFAULT_SHEET_WIDTHS.board,
    requests: isSheetWidthPreset(record.requests) ? record.requests : DEFAULT_SHEET_WIDTHS.requests,
  };
}

function defaultPersisted(): PersistedCommPanel {
  return {
    open: false,
    tab: "news",
    sheetWidths: { ...DEFAULT_SHEET_WIDTHS },
    chatOpen: false,
    chatRect: null,
    chatBadgeMuted: false,
  };
}

export function loadPersistedCommPanel(storage: Pick<Storage, "getItem"> | null = safeLocalStorage()): PersistedCommPanel {
  const fallback = defaultPersisted();
  if (storage === null) return fallback;
  try {
    const raw = storage.getItem(COMM_PANEL_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return fallback;
    const record = parsed as Record<string, unknown>;
    const legacyChatTab = record.tab === "chat" && typeof record.chatOpen !== "boolean";
    const parsedTab: SideSheetTab | null = isSideSheetTab(record.tab) ? record.tab : null;
    return {
      open: legacyChatTab ? false : parsedTab !== null ? record.open === true : false,
      tab: parsedTab ?? fallback.tab,
      sheetWidths: parseSheetWidths(record.sheetWidths),
      chatOpen: legacyChatTab ? record.open === true : record.chatOpen === true,
      chatRect: sanitizeChatWindowRect(record.chatRect),
      chatBadgeMuted: record.chatBadgeMuted === true,
    };
  } catch {
    return fallback;
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function savePersistedCommPanel(state: PersistedCommPanel): void {
  const storage = safeLocalStorage();
  if (storage === null) return;
  try {
    const payload: PersistedCommPanel = {
      open: state.open,
      tab: state.tab,
      sheetWidths: { ...state.sheetWidths },
      chatOpen: state.chatOpen,
      chatRect: state.chatRect === null ? null : { ...state.chatRect },
      chatBadgeMuted: state.chatBadgeMuted,
    };
    storage.setItem(COMM_PANEL_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    return;
  }
}

function widenIfNarrow(sheetWidths: SheetWidthsMap, tab: SideSheetTab): SheetWidthsMap {
  return sheetWidths[tab] === "narrow" ? { ...sheetWidths, [tab]: "half" } : sheetWidths;
}

function withTabUnread(
  prev: CommPanelState,
  tab: CommunityUnreadKey,
  count: number,
): Pick<CommPanelState, "unreadByTab" | "unreadChat" | "unreadNews"> {
  const safeCount = Math.max(0, Math.floor(count));
  const unreadByTab: UnreadByTabMap =
    prev.unreadByTab[tab] === safeCount ? prev.unreadByTab : { ...prev.unreadByTab, [tab]: safeCount };
  return {
    unreadByTab,
    unreadChat: unreadByTab.chat,
    unreadNews: unreadByTab.news,
  };
}

function createRuntimeDefaults(): Pick<
  CommPanelState,
  | "sheetDragWidth"
  | "unreadByTab"
  | "unreadChat"
  | "unreadNews"
  | "selectedNewsId"
  | "selectedBoardPostId"
  | "selectedRequestId"
  | "importantBanner"
  | "mutedAccountIds"
  | "onlineCount"
> {
  return {
    sheetDragWidth: null,
    unreadByTab: emptyUnreadByTab(),
    unreadChat: 0,
    unreadNews: 0,
    selectedNewsId: null,
    selectedBoardPostId: null,
    selectedRequestId: null,
    importantBanner: null,
    mutedAccountIds: new Set<string>(),
    onlineCount: null,
  };
}

export const useCommPanelStore = create<CommPanelState>()((set) => {
  const updatePersisted = (updater: (state: CommPanelState) => Partial<CommPanelState>) =>
    set((prev) => {
      const patch = updater(prev);
      const sheetChanged = "open" in patch || "tab" in patch || "sheetWidths" in patch;
      const finalPatch =
        sheetChanged && prev.sheetDragWidth !== null ? { ...patch, sheetDragWidth: null } : patch;
      const next = { ...prev, ...finalPatch };
      savePersistedCommPanel(next);
      return finalPatch;
    });

  const openForMember = (updater: (state: CommPanelState) => Partial<CommPanelState>) => {
    if (passVisitorGate("community")) updatePersisted(updater);
  };

  return {
    ...loadPersistedCommPanel(),
    ...createRuntimeDefaults(),
    toggleTab: (tab) =>
      openForMember((prev) => {
        if (prev.open && prev.tab === tab) return { open: false };
        return { open: true, tab, ...withTabUnread(prev, tab, 0) };
      }),
    openTab: (tab) =>
      openForMember((prev) => ({
        open: true,
        tab,
        ...withTabUnread(prev, tab, 0),
      })),
    toggleChat: () =>
      openForMember((prev) => {
        if (prev.chatOpen) return { chatOpen: false };
        return { chatOpen: true, ...withTabUnread(prev, "chat", 0) };
      }),
    openChat: () =>
      openForMember((prev) => ({
        chatOpen: true,
        ...withTabUnread(prev, "chat", 0),
      })),
    closeChat: () => updatePersisted(() => ({ chatOpen: false })),
    setChatRect: (rect) =>
      updatePersisted(() => {
        const sanitized = sanitizeChatWindowRect(rect);
        return sanitized === null ? {} : { chatRect: sanitized };
      }),
    openNewsItem: (broadcastId) =>
      openForMember((prev) => ({
        open: true,
        tab: "news",
        selectedNewsId: `b:${broadcastId}`,
        ...withTabUnread(prev, "news", 0),
      })),
    openBoardPost: (postId) =>
      openForMember((prev) => ({
        open: true,
        tab: "board",
        selectedBoardPostId: postId,
        sheetWidths: widenIfNarrow(prev.sheetWidths, "board"),
        ...withTabUnread(prev, "board", 0),
      })),
    selectBoardPost: (postId) =>
      updatePersisted((prev) => ({
        selectedBoardPostId: postId,
        sheetWidths: postId !== null ? widenIfNarrow(prev.sheetWidths, "board") : prev.sheetWidths,
      })),
    openRequest: (requestId) =>
      updatePersisted((prev) => ({
        open: true,
        tab: "requests",
        selectedRequestId: requestId,
        sheetWidths: widenIfNarrow(prev.sheetWidths, "requests"),
      })),
    selectRequest: (requestId) =>
      updatePersisted((prev) => ({
        selectedRequestId: requestId,
        sheetWidths: requestId !== null ? widenIfNarrow(prev.sheetWidths, "requests") : prev.sheetWidths,
      })),
    composeRequest: () =>
      updatePersisted((prev) => ({
        selectedRequestId: null,
        sheetWidths: widenIfNarrow(prev.sheetWidths, "requests"),
      })),
    close: () => updatePersisted(() => ({ open: false })),
    setSheetDragWidth: (width) =>
      set((prev) => {
        const next = sanitizeSheetDragWidth(width);
        return prev.sheetDragWidth === next ? prev : { sheetDragWidth: next };
      }),
    setSheetWidth: (tab, preset) =>
      updatePersisted((prev) => ({
        sheetWidths: prev.sheetWidths[tab] === preset ? prev.sheetWidths : { ...prev.sheetWidths, [tab]: preset },
      })),
    setSelectedNewsId: (selectedNewsId) => set({ selectedNewsId }),
    setSelectedBoardPostId: (selectedBoardPostId) => set({ selectedBoardPostId }),
    setImportantBanner: (importantBanner) => set({ importantBanner }),
    setUnread: (tab, count) => set((prev) => withTabUnread(prev, tab, count)),
    setUnreadNews: (count) => set((prev) => withTabUnread(prev, "news", count)),
    incrementUnreadChat: () =>
      set((prev) => (prev.chatOpen ? prev : withTabUnread(prev, "chat", prev.unreadByTab.chat + 1))),
    clearUnreadChat: () =>
      set((prev) => (prev.unreadByTab.chat === 0 ? prev : withTabUnread(prev, "chat", 0))),
    setChatBadgeMuted: (chatBadgeMuted) => updatePersisted(() => ({ chatBadgeMuted })),
    setMutedAccountIds: (ids) => set({ mutedAccountIds: new Set(ids) }),
    addMutedAccount: (accountId) =>
      set((prev) => {
        if (prev.mutedAccountIds.has(accountId)) return prev;
        const next = new Set(prev.mutedAccountIds);
        next.add(accountId);
        return { mutedAccountIds: next };
      }),
    removeMutedAccount: (accountId) =>
      set((prev) => {
        if (!prev.mutedAccountIds.has(accountId)) return prev;
        const next = new Set(prev.mutedAccountIds);
        next.delete(accountId);
        return { mutedAccountIds: next };
      }),
    setOnlineCount: (onlineCount) => set({ onlineCount }),
  };
});

export function hydrateCommPanelFromStorage(): void {
  useCommPanelStore.setState({
    ...loadPersistedCommPanel(),
    ...createRuntimeDefaults(),
  });
}

export function syncInboxToCommPanel(data: Pick<InboxResponse, "unreadCount" | "importantBanner">): void {
  const store = useCommPanelStore.getState();
  if (!(store.open && store.tab === "news")) {
    store.setUnreadNews(data.unreadCount);
  }
  store.setImportantBanner(
    data.importantBanner && data.importantBanner.retractedAtMs == null ? data.importantBanner : null,
  );
}
