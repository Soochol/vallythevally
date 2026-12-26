import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHAT_WINDOW_MIN_HEIGHT,
  CHAT_WINDOW_MIN_WIDTH,
  COMM_PANEL_STORAGE_KEY,
  hydrateCommPanelFromStorage,
  loadPersistedCommPanel,
  syncImportantBanner,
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

  it("채팅 창이 닫혀 있을 때만 안 읽은 채팅을 세고 열면 0으로 돌린다", () => {
    const store = useCommPanelStore.getState();
    store.incrementUnreadChat();
    store.incrementUnreadChat();
    expect(useCommPanelStore.getState().unreadChat).toBe(2);

    store.toggleChat();
    expect(useCommPanelStore.getState()).toMatchObject({ chatOpen: true, unreadChat: 0 });
    store.incrementUnreadChat();
    expect(useCommPanelStore.getState().unreadChat).toBe(0);

    store.toggleChat();
    store.incrementUnreadChat();
    expect(useCommPanelStore.getState()).toMatchObject({ chatOpen: false, unreadChat: 1 });
    store.openChat();
    expect(useCommPanelStore.getState()).toMatchObject({ chatOpen: true, unreadChat: 0 });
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

  it("옛 판 상태가 저장돼 있으면 판 값은 버리고 채팅 창 값만 읽는다", () => {
    localStorage.setItem(
      COMM_PANEL_STORAGE_KEY,
      JSON.stringify({ open: true, tab: "board", sheetWidths: { board: "wide" }, chatOpen: true, chatRect: { x: 320, y: 80, width: 380, height: 500 }, chatBadgeMuted: true }),
    );
    hydrateCommPanelFromStorage();
    const state = useCommPanelStore.getState();
    expect(state).toMatchObject({ chatOpen: true, chatRect: { x: 320, y: 80, width: 380, height: 500 }, chatBadgeMuted: true });
    expect(state).not.toHaveProperty("open");

    state.closeChat();
    expect(JSON.parse(localStorage.getItem(COMM_PANEL_STORAGE_KEY)!)).toEqual({ chatOpen: false, chatRect: { x: 320, y: 80, width: 380, height: 500 }, chatBadgeMuted: true });
  });

  it("옛 채팅 탭 저장값은 열려 있던 채팅 창으로 옮긴다", () => {
    localStorage.setItem(COMM_PANEL_STORAGE_KEY, JSON.stringify({ open: true, tab: "chat", width: 360, chatBadgeMuted: true }));
    expect(loadPersistedCommPanel(localStorage)).toEqual({ chatOpen: true, chatRect: null, chatBadgeMuted: true });
    localStorage.setItem(COMM_PANEL_STORAGE_KEY, JSON.stringify({ open: false, tab: "chat" }));
    expect(loadPersistedCommPanel(localStorage)).toEqual({ chatOpen: false, chatRect: null, chatBadgeMuted: false });
  });

  it("거둔 중요 공지는 띠에 올리지 않는다", () => {
    const banner = { id: "b1", kind: "broadcast", severity: "important", title: "점검 공지", body: "내용", createdAtMs: 1000, visibleUntilMs: 2000 } as const;
    syncImportantBanner({ importantBanner: banner });
    expect(useCommPanelStore.getState().importantBanner?.id).toBe("b1");
    syncImportantBanner({ importantBanner: { ...banner, retractedAtMs: 1500 } });
    expect(useCommPanelStore.getState().importantBanner).toBeNull();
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
