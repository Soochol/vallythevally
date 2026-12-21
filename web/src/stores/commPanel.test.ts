import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clampCommPanelWidth,
  COMM_PANEL_DEFAULT_WIDTH,
  COMM_PANEL_MAX_WIDTH,
  COMM_PANEL_MIN_WIDTH,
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

  it("clamps panel width between 280 and 480", () => {
    expect(clampCommPanelWidth(100)).toBe(COMM_PANEL_MIN_WIDTH);
    expect(clampCommPanelWidth(280)).toBe(280);
    expect(clampCommPanelWidth(355.6)).toBe(356);
    expect(clampCommPanelWidth(640)).toBe(COMM_PANEL_MAX_WIDTH);
    expect(clampCommPanelWidth(Number.NaN)).toBe(COMM_PANEL_DEFAULT_WIDTH);

    useCommPanelStore.getState().setWidth(120);
    expect(useCommPanelStore.getState().width).toBe(280);
    useCommPanelStore.getState().setWidth(900);
    expect(useCommPanelStore.getState().width).toBe(480);
    useCommPanelStore.getState().setWidth(360);
    expect(useCommPanelStore.getState().width).toBe(360);
  });

  it("clears only the opened tab unread count without touching other tabs", () => {
    const tabs: readonly CommPanelTab[] = ["symbol", "news", "board", "chat"];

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
      expect(state.unreadByTab[target]).toBe(0);

      for (const other of tabs) {
        if (other === target) continue;
        expect(state.unreadByTab[other]).toBeGreaterThan(0);
      }
      expect(state.unreadChat).toBe(state.unreadByTab.chat);
      expect(state.unreadNews).toBe(state.unreadByTab.news);
    }
  });

  it("toggles tabs and keeps chat unread suppressed while chat tab is open", () => {
    const store = useCommPanelStore.getState();
    store.incrementUnreadChat();
    store.incrementUnreadChat();
    expect(useCommPanelStore.getState().unreadChat).toBe(2);

    store.toggleTab("chat");
    expect(useCommPanelStore.getState().open).toBe(true);
    expect(useCommPanelStore.getState().tab).toBe("chat");
    expect(useCommPanelStore.getState().unreadChat).toBe(0);

    store.incrementUnreadChat();
    expect(useCommPanelStore.getState().unreadChat).toBe(0);

    store.toggleTab("chat");
    expect(useCommPanelStore.getState().open).toBe(false);

    store.openTab("news");
    expect(useCommPanelStore.getState().open).toBe(true);
    expect(useCommPanelStore.getState().tab).toBe("news");

    store.incrementUnreadChat();
    expect(useCommPanelStore.getState().unreadChat).toBe(1);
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

  it("persists open, tab, width, sheetWidths, and chatBadgeMuted to localStorage", () => {
    const store = useCommPanelStore.getState();
    store.openTab("board");
    store.setWidth(410);
    store.setSheetWidth("board", "wide");
    store.setSheetWidth("symbol", "narrow");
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

    const raw = localStorage.getItem(COMM_PANEL_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!)).toEqual({
      open: true,
      tab: "board",
      width: 410,
      sheetWidths: {
        symbol: "narrow",
        news: "narrow",
        board: "wide",
      },
      chatBadgeMuted: true,
    });

    const restored = loadPersistedCommPanel(localStorage);
    expect(restored).toEqual({
      open: true,
      tab: "board",
      width: 410,
      sheetWidths: {
        symbol: "narrow",
        news: "narrow",
        board: "wide",
      },
      chatBadgeMuted: true,
    });
  });

  it("hydrates legacy JSON payloads missing sheetWidths using defaults", () => {
    localStorage.setItem(
      COMM_PANEL_STORAGE_KEY,
      JSON.stringify({ open: true, tab: "news", width: 350, chatBadgeMuted: false }),
    );
    const restored = loadPersistedCommPanel(localStorage);
    expect(restored).toEqual({
      open: true,
      tab: "news",
      width: 350,
      sheetWidths: DEFAULT_SHEET_WIDTHS,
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
});
