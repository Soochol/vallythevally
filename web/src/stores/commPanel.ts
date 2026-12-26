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

interface PersistedCommPanel {
  readonly chatOpen: boolean;
  readonly chatRect: ChatWindowRect | null;
  readonly chatBadgeMuted: boolean;
}

export interface CommPanelState extends PersistedCommPanel {
  readonly unreadChat: number;
  readonly importantBanner: BroadcastItem | null;
  readonly mutedAccountIds: ReadonlySet<string>;
  readonly onlineCount: number | null;
  toggleChat(): void;
  openChat(): void;
  closeChat(): void;
  setChatRect(rect: ChatWindowRect): void;
  setImportantBanner(banner: BroadcastItem | null): void;
  incrementUnreadChat(): void;
  clearUnreadChat(): void;
  setChatBadgeMuted(muted: boolean): void;
  setMutedAccountIds(ids: Iterable<string>): void;
  addMutedAccount(accountId: string): void;
  removeMutedAccount(accountId: string): void;
  setOnlineCount(count: number | null): void;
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

function defaultPersisted(): PersistedCommPanel {
  return {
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
    return {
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
      chatOpen: state.chatOpen,
      chatRect: state.chatRect === null ? null : { ...state.chatRect },
      chatBadgeMuted: state.chatBadgeMuted,
    };
    storage.setItem(COMM_PANEL_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    return;
  }
}

function createRuntimeDefaults(): Pick<CommPanelState, "unreadChat" | "importantBanner" | "mutedAccountIds" | "onlineCount"> {
  return {
    unreadChat: 0,
    importantBanner: null,
    mutedAccountIds: new Set<string>(),
    onlineCount: null,
  };
}

export const useCommPanelStore = create<CommPanelState>()((set) => {
  const updatePersisted = (updater: (state: CommPanelState) => Partial<CommPanelState>) =>
    set((prev) => {
      const patch = updater(prev);
      savePersistedCommPanel({ ...prev, ...patch });
      return patch;
    });

  const openForMember = (updater: (state: CommPanelState) => Partial<CommPanelState>) => {
    if (passVisitorGate("community")) updatePersisted(updater);
  };

  return {
    ...loadPersistedCommPanel(),
    ...createRuntimeDefaults(),
    toggleChat: () => openForMember((prev) => (prev.chatOpen ? { chatOpen: false } : { chatOpen: true, unreadChat: 0 })),
    openChat: () => openForMember(() => ({ chatOpen: true, unreadChat: 0 })),
    closeChat: () => updatePersisted(() => ({ chatOpen: false })),
    setChatRect: (rect) =>
      updatePersisted(() => {
        const sanitized = sanitizeChatWindowRect(rect);
        return sanitized === null ? {} : { chatRect: sanitized };
      }),
    setImportantBanner: (importantBanner) => set({ importantBanner }),
    incrementUnreadChat: () => set((prev) => (prev.chatOpen ? prev : { unreadChat: prev.unreadChat + 1 })),
    clearUnreadChat: () => set((prev) => (prev.unreadChat === 0 ? prev : { unreadChat: 0 })),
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

export function syncImportantBanner({ importantBanner }: Pick<InboxResponse, "importantBanner">): void {
  useCommPanelStore.getState().setImportantBanner(importantBanner && importantBanner.retractedAtMs == null ? importantBanner : null);
}
