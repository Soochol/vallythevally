import { expect, test } from "vitest";
import type { Watchlist } from "../../api/generated/Watchlist";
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

test("묶음을 더하면 목록에 종목이 한 번만 들어가고 그룹이 생긴다", () => {
  const base: Watchlist = { id: "w1", name: "기본", symbols: ["005930"], groups: [] };
  const semi = THEME_WATCH_PACKS.find((pack) => pack.id === "semi")!;
  const afterSemi = addWatchPack(base, semi, "g-semi");

  expect(afterSemi.symbols).toEqual(["005930", "000660", "042700", "000990", "058470", "240810"]);
  expect(afterSemi.groups).toEqual([{ id: "g-semi", name: "반도체", symbols: [...semi.codes] }]);

  const afterCap = addWatchPack(afterSemi, DEFAULT_WATCH_PACK, "g-cap");
  expect(new Set(afterCap.symbols).size).toBe(afterCap.symbols.length);
  expect(afterCap.groups.map((group) => group.name)).toEqual(["반도체", "시총 대표"]);
});
