import { beforeEach, expect, test } from "vitest";
import { useServerModeStore } from "../../api/serverMode";
import { DEFAULT_WATCHLISTS, FIRST_WATCH_GROUP_ID, FIRST_WATCHLIST_ID, MAX_WATCHLISTS } from "../../lib/watchlist";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { SEATS_PER_KEY, watchlistCapToast, watchlistPartialAddToast } from "../../vault-client/directFeedCopy";
import { putSymbolWithToast, startGroupWithSymbol } from "./groupActions";
import {
  applyWatchPackToList,
  createWatchGroupWithSymbol,
  duplicateWatchlistWithToast,
  removeSymbolFromWatchlist,
  sendSymbolsToNewWatchGroup,
  sendSymbolsToNewWatchlist,
  sendSymbolsToWatchGroup,
  toggleWatchGroup,
  transferWatchSymbolWithToast,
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
  useUiStore.getState().setActiveWatchlist(FIRST_WATCHLIST_ID);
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

test("일괄 그룹 보내기와 새 그룹 보내기는 입력 중복을 제거하고 정확한 건수를 알린다", () => {
  useWatchlistStore.getState().load([{
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["005930"],
    groups: [{ id: "g1", name: "반도체", symbols: ["005930"] }],
  }]);
  sendSymbolsToWatchGroup(FIRST_WATCHLIST_ID, "g1", ["005930", "005930", "000660", "035420", "000660"]);
  expect(useWatchlistStore.getState().lists[0]?.groups[0]?.symbols).toEqual(["005930", "000660", "035420"]);
  expect(useSelectionStore.getState().toast?.text).toBe("반도체에 2종목을 넣었습니다 (이미 있던 1종목은 건너뜀)");
  expect(useSelectionStore.getState().toast?.undo).toBeDefined();

  sendSymbolsToWatchGroup(FIRST_WATCHLIST_ID, "g1", ["005930", "000660"]);
  expect(useSelectionStore.getState().toast?.text).toBe("반도체에 이미 모두 있습니다");

  sendSymbolsToNewWatchGroup(FIRST_WATCHLIST_ID, "주도주", ["005930", "051910", "051910"]);
  expect(useWatchlistStore.getState().lists[0]?.groups[1]).toMatchObject({ name: "주도주", symbols: ["005930", "051910"] });
  expect(useSelectionStore.getState().toast?.text).toBe("'주도주' 그룹을 만들고 2종목을 넣었습니다");
});

test("새 목록 보내기는 되돌리기 없이 저장하고 목록 한도 초과 시 활성 목록을 바꾸지 않는다", () => {
  sendSymbolsToNewWatchlist("실행 결과", ["035420", "000660", "035420"]);
  const created = useWatchlistStore.getState().lists[1];
  expect(created).toMatchObject({ name: "실행 결과", symbols: ["035420", "000660"] });
  expect(useUiStore.getState().prefs.activeWatchlistId).toBe(created?.id);
  expect(useSelectionStore.getState().toast?.text).toBe("실행 결과에 2종목을 넣었습니다");
  expect(useSelectionStore.getState().toast?.undo).toBeUndefined();

  for (let i = useWatchlistStore.getState().lists.length; i < MAX_WATCHLISTS; i++) {
    useWatchlistStore.getState().create(`L${i}`, `목록 ${i}`);
  }
  const activeBefore = useUiStore.getState().prefs.activeWatchlistId;
  useSelectionStore.setState({ toast: null });
  sendSymbolsToNewWatchlist("초과 목록", ["005930"]);
  expect(useWatchlistStore.getState().lists).toHaveLength(MAX_WATCHLISTS);
  expect(useUiStore.getState().prefs.activeWatchlistId).toBe(activeBefore);
  expect(useSelectionStore.getState().toast).toBeNull();
});

test("키 사용자 한도에 걸리면 단건·묶음·일괄 추가가 중립 안내 토스트를 보이고 부분 추가를 알린다", () => {
  enableSingleDirectKey();
  const baseCodes = Array.from({ length: SEATS_PER_KEY - 1 }, (_, i) => String(i + 1).padStart(6, "0"));
  useWatchlistStore.getState().load([{
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: baseCodes,
    groups: [
      { id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: baseCodes },
      { id: "g2", name: "보조", symbols: [] },
    ],
  }]);

  sendSymbolsToWatchGroup(FIRST_WATCHLIST_ID, FIRST_WATCH_GROUP_ID, ["900001", "900002", "900003"]);
  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(SEATS_PER_KEY);
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistPartialAddToast("기본", 1, 2, SEATS_PER_KEY));

  sendSymbolsToWatchGroup(FIRST_WATCHLIST_ID, FIRST_WATCH_GROUP_ID, ["900004"]);
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(SEATS_PER_KEY));

  toggleWatchGroup(FIRST_WATCHLIST_ID, FIRST_WATCH_GROUP_ID, "900004", "테스트종목");
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(SEATS_PER_KEY));

  toggleWatchGroup(FIRST_WATCHLIST_ID, "g2", baseCodes[0]!, "기존종목");
  expect(useSelectionStore.getState().toast?.text).toBe("기존종목 · 보조에 넣었습니다");

  expect(createWatchGroupWithSymbol(FIRST_WATCHLIST_ID, "신규그룹", "900004", "테스트종목")).toBe(false);
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(SEATS_PER_KEY));

  sendSymbolsToNewWatchGroup(FIRST_WATCHLIST_ID, "일괄그룹", ["900004", "900005"]);
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(SEATS_PER_KEY));

  const semi = THEME_WATCH_PACKS[0]!;
  applyWatchPackToList(FIRST_WATCHLIST_ID, semi);
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(SEATS_PER_KEY));

  const list = useWatchlistStore.getState().lists[0]!;
  expect(putSymbolWithToast(list, { code: "900004", name: "테스트종목" }, FIRST_WATCH_GROUP_ID)).toBe("limit");
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(SEATS_PER_KEY));

  let namedId: string | null = null;
  startGroupWithSymbol(list, (id) => { namedId = id; }, "900004");
  expect(namedId).toBeNull();
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(SEATS_PER_KEY));

  const bulkCodes = Array.from({ length: SEATS_PER_KEY + 5 }, (_, i) => String(200000 + i));
  sendSymbolsToNewWatchlist("새 한도 목록", bulkCodes);
  const created = useWatchlistStore.getState().lists.find((l) => l.name === "새 한도 목록")!;
  expect(created.symbols).toHaveLength(SEATS_PER_KEY);
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistPartialAddToast("새 한도 목록", SEATS_PER_KEY, 5, SEATS_PER_KEY));

  expect(transferWatchSymbolWithToast(created.id, list, { code: bulkCodes[0]!, groupId: created.groups[0]!.id }, "테스트종목", "move")).toBe(false);
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(SEATS_PER_KEY));

  useWatchlistStore.getState().load([
    {
      id: FIRST_WATCHLIST_ID,
      name: "초과목록",
      symbols: bulkCodes,
      groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: bulkCodes }],
    },
  ]);
  expect(duplicateWatchlistWithToast(FIRST_WATCHLIST_ID, null)).toBe(false);
  expect(useSelectionStore.getState().toast?.text).toBe(watchlistCapToast(SEATS_PER_KEY));
});
