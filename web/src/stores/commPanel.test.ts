import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clampCommPanelWidth,
  COMM_PANEL_DEFAULT_WIDTH,
  COMM_PANEL_MAX_WIDTH,
  COMM_PANEL_MIN_WIDTH,
  COMM_PANEL_STORAGE_KEY,
  hydrateCommPanelFromStorage,
  loadPersistedCommPanel,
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

  it("toggles tabs and clears chat unread when chat tab opens", () => {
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

  it("persists only open, tab, width, and chatBadgeMuted to localStorage", () => {
    const store = useCommPanelStore.getState();
    store.openTab("news");
    store.setWidth(410);
    store.setChatBadgeMuted(true);
    store.setPinnedSymbol("005930");
    store.setUnreadNews(5);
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
      tab: "news",
      width: 410,
      chatBadgeMuted: true,
    });

    const restored = loadPersistedCommPanel(localStorage);
    expect(restored).toEqual({
      open: true,
      tab: "news",
      width: 410,
      chatBadgeMuted: true,
    });
  });
});
