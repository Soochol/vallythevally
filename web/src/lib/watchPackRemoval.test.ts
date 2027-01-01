import { expect, test } from "vitest";
import type { Watchlist } from "../api/generated/Watchlist";
import { assertGrouped } from "./watchlist";
import { addWatchPack, missingFromPack, removeWatchPack } from "./watchPacks";

const PACK = { name: "반도체", codes: ["005930", "000660"] };
const listOf = (groups: Watchlist["groups"]): Watchlist => ({ id: "w1", name: "기본", symbols: [...new Set(groups.flatMap((group) => group.symbols))], groups });

test("섹터 묶음에서 빠진 종목 수를 세고, 이름만 같은 메모는 넣은 것으로 보지 않는다", () => {
  expect(missingFromPack(listOf([{ id: "a", name: "", symbols: ["005930", "000660"] }]), PACK)).toBeNull();
  expect(missingFromPack(listOf([{ id: "a", name: "반도체", symbols: ["035420"] }]), PACK)).toBeNull();
  expect(missingFromPack(listOf([{ id: "a", name: "반도체", symbols: ["005930"] }]), PACK)).toBe(1);
  expect(missingFromPack(listOf([{ id: "a", name: "반도체", symbols: ["005930", "000660"] }]), PACK)).toBe(0);
});

test("넣은 묶음을 빼면 처음 목록으로 돌아가고 다른 묶음에도 든 종목은 남는다", () => {
  const before = listOf([{ id: "a", name: "", symbols: ["005930", "035420"] }]);
  const added = addWatchPack(before, PACK, "b");
  expect(added.groups.at(-1)).toEqual({ id: "b", name: "반도체", symbols: ["005930", "000660"] });
  expect(removeWatchPack(added, PACK)).toEqual(before);
});

test("묶음에 직접 더한 종목은 남기고, 하나뿐인 묶음이 비면 빈 목록이 된다", () => {
  const mixed = removeWatchPack(listOf([{ id: "a", name: "반도체", symbols: ["005930", "000660", "035420"] }]), PACK);
  expect(mixed.groups).toEqual([{ id: "a", name: "반도체", symbols: ["035420"] }]);
  expect(mixed.symbols).toEqual(["035420"]);
  const emptied = removeWatchPack(listOf([{ id: "a", name: "반도체", symbols: ["005930", "000660"] }]), PACK);
  expect(emptied).toMatchObject({ symbols: [], groups: [{ id: "a", name: "", symbols: [] }] });
  assertGrouped(mixed);
  assertGrouped(emptied);
});
