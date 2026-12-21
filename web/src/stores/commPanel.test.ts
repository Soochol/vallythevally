import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHAT_WINDOW_MIN_HEIGHT,
  CHAT_WINDOW_MIN_WIDTH,
  COMM_PANEL_STORAGE_KEY,
  type CommPanelTab,
  DEFAULT_SHEET_WIDTHS,
  hydrateCommPanelFromStorage,
  loadPersistedCommPanel,
  syncInboxToCommPanel,
  useCommPanelStore,
} from "./commPanel";

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => {
      map.clear();
    },
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    get length() {
      return map.size;
    },
  };
}

describe("commPanel store", () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  beforeEach(() => {
    const storage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: storage,
      configurable: true,
      writable: true,
    });
    hydrateCommPanelFromStorage();
  });

  afterEach(() => {
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
    } else {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  it("tracks runtime-only sheetDragWidth without persisting it and resets it on sheet transitions", () => {
    const store = useCommPanelStore.getState();
    store.openTab("board");
    store.setSheetDragWidth(512.6);
    expect(useCommPanelStore.getState().sheetDragWidth).toBe(513);

    const raw = localStorage.getItem(COMM_PANEL_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!)).not.toHaveProperty("sheetDragWidth");

    store.setSheetDragWidth(0);
    expect(useCommPanelStore.getState().sheetDragWidth).toBeNull();
    store.setSheetDragWidth(-20);
    expect(useCommPanelStore.getState().sheetDragWidth).toBeNull();
    store.setSheetDragWidth(Number.NaN);
    expect(useCommPanelStore.getState().sheetDragWidth).toBeNull();

    store.setSheetDragWidth(480);
    store.toggleTab("news");
    expect(useCommPanelStore.getState().sheetDragWidth).toBeNull();

    store.setSheetDragWidth(480);
    store.openTab("symbol");
    expect(useCommPanelStore.getState().sheetDragWidth).toBeNull();

    store.setSheetDragWidth(480);
    store.openNewsItem("bc-1");
    expect(useCommPanelStore.getState().sheetDragWidth).toBeNull();

    store.setSheetDragWidth(480);
    store.openBoardPost("post-1");
    expect(useCommPanelStore.getState().sheetDragWidth).toBeNull();

    store.setSheetDragWidth(480);
    store.setSheetWidth("board", "wide");
    expect(useCommPanelStore.getState().sheetDragWidth).toBeNull();

    store.setSheetDragWidth(480);
    store.close();
    expect(useCommPanelStore.getState().sheetDragWidth).toBeNull();

    store.openTab("board");
    store.setSheetDragWidth(520);
    hydrateCommPanelFromStorage();
    expect(useCommPanelStore.getState().sheetDragWidth).toBeNull();
  });

  it("clears only the opened side sheet tab unread count without touching other tabs or chat", () => {
    const tabs: readonly CommPanelTab[] = ["symbol", "news", "board"];

    for (const target of tabs) {
      hydrateCommPanelFromStorage();
      const store = useCommPanelStore.getState();
      store.setUnread("symbol", 2);
      store.setUnread("news", 3);
      store.setUnread("board", 4);
      store.setUnread("chat", 5);

      store.toggleTab(target);
      const state = useCommPanelStore.getState();
      expect(state.open).toBe(true);
      expect(state.tab).toBe(target);
      expect(state.chatOpen).toBe(false);
      expect(state.unreadByTab[target]).toBe(0);
      expect(state.unreadByTab.chat).toBe(5);

      for (const other of tabs) {
        if (other === target) continue;
        expect(state.unreadByTab[other]).toBeGreaterThan(0);
      }
      expect(state.unreadChat).toBe(state.unreadByTab.chat);
      expect(state.unreadNews).toBe(state.unreadByTab.news);
    }
  });

  it("toggles floating chat independently of side sheets and suppresses unread while open", () => {
    const store = useCommPanelStore.getState();
    store.openTab("news");
    store.incrementUnreadChat();
    store.incrementUnreadChat();
    expect(useCommPanelStore.getState().unreadChat).toBe(2);
    expect(useCommPanelStore.getState().open).toBe(true);
    expect(useCommPanelStore.getState().tab).toBe("news");

    store.toggleChat();
    expect(useCommPanelStore.getState().chatOpen).toBe(true);
    expect(useCommPanelStore.getState().unreadChat).toBe(0);
    expect(useCommPanelStore.getState().open).toBe(true);
    expect(useCommPanelStore.getState().tab).toBe("news");

    store.incrementUnreadChat();
    expect(useCommPanelStore.getState().unreadChat).toBe(0);

    store.close();
    expect(useCommPanelStore.getState().open).toBe(false);
    expect(useCommPanelStore.getState().chatOpen).toBe(true);

    store.toggleChat();
    expect(useCommPanelStore.getState().chatOpen).toBe(false);

    store.incrementUnreadChat();
    expect(useCommPanelStore.getState().unreadChat).toBe(1);

    store.openChat();
    expect(useCommPanelStore.getState().chatOpen).toBe(true);
    expect(useCommPanelStore.getState().unreadChat).toBe(0);

    store.closeChat();
    expect(useCommPanelStore.getState().chatOpen).toBe(false);
  });

  it("sanitizes and persists chatRect via setChatRect", () => {
    const store = useCommPanelStore.getState();
    store.setChatRect({ x: 120.4, y: 45.6, width: 100, height: 150 });
    expect(useCommPanelStore.getState().chatRect).toEqual({
      x: 120,
      y: 46,
      width: CHAT_WINDOW_MIN_WIDTH,
      height: CHAT_WINDOW_MIN_HEIGHT,
    });

    store.setChatRect({ x: Number.NaN, y: 10, width: 320, height: 440 });
    expect(useCommPanelStore.getState().chatRect).toEqual({
      x: 120,
      y: 46,
      width: CHAT_WINDOW_MIN_WIDTH,
      height: CHAT_WINDOW_MIN_HEIGHT,
    });
  });

  it("opens news item, clears news unread, selects broadcast, and widens narrow news sheet to half", () => {
    const store = useCommPanelStore.getState();
    store.setUnreadNews(4);
    expect(useCommPanelStore.getState().sheetWidths.news).toBe("narrow");

    store.openNewsItem("bc-42");
    const afterNarrow = useCommPanelStore.getState();
    expect(afterNarrow.open).toBe(true);
    expect(afterNarrow.tab).toBe("news");
    expect(afterNarrow.selectedNewsId).toBe("b:bc-42");
    expect(afterNarrow.unreadNews).toBe(0);
    expect(afterNarrow.sheetWidths.news).toBe("half");

    store.setSheetWidth("news", "wide");
    store.openNewsItem("bc-99");
    expect(useCommPanelStore.getState().sheetWidths.news).toBe("wide");
    expect(useCommPanelStore.getState().selectedNewsId).toBe("b:bc-99");
  });

  it("persists open, tab, sheetWidths, chatOpen, chatRect, and chatBadgeMuted to localStorage", () => {
    const store = useCommPanelStore.getState();
    store.openTab("board");
    store.setSheetWidth("board", "wide");
    store.setSheetWidth("symbol", "narrow");
    store.openChat();
    store.setChatRect({ x: 320, y: 80, width: 380, height: 500 });
    store.setChatBadgeMuted(true);
    store.setPinnedSymbol("005930");
    store.setUnreadNews(5);
    store.setSelectedBoardPostId("post-1");
    store.setImportantBanner({
      id: "b1",
      kind: "broadcast",
      severity: "important",
      title: "점검 공지",
      body: "내용",
      createdAtMs: 1000,
      visibleUntilMs: 2000,
    });

    const expected = {
      open: true,
      tab: "board",
      sheetWidths: {
        symbol: "narrow",
        news: "narrow",
        board: "wide",
      },
      chatOpen: true,
      chatRect: {
        x: 320,
        y: 80,
        width: 380,
        height: 500,
      },
      chatBadgeMuted: true,
    };

    const raw = localStorage.getItem(COMM_PANEL_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!)).toEqual(expected);
    expect(loadPersistedCommPanel(localStorage)).toEqual(expected);
  });

  it("hydrates legacy JSON payloads and migrates legacy tab='chat' to floating chatOpen", () => {
    localStorage.setItem(
      COMM_PANEL_STORAGE_KEY,
      JSON.stringify({ open: true, tab: "news", width: 350, chatBadgeMuted: false }),
    );
    expect(loadPersistedCommPanel(localStorage)).toEqual({
      open: true,
      tab: "news",
      sheetWidths: DEFAULT_SHEET_WIDTHS,
      chatOpen: false,
      chatRect: null,
      chatBadgeMuted: false,
    });

    localStorage.setItem(
      COMM_PANEL_STORAGE_KEY,
      JSON.stringify({ open: true, tab: "chat", width: 360, chatBadgeMuted: true }),
    );
    expect(loadPersistedCommPanel(localStorage)).toEqual({
      open: false,
      tab: "symbol",
      sheetWidths: DEFAULT_SHEET_WIDTHS,
      chatOpen: true,
      chatRect: null,
      chatBadgeMuted: true,
    });

    localStorage.setItem(
      COMM_PANEL_STORAGE_KEY,
      JSON.stringify({ open: false, tab: "chat", width: 360, chatBadgeMuted: false }),
    );
    expect(loadPersistedCommPanel(localStorage)).toEqual({
      open: false,
      tab: "symbol",
      sheetWidths: DEFAULT_SHEET_WIDTHS,
      chatOpen: false,
      chatRect: null,
      chatBadgeMuted: false,
    });

    localStorage.setItem(
      COMM_PANEL_STORAGE_KEY,
      JSON.stringify({ open: true, tab: "unknown", chatOpen: false, chatRect: { x: "bad" } }),
    );
    expect(loadPersistedCommPanel(localStorage)).toEqual({
      open: false,
      tab: "symbol",
      sheetWidths: DEFAULT_SHEET_WIDTHS,
      chatOpen: false,
      chatRect: null,
      chatBadgeMuted: false,
    });
  });

  it("widens narrow sheet on selectNewsItem/selectBoardPost/openBoardPost and syncs inbox without overwriting open news badge", () => {
    const store = useCommPanelStore.getState();
    store.setSheetWidth("board", "narrow");
    store.setUnread("board", 2);
    store.openBoardPost("post-77");
    expect(useCommPanelStore.getState().open).toBe(true);
    expect(useCommPanelStore.getState().tab).toBe("board");
    expect(useCommPanelStore.getState().selectedBoardPostId).toBe("post-77");
    expect(useCommPanelStore.getState().sheetWidths.board).toBe("half");
    expect(useCommPanelStore.getState().unreadByTab.board).toBe(0);

    store.setSheetWidth("board", "narrow");
    store.selectBoardPost("post-88");
    expect(useCommPanelStore.getState().selectedBoardPostId).toBe("post-88");
    expect(useCommPanelStore.getState().sheetWidths.board).toBe("half");

    store.setSheetWidth("news", "narrow");
    store.selectNewsItem("b:bc-1");
    expect(useCommPanelStore.getState().selectedNewsId).toBe("b:bc-1");
    expect(useCommPanelStore.getState().sheetWidths.news).toBe("half");

    store.close();
    syncInboxToCommPanel({ unreadCount: 3, importantBanner: null });
    expect(useCommPanelStore.getState().unreadNews).toBe(3);

    store.openTab("news");
    expect(useCommPanelStore.getState().unreadNews).toBe(0);
    syncInboxToCommPanel({ unreadCount: 3, importantBanner: null });
    expect(useCommPanelStore.getState().unreadNews).toBe(0);
  });

  it("tracks mutedAccountIds and onlineCount in runtime state without persisting them", () => {
    const store = useCommPanelStore.getState();
    store.setMutedAccountIds(["acct-1", "acct-2"]);
    store.addMutedAccount("acct-3");
    store.removeMutedAccount("acct-1");
    store.setOnlineCount(27);

    const state = useCommPanelStore.getState();
    expect([...state.mutedAccountIds].sort()).toEqual(["acct-2", "acct-3"]);
    expect(state.onlineCount).toBe(27);

    store.openChat();
    const raw = localStorage.getItem(COMM_PANEL_STORAGE_KEY);
    expect(raw).not.toBeNull();
    const persisted = JSON.parse(raw!) as Record<string, unknown>;
    expect(persisted).not.toHaveProperty("mutedAccountIds");
    expect(persisted).not.toHaveProperty("onlineCount");
  });
});
