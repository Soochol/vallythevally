import { expect, test } from "vitest";
import type { Watchlist } from "../../api/generated/Watchlist";
import { assertGrouped, createWatchlist } from "../../lib/watchlist";
import { addWatchPack, DEFAULT_WATCH_PACK, THEME_WATCH_PACKS, WATCH_PACKS } from "./packs";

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

test("빈 단일 그룹 목록에 묶음을 더하면 그 그룹을 차지하고, 두 번째 묶음부터는 새 그룹을 만든다", () => {
  const empty = createWatchlist("w1", "기본", "g-default");
  const semi = THEME_WATCH_PACKS.find((pack) => pack.id === "semi")!;
  const afterSemi = addWatchPack(empty, semi, "g-semi");

  expect(afterSemi.symbols).toEqual([...semi.codes]);
  expect(afterSemi.groups).toEqual([{ id: "g-default", name: "반도체", symbols: [...semi.codes] }]);
  assertGrouped(afterSemi);

  const afterCap = addWatchPack(afterSemi, DEFAULT_WATCH_PACK, "g-cap");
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
