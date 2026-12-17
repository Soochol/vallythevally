import { beforeEach, expect, test } from "vitest";
import type { Watchlist } from "../api/generated/Watchlist";
import { assertGrouped } from "./watchlist";
import { useSelectionStore } from "../stores/selection";
import { useWatchlistStore } from "../stores/watchlist";
import { applyWatchPackToList } from "../features/watch/membershipActions";
import { addWatchPack, addWatchPackResult, DEFAULT_WATCH_PACK, THEME_WATCH_PACKS, WATCH_PACKS } from "./watchPacks";

beforeEach(() => {
  useSelectionStore.setState({ toast: null, toasts: [] });
  useWatchlistStore.getState().load([{ id: "w1", name: "기본", symbols: [], groups: [{ id: "g-default", name: "기본", symbols: [] }] }]);
});

const createWatchlist = (id: string, name: string, groupId = `${id}-g`): Watchlist => ({ id, name, symbols: [], groups: [{ id: groupId, name: "기본", symbols: [] }] });

test("모든 관심종목 묶음의 코드는 6자리이고 묶음 안에서 겹치지 않는다", () => {
  expect(DEFAULT_WATCH_PACK.codes).toHaveLength(10);
  expect(THEME_WATCH_PACKS).toHaveLength(5);
  expect(WATCH_PACKS).toHaveLength(6);

  for (const pack of WATCH_PACKS) {
    expect(pack.codes.length).toBeGreaterThan(0);
    for (const code of pack.codes) {
      expect(code).toMatch(/^\d{6}$/);
    }
    expect(new Set(pack.codes).size).toBe(pack.codes.length);
  }
});

test("빈 단일 그룹 목록에 묶음을 더하면 그 그룹을 차지하고, 같은 묶음 재적용은 건너뛰며 두 번째 묶음부터는 새 그룹을 만든다", () => {
  const empty = createWatchlist("w1", "기본", "g-default");
  const semi = THEME_WATCH_PACKS.find((pack) => pack.id === "semi")!;
  const afterPure = addWatchPack(empty, semi, "g-semi");
  expect(afterPure.symbols).toEqual([...semi.codes]);
  expect(afterPure.groups).toEqual([{ id: "g-default", name: "반도체", symbols: [...semi.codes] }]);
  assertGrouped(afterPure);

  applyWatchPackToList("w1", semi);
  const afterSemi = useWatchlistStore.getState().lists[0]!;
  expect(afterSemi.symbols).toEqual([...semi.codes]);
  expect(afterSemi.groups).toEqual([{ id: "g-default", name: "반도체", symbols: [...semi.codes] }]);
  assertGrouped(afterSemi);

  const semiGroupId = afterSemi.groups[0]!.id;
  applyWatchPackToList("w1", semi);
  expect(useWatchlistStore.getState().lists[0]!.groups).toHaveLength(1);
  expect(useWatchlistStore.getState().lists[0]!.groups[0]!.id).toBe(semiGroupId);
  expect(useSelectionStore.getState().toast?.text).toBe("반도체에 이미 모두 있습니다");

  applyWatchPackToList("w1", DEFAULT_WATCH_PACK);
  const afterCap = useWatchlistStore.getState().lists[0]!;
  expect(new Set(afterCap.symbols).size).toBe(afterCap.symbols.length);
  expect(afterCap.groups.map((group) => group.name)).toEqual(["반도체", "시총 대표"]);
  assertGrouped(afterCap);
});

test("종목이 있는 목록에 묶음을 더하면 새 그룹을 만들고 중복 종목은 목록에 한 번만 둔다", () => {
  const base: Watchlist = {
    id: "w1",
    name: "기본",
    symbols: ["005930"],
    groups: [{ id: "g0", name: "기본", symbols: ["005930"] }],
  };
  const semi = THEME_WATCH_PACKS.find((pack) => pack.id === "semi")!;
  const afterSemi = addWatchPack(base, semi, "g-semi");

  expect(afterSemi.symbols).toEqual(["005930", "000660", "042700", "000990", "058470", "240810"]);
  expect(afterSemi.groups).toEqual([
    { id: "g0", name: "기본", symbols: ["005930"] },
    { id: "g-semi", name: "반도체", symbols: [...semi.codes] },
  ]);
  assertGrouped(afterSemi);
});

test("addWatchPack은 symbolCap만큼만 새 종목을 넣고 전부 막히면 목록을 바꾸지 않는다", () => {
  const empty = createWatchlist("w1", "기본", "g-default");
  const semi = THEME_WATCH_PACKS.find((pack) => pack.id === "semi")!;

  expect(addWatchPack(empty, semi, "g-semi", 0)).toBe(empty);

  const partial = addWatchPackResult(empty, semi, "g-semi", 2);
  expect(partial.added).toBe(2);
  expect(partial.blocked).toBe(semi.codes.length - 2);
  expect(partial.list.symbols).toEqual(semi.codes.slice(0, 2));
  expect(partial.list.groups).toEqual([{ id: "g-default", name: "반도체", symbols: semi.codes.slice(0, 2) }]);
  assertGrouped(partial.list);

  const battery = THEME_WATCH_PACKS.find((pack) => pack.id === "battery")!;
  const blockedNewGroup = addWatchPackResult(partial.list, battery, "g-bat", 2);
  expect(blockedNewGroup).toEqual({ list: partial.list, added: 0, blocked: battery.codes.length });
});
