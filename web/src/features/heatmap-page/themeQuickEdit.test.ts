import { beforeEach, expect, test } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { WATCH_SYMBOLS_PER_KEY, watchlistCapToast } from "../../vault-client/directFeedCopy";
import { addToWatchlist } from "./themeQuickEdit";

beforeEach(() => {
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useKeyPresenceStore.getState().setEngine("off");
  useSelectionStore.setState({ putTarget: null, toast: null, toasts: [] });
  useUiStore.setState((s) => ({ ...s, prefs: { ...DEFAULT_UI_PREFS } }));
});

test("메모가 없는 관심종목에 빠른 추가하면 목록 끝에 넣고 중복이면 관심종목으로 알린다", () => {
  useWatchlistStore.getState().load(
    [{ id: "L", name: "기본", symbols: [], groups: [{ id: "g1", name: "", symbols: [] }] }],
    1,
  );
  addToWatchlist("005930", "삼성전자");
  expect(useWatchlistStore.getState().lists[0]!.groups[0]!.symbols).toEqual(["005930"]);
  expect(useSelectionStore.getState().toast?.text).toBe("관심종목에 넣었습니다: 삼성전자");

  addToWatchlist("005930", "삼성전자");
  expect(useSelectionStore.getState().toast?.text).toBe("이미 관심종목에 있습니다: 삼성전자");
});

test("여러 목록이 있으면 putTarget.listId의 첫 그룹에 넣고 없으면 첫 목록 첫 그룹에 넣는다", () => {
  useWatchlistStore.getState().load(
    [
      {
        id: "L",
        name: "기본",
        symbols: [],
        groups: [
          { id: "g1", name: "반도체", symbols: [] },
          { id: "g2", name: "2차전지", symbols: [] },
        ],
      },
      {
        id: "L2",
        name: "스윙",
        symbols: [],
        groups: [
          { id: "g3", name: "주도주", symbols: [] },
          { id: "g4", name: "후보", symbols: [] },
        ],
      },
    ],
    1,
  );
  addToWatchlist("005930", "삼성전자");
  expect(useWatchlistStore.getState().lists[0]!.groups).toEqual([
    { id: "g1", name: "반도체", symbols: ["005930"] },
    { id: "g2", name: "2차전지", symbols: [] },
  ]);
  expect(useSelectionStore.getState().toast?.text).toBe("관심종목 · 반도체에 넣었습니다: 삼성전자");

  useSelectionStore.setState({ putTarget: { listId: "L2", groupId: "g4" } });
  addToWatchlist("086520", "에코프로");
  expect(useWatchlistStore.getState().lists[1]!.groups).toEqual([
    { id: "g3", name: "주도주", symbols: ["086520"] },
    { id: "g4", name: "후보", symbols: [] },
  ]);
  expect(useSelectionStore.getState().toast?.text).toBe("관심종목 · 주도주에 넣었습니다: 에코프로");
});

test("키 사용자 한도에 차면 빠른 추가를 막고 중립 안내 토스트를 보인다", () => {
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  const presence = useKeyPresenceStore.getState();
  presence.setEngine("ready");
  const keyId = "A".repeat(43);
  presence.receiveKeys([{ id: keyId, broker: "kiwoom", alias: "주계좌" }]);
  presence.receiveEvent({ type: "key", key: keyId, view: { type: "ready" } });
  presence.setOwner(keyId, "owned");

  const full = Array.from({ length: WATCH_SYMBOLS_PER_KEY }, (_, i) => String(100000 + i));
  useWatchlistStore.getState().load(
    [{ id: "L", name: "기본", symbols: full, groups: [{ id: "g1", name: "기본", symbols: full }] }],
    1,
  );
  addToWatchlist("999999", "새종목");
  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(WATCH_SYMBOLS_PER_KEY);
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(WATCH_SYMBOLS_PER_KEY));
});
