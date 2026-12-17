import { beforeEach, expect, test } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { DEFAULT_WATCHLISTS, FIRST_WATCH_GROUP_ID, FIRST_WATCHLIST_ID } from "../../lib/watchlist";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { WATCH_SYMBOLS_PER_KEY, watchlistCapToast } from "../../vault-client/directFeedCopy";
import { putSymbolWithToast, putSymbolInNewMemo } from "./groupActions";
import {
  applyWatchPackToList,
  createWatchGroupWithSymbol,
  removeSymbolFromAllWatchlists,
  removeSymbolFromWatchlist,
  toggleWatchGroup,
  toggleWatchList,
} from "./membershipActions";
import { THEME_WATCH_PACKS } from "../../lib/watchPacks";

function enableSingleDirectKey() {
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  const presence = useKeyPresenceStore.getState();
  presence.setEngine("off");
  presence.setEngine("ready");
  const keyId = "A".repeat(43);
  presence.receiveKeys([{ id: keyId, broker: "kiwoom", alias: "주계좌" }]);
  presence.receiveEvent({ type: "key", key: keyId, view: { type: "ready" } });
  presence.setOwner(keyId, "owned");
}

beforeEach(() => {
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useKeyPresenceStore.getState().setEngine("off");
  useSelectionStore.setState({ toast: null });
  useWatchlistStore.getState().load(DEFAULT_WATCHLISTS);
});

test("그룹 토글은 스토어 상태로 추가·중복 유지·마지막 소속 해제 시 목록 제거를 처리하고 no-op이면 알리지 않는다", () => {
  useWatchlistStore.getState().load([{
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["005930"],
    groups: [
      { id: "g1", name: "반도체", symbols: ["005930"] },
      { id: "g2", name: "AI", symbols: [] },
    ],
  }]);
  toggleWatchGroup(FIRST_WATCHLIST_ID, "missing", "005930", "삼성전자");
  expect(useSelectionStore.getState().toast).toBeNull();

  toggleWatchGroup(FIRST_WATCHLIST_ID, "g2", "005930", "삼성전자");
  expect(useWatchlistStore.getState().lists[0]?.groups.map((g) => g.symbols)).toEqual([["005930"], ["005930"]]);
  expect(useSelectionStore.getState().toast?.text).toBe("삼성전자 · AI에 넣었습니다");

  toggleWatchGroup(FIRST_WATCHLIST_ID, "g1", "005930", "삼성전자");
  expect(useSelectionStore.getState().toast?.text).toBe("반도체에서 뺐습니다: 삼성전자");

  toggleWatchGroup(FIRST_WATCHLIST_ID, "g2", "005930", "삼성전자");
  expect(useSelectionStore.getState().toast?.text).toBe("관심종목에서 뺐습니다: 삼성전자");
  expect(useWatchlistStore.getState().lists[0]?.symbols).toEqual([]);
});

test("새 그룹 추가·완전 제거·스타터 팩 적용이 목록을 갱신한다", () => {
  expect(createWatchGroupWithSymbol(FIRST_WATCHLIST_ID, "주도주", "005930", "삼성전자")).toBe(true);
  expect(useWatchlistStore.getState().lists[0]?.groups[1]).toMatchObject({ name: "주도주", symbols: ["005930"] });

  removeSymbolFromWatchlist(FIRST_WATCHLIST_ID, "005930", "삼성전자");
  expect(useWatchlistStore.getState().lists[0]?.symbols).toEqual([]);
  expect(useWatchlistStore.getState().lists[0]?.groups.every((g) => g.symbols.length === 0)).toBe(true);

  useWatchlistStore.getState().load(DEFAULT_WATCHLISTS);
  const semi = THEME_WATCH_PACKS[0]!;
  applyWatchPackToList(FIRST_WATCHLIST_ID, semi);
  expect(useWatchlistStore.getState().lists[0]?.groups).toMatchObject([{ name: semi.name, symbols: [...semi.codes] }]);
  expect(useSelectionStore.getState().toast?.undo).toBeDefined();
});

