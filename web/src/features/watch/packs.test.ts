import { beforeEach, expect, test } from "vitest";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { addWatchPackToList } from "./membershipActions";
import { DEFAULT_WATCH_PACK, THEME_WATCH_PACKS, WATCH_PACKS } from "./packs";

beforeEach(() => {
  useSelectionStore.setState({ toast: null });
  useWatchlistStore.getState().load([{ id: "w1", name: "기본", symbols: ["005930"], groups: [] }]);
});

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

test("묶음 칩 액션은 새 그룹을 만들거나 같은 이름 그룹에 중복 없이 채운다", () => {
  const semi = THEME_WATCH_PACKS.find((pack) => pack.id === "semi")!;
  addWatchPackToList("w1", semi);

  const afterSemi = useWatchlistStore.getState().lists[0]!;
  expect(afterSemi.symbols).toEqual(["005930", "000660", "042700", "000990", "058470", "240810"]);
  expect(afterSemi.groups).toHaveLength(1);
  expect(afterSemi.groups[0]).toMatchObject({ name: "반도체", symbols: [...semi.codes] });

  const semiGroupId = afterSemi.groups[0]!.id;
  addWatchPackToList("w1", semi);
  expect(useWatchlistStore.getState().lists[0]!.groups).toHaveLength(1);
  expect(useWatchlistStore.getState().lists[0]!.groups[0]!.id).toBe(semiGroupId);
  expect(useSelectionStore.getState().toast?.text).toBe("반도체에 이미 모두 있습니다");

  addWatchPackToList("w1", DEFAULT_WATCH_PACK);
  const afterCap = useWatchlistStore.getState().lists[0]!;
  expect(new Set(afterCap.symbols).size).toBe(afterCap.symbols.length);
  expect(afterCap.groups.map((group) => group.name)).toEqual(["반도체", "시총 대표"]);
});
