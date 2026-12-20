import { create } from "zustand";
import type { BroadcastItem } from "../api/community";

export const COMM_PANEL_STORAGE_KEY = "vally.commPanel";
export const COMM_PANEL_MIN_WIDTH = 280;
export const COMM_PANEL_MAX_WIDTH = 480;
export const COMM_PANEL_DEFAULT_WIDTH = 320;

export type CommPanelTab = "symbol" | "chat" | "news";

interface PersistedCommPanel {
  readonly open: boolean;
  readonly tab: CommPanelTab;
  readonly width: number;
  readonly chatBadgeMuted: boolean;
}

export interface CommPanelState extends PersistedCommPanel {
  readonly pinnedSymbol: string | null;
  readonly unreadChat: number;
  readonly unreadNews: number;
  readonly importantBanner: BroadcastItem | null;
  toggleTab(tab: CommPanelTab): void;
  openTab(tab: CommPanelTab): void;
  close(): void;
  setWidth(width: number): void;
  setPinnedSymbol(symbol: string | null): void;
  setImportantBanner(banner: BroadcastItem | null): void;
  setUnreadNews(count: number): void;
  incrementUnreadChat(): void;
  clearUnreadChat(): void;
  setChatBadgeMuted(muted: boolean): void;
}

export function clampCommPanelWidth(width: number): number {
  if (!Number.isFinite(width)) return COMM_PANEL_DEFAULT_WIDTH;
  return Math.min(COMM_PANEL_MAX_WIDTH, Math.max(COMM_PANEL_MIN_WIDTH, Math.round(width)));
}

function isCommPanelTab(value: unknown): value is CommPanelTab {
  return value === "symbol" || value === "chat" || value === "news";
}

function defaultPersisted(): PersistedCommPanel {
  return {
    open: false,
    tab: "symbol",
    width: COMM_PANEL_DEFAULT_WIDTH,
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
    return {
      open: record.open === true,
      tab: isCommPanelTab(record.tab) ? record.tab : fallback.tab,
      width: typeof record.width === "number" ? clampCommPanelWidth(record.width) : fallback.width,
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
      width: state.width,
      chatBadgeMuted: state.chatBadgeMuted,
    };
    storage.setItem(COMM_PANEL_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    return;
  }
}

function createInitialState(): Omit<
  CommPanelState,
  | "toggleTab"
  | "openTab"
  | "close"
  | "setWidth"
  | "setPinnedSymbol"
  | "setImportantBanner"
  | "setUnreadNews"
  | "incrementUnreadChat"
  | "clearUnreadChat"
  | "setChatBadgeMuted"
> {
  return {
    ...loadPersistedCommPanel(),
    pinnedSymbol: null,
    unreadChat: 0,
    unreadNews: 0,
    importantBanner: null,
  };
}

export const useCommPanelStore = create<CommPanelState>()((set) => {
  const updatePersisted = (updater: (state: CommPanelState) => Partial<CommPanelState>) =>
    set((prev) => {
      const patch = updater(prev);
      const next = { ...prev, ...patch };
      savePersistedCommPanel(next);
      return patch;
    });

  return {
    ...createInitialState(),
    toggleTab: (tab) =>
      updatePersisted((prev) => {
        if (prev.open && prev.tab === tab) return { open: false };
        return { open: true, tab, unreadChat: tab === "chat" ? 0 : prev.unreadChat };
      }),
    openTab: (tab) =>
      updatePersisted((prev) => ({
        open: true,
        tab,
        unreadChat: tab === "chat" ? 0 : prev.unreadChat,
      })),
    close: () => updatePersisted(() => ({ open: false })),
    setWidth: (width) => updatePersisted(() => ({ width: clampCommPanelWidth(width) })),
    setPinnedSymbol: (pinnedSymbol) => set({ pinnedSymbol }),
    setImportantBanner: (importantBanner) => set({ importantBanner }),
    setUnreadNews: (count) => set({ unreadNews: Math.max(0, Math.floor(count)) }),
    incrementUnreadChat: () =>
      set((prev) => (prev.open && prev.tab === "chat" ? prev : { unreadChat: prev.unreadChat + 1 })),
    clearUnreadChat: () => set((prev) => (prev.unreadChat === 0 ? prev : { unreadChat: 0 })),
    setChatBadgeMuted: (chatBadgeMuted) => updatePersisted(() => ({ chatBadgeMuted })),
  };
});

export function hydrateCommPanelFromStorage(): void {
  const persisted = loadPersistedCommPanel();
  useCommPanelStore.setState({
    ...persisted,
    pinnedSymbol: null,
    unreadChat: 0,
    unreadNews: 0,
    importantBanner: null,
  });
}