test("키 사용자 한도에 걸리면 단건·묶음 추가가 중립 안내 토스트를 보인다", () => {
  enableSingleDirectKey();
  const baseCodes = Array.from({ length: WATCH_SYMBOLS_PER_KEY - 1 }, (_, i) => String(i + 1).padStart(6, "0"));
  useWatchlistStore.getState().load([{
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: baseCodes,
    groups: [
      { id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: baseCodes },
      { id: "g2", name: "보조", symbols: [] },
    ],
  }]);

  toggleWatchGroup(FIRST_WATCHLIST_ID, FIRST_WATCH_GROUP_ID, "900001", "한도종목");
  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(WATCH_SYMBOLS_PER_KEY);

  toggleWatchGroup(FIRST_WATCHLIST_ID, FIRST_WATCH_GROUP_ID, "900004", "테스트종목");
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(WATCH_SYMBOLS_PER_KEY));

  toggleWatchGroup(FIRST_WATCHLIST_ID, "g2", baseCodes[0]!, "기존종목");
  expect(useSelectionStore.getState().toast?.text).toBe("기존종목 · 보조에 넣었습니다");

  expect(createWatchGroupWithSymbol(FIRST_WATCHLIST_ID, "신규그룹", "900004", "테스트종목")).toBe(false);
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(WATCH_SYMBOLS_PER_KEY));

  const semi = THEME_WATCH_PACKS[0]!;
  applyWatchPackToList(FIRST_WATCHLIST_ID, semi);
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(WATCH_SYMBOLS_PER_KEY));

  const list = useWatchlistStore.getState().lists[0]!;
  expect(putSymbolWithToast(list, { code: "900004", name: "테스트종목" }, FIRST_WATCH_GROUP_ID)).toBe("limit");
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(WATCH_SYMBOLS_PER_KEY));

  expect(putSymbolInNewMemo(list, { code: "900004", name: "테스트종목" })).toBeNull();
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(WATCH_SYMBOLS_PER_KEY));
});

test("toggleWatchList는 목록 단위로 넣고 빼며 다른 목록 잔존 여부에 따라 알림 문구를 바꾼다", () => {
  useWatchlistStore.getState().load([
    {
      id: "L1",
      name: "반도체",
      symbols: ["005930"],
      groups: [
        { id: "g1", name: "", symbols: ["005930"] },
        { id: "g2", name: "메모", symbols: ["005930"] },
      ],
    },
    {
      id: "L2",
      name: "단타",
      symbols: [],
      groups: [{ id: "g3", name: "", symbols: [] }],
    },
  ]);

  toggleWatchList("missing", "005930", "삼성전자");
  expect(useSelectionStore.getState().toast).toBeNull();

  toggleWatchList("L2", "005930", "삼성전자");
  expect(useWatchlistStore.getState().lists[1]!.symbols).toEqual(["005930"]);
  expect(useSelectionStore.getState().toast?.text).toBe("삼성전자 · 단타에 넣었습니다");

  toggleWatchList("L1", "005930", "삼성전자");
  expect(useWatchlistStore.getState().lists[0]!.symbols).toEqual([]);
  expect(useWatchlistStore.getState().lists[0]!.groups.every((g) => g.symbols.length === 0)).toBe(true);
  expect(useSelectionStore.getState().toast?.text).toBe("반도체에서 뺐습니다: 삼성전자");

  toggleWatchList("L2", "005930", "삼성전자");
  expect(useWatchlistStore.getState().lists[1]!.symbols).toEqual([]);
  expect(useSelectionStore.getState().toast?.text).toBe("관심종목에서 뺐습니다: 삼성전자");

  toggleWatchList("L1", "000660", "SK하이닉스");
  toggleWatchList("L2", "000660", "SK하이닉스");
  removeSymbolFromAllWatchlists("000660", "SK하이닉스");
  expect(useWatchlistStore.getState().lists.every((l) => l.symbols.length === 0)).toBe(true);
  expect(useSelectionStore.getState().toast?.text).toBe("관심종목에서 뺐습니다: SK하이닉스");
});
