import { beforeEach, expect, test } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { SEATS_PER_KEY, watchlistCapToast } from "../../vault-client/directFeedCopy";
import { addToActiveWatchlist } from "./themeQuickEdit";

beforeEach(() => {
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useKeyPresenceStore.getState().setEngine("off");
  useSelectionStore.setState({ putTarget: null, toast: null, toasts: [] });
  useUiStore.setState((s) => ({ ...s, prefs: { ...DEFAULT_UI_PREFS, activeWatchlistId: "L" } }));
});

test("단일 그룹 관심종목에 빠른 추가하면 그 그룹에 넣고 중복이면 목록 이름으로 알린다", () => {
  useWatchlistStore.getState().load(
    [{ id: "L", name: "기본", symbols: [], groups: [{ id: "g1", name: "기본", symbols: [] }] }],
    1,
  );
  addToActiveWatchlist("005930", "삼성전자");
  expect(useWatchlistStore.getState().lists[0]!.groups[0]!.symbols).toEqual(["005930"]);
  expect(useSelectionStore.getState().toast?.text).toBe("기본에 넣었습니다: 삼성전자");

  addToActiveWatchlist("005930", "삼성전자");
  expect(useSelectionStore.getState().toast?.text).toBe("이미 기본에 있습니다: 삼성전자");
});

test("그룹이 2개 이상인 관심종목은 넣을 곳 기억값이 없으면 첫 그룹에, 기억값이 있으면 그 그룹에 넣는다", () => {
  useWatchlistStore.getState().load(
    [{
      id: "L",
      name: "기본",
      symbols: [],
      groups: [
        { id: "g1", name: "반도체", symbols: [] },
        { id: "g2", name: "2차전지", symbols: [] },
      ],
    }],
    1,
  );
  addToActiveWatchlist("005930", "삼성전자");
  expect(useWatchlistStore.getState().lists[0]!.groups).toEqual([
    { id: "g1", name: "반도체", symbols: ["005930"] },
    { id: "g2", name: "2차전지", symbols: [] },
  ]);
  expect(useSelectionStore.getState().toast?.text).toBe("기본 · 반도체에 넣었습니다: 삼성전자");

  useSelectionStore.setState({ putTarget: { listId: "L", groupId: "g2" } });
  addToActiveWatchlist("086520", "에코프로");
  expect(useWatchlistStore.getState().lists[0]!.groups).toEqual([
    { id: "g1", name: "반도체", symbols: ["005930"] },
    { id: "g2", name: "2차전지", symbols: ["086520"] },
  ]);
  expect(useSelectionStore.getState().toast?.text).toBe("기본 · 2차전지에 넣었습니다: 에코프로");
});

test("키 사용자 한도에 차면 빠른 추가를 막고 중립 안내 토스트를 보인다", () => {
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  const presence = useKeyPresenceStore.getState();
  presence.setEngine("ready");
  const keyId = "A".repeat(43);
  presence.receiveKeys([{ id: keyId, broker: "kiwoom", alias: "주계좌" }]);
  presence.receiveEvent({ type: "key", key: keyId, view: { type: "ready" } });
  presence.setOwner(keyId, "owned");

  const full = Array.from({ length: SEATS_PER_KEY }, (_, i) => String(100000 + i));
  useWatchlistStore.getState().load(
    [{ id: "L", name: "기본", symbols: full, groups: [{ id: "g1", name: "기본", symbols: full }] }],
    1,
  );
  addToActiveWatchlist("999999", "새종목");
  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(SEATS_PER_KEY);
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(SEATS_PER_KEY));
});
