import { beforeEach, expect, test } from "vitest";
import { DEFAULT_WATCHLISTS, FIRST_WATCHLIST_ID } from "../../lib/watchlist";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import {
  createWatchGroupWithSymbol,
  removeSymbolFromWatchlist,
  sendSymbolsToNewWatchGroup,
  sendSymbolsToNewWatchlist,
  sendSymbolsToWatchGroup,
  toggleWatchGroup,
  toggleWatchUngrouped,
} from "./membershipActions";

beforeEach(() => {
  useSelectionStore.setState({ toast: null });
  useWatchlistStore.getState().load(DEFAULT_WATCHLISTS);
});

test("그룹 토글은 추가·중복 유지·마지막 소속 해제 시 그룹 없음 유지를 처리한다", () => {
  useWatchlistStore.getState().load([{
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["005930"],
    groups: [
      { id: "g1", name: "반도체", symbols: ["005930"] },
      { id: "g2", name: "AI", symbols: [] },
    ],
  }]);
  toggleWatchGroup(FIRST_WATCHLIST_ID, "g2", "AI", "005930", "삼성전자", false);
  expect(useWatchlistStore.getState().lists[0]?.groups.map((g) => g.symbols)).toEqual([["005930"], ["005930"]]);
  expect(useSelectionStore.getState().toast?.text).toBe("삼성전자 · AI에 넣었습니다");

  toggleWatchGroup(FIRST_WATCHLIST_ID, "g1", "반도체", "005930", "삼성전자", true);
  expect(useSelectionStore.getState().toast?.text).toBe("반도체에서 뺐습니다: 삼성전자");

  toggleWatchGroup(FIRST_WATCHLIST_ID, "g2", "AI", "005930", "삼성전자", true);
  expect(useSelectionStore.getState().toast?.text).toBe("AI에서 뺐습니다 (그룹 없음에 유지): 삼성전자");
  expect(useWatchlistStore.getState().lists[0]?.symbols).toEqual(["005930"]);
});

test("그룹 없음 토글·새 그룹 추가·완전 제거가 목록을 갱신한다", () => {
  toggleWatchUngrouped(FIRST_WATCHLIST_ID, "기본", "000660", "SK하이닉스", false);
  expect(useWatchlistStore.getState().lists[0]?.symbols).toEqual(["000660"]);
  toggleWatchUngrouped(FIRST_WATCHLIST_ID, "기본", "000660", "SK하이닉스", true);
  expect(useWatchlistStore.getState().lists[0]?.symbols).toEqual([]);

  expect(createWatchGroupWithSymbol(FIRST_WATCHLIST_ID, "주도주", "005930", "삼성전자")).toBe(true);
  expect(useWatchlistStore.getState().lists[0]?.groups[0]).toMatchObject({ name: "주도주", symbols: ["005930"] });

  removeSymbolFromWatchlist(FIRST_WATCHLIST_ID, "기본", "005930", "삼성전자");
  expect(useWatchlistStore.getState().lists[0]?.symbols).toEqual([]);
  expect(useWatchlistStore.getState().lists[0]?.groups[0]?.symbols).toEqual([]);
});

test("일괄 그룹 보내기·새 그룹 보내기·새 목록 보내기는 중복을 건너뛰고 결과를 알린다", () => {
  useWatchlistStore.getState().load([{
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["005930"],
    groups: [{ id: "g1", name: "반도체", symbols: ["005930"] }],
  }]);
  sendSymbolsToWatchGroup(FIRST_WATCHLIST_ID, "g1", ["005930", "000660", "035420"]);
  expect(useWatchlistStore.getState().lists[0]?.groups[0]?.symbols).toEqual(["005930", "000660", "035420"]);
  expect(useSelectionStore.getState().toast?.text).toBe("반도체에 2종목을 넣었습니다 (이미 있던 1종목은 건너뜀)");
  expect(useSelectionStore.getState().toast?.undo).toBeDefined();

  sendSymbolsToWatchGroup(FIRST_WATCHLIST_ID, "g1", ["005930", "000660"]);
  expect(useSelectionStore.getState().toast?.text).toBe("반도체에 이미 모두 있습니다");

  sendSymbolsToNewWatchGroup(FIRST_WATCHLIST_ID, "주도주", ["005930", "051910"]);
  expect(useWatchlistStore.getState().lists[0]?.groups[1]).toMatchObject({ name: "주도주", symbols: ["005930", "051910"] });
  expect(useSelectionStore.getState().toast?.text).toBe("'주도주' 그룹을 만들고 2종목을 넣었습니다");

  sendSymbolsToNewWatchlist("실행 결과", ["035420", "000660"]);
  const created = useWatchlistStore.getState().lists[1];
  expect(created).toMatchObject({ name: "실행 결과", symbols: ["035420", "000660"] });
  expect(useUiStore.getState().prefs.activeWatchlistId).toBe(created?.id);
});
