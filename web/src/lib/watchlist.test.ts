import { expect, test } from "vitest";
import type { Watchlist } from "../api/generated/Watchlist";
import { migrateWatchlistToCellLists, migrateWindowGrid } from "../persist/watchMigration";
import { addWatchPackResult, THEME_WATCH_PACKS } from "./watchPacks";
import {
  addSymbol,
  addSymbols,
  addMemo,
  addMemoAboveRow,
  allWatchlistSymbols,
  assertGrouped,
  createGroupWithSymbols,
  createList,
  DEFAULT_WATCHLISTS,
  defaultPutGroup,
  deleteGroup,
  deleteList,
  displayOrder,
  dropRow,
  dropRowAcrossLists,
  type DropHow,
  type DropTarget,
  groupLooseSymbols,
  editMemo,
  foldBlankMemos,
  isBlankMemo,
  isPlainBlankMemo,
  listNameFrom,
  MAX_WATCH_GROUPS,
  MAX_WATCHLISTS,
  moveGroupBefore,
  MAX_WATCH_MEMO,
  memoSpotBy,
  moveMemo,
  moveMemoAcrossLists,
  moveRowInCell,
  type RowStep,
  removeMemo,
  renameList,
  sameWatchlist,
  sameWatchlists,
  spotAfter,
  validateWatchlistName,
  watchGroupLabel,
  moveSymbol,
  moveSymbolBefore,
  moveSymbolBy,
  normalizeWatchlists,
  parseWatchlists,
  putSymbol,
  putSymbols,
  removeRow,
  removeSymbol,
  rowExists,
  rowKey,
  watchSections,
  looseGroupIdOf,
} from "./watchlist";

const list = ["005930", "000660", "035420"] as const;
const flat: Watchlist = { id: "L", name: "기본", symbols: [...list], groups: [{ id: "G0", name: "기본", symbols: [...list] }] };
const symbolsOf = (l: Watchlist) => l.groups[0]!.symbols;

const grouped = (): Watchlist => ({
  id: "L",
  name: "기본",
  symbols: ["1", "2", "3", "4", "5", "6"],
  groups: [
    { id: "A", name: "반도체", symbols: ["4", "2"] },
    { id: "B", name: "관찰", symbols: ["5"] },
    { id: "C", name: "기타", symbols: ["1", "3", "6"] },
  ],
});

test("넣으면 끝에 붙고, 이미 있으면 그대로다", () => {
  expect(addSymbol(list, "IDX:001")).toEqual([...list, "IDX:001"]);
  expect(addSymbol(list, "000660")).toBe(list);
});

test("여러 종목을 넣으면 없던 것만 처음 나온 순서대로 끝에 붙고, 새 것이 없으면 그대로다", () => {
  expect(addSymbols(list, ["035720", "000660", "035720", "051910"])).toEqual([...list, "035720", "051910"]);
  expect(addSymbols(list, ["005930", "000660"])).toBe(list);
  expect(addSymbols(list, [])).toBe(list);
});

test("지우면 그 종목만 빠지고, 없는 종목이면 그대로다", () => {
  expect(removeSymbol(flat, "000660").symbols).toEqual(["005930", "035420"]);
  expect(symbolsOf(removeSymbol(flat, "000660"))).toEqual(["005930", "035420"]);
  expect(removeSymbol(flat, "999999")).toBe(flat);
});

test("그룹에 있는 종목을 지우면 그룹에서도 빠진다", () => {
  const after = removeSymbol(grouped(), "2");
  expect(after).toEqual({ ...grouped(), symbols: ["1", "3", "4", "5", "6"], groups: [{ id: "A", name: "반도체", symbols: ["4"] }, grouped().groups[1], grouped().groups[2]] });
  assertGrouped(after);
});

test("끌어 놓으면 그 자리로 옮긴다", () => {
  expect(symbolsOf(moveSymbol(flat, { code: "035420", groupId: "G0" }, 0))).toEqual(["035420", "005930", "000660"]);
  expect(symbolsOf(moveSymbol(flat, { code: "005930", groupId: "G0" }, 2))).toEqual(["000660", "035420", "005930"]);
  expect(symbolsOf(moveSymbol(flat, { code: "005930", groupId: "G0" }, 99))).toEqual(["000660", "035420", "005930"]);
  expect(moveSymbol(flat, { code: "005930", groupId: "G0" }, 0)).toBe(flat);
  expect(moveSymbol(flat, { code: "999999", groupId: "G0" }, 0)).toBe(flat);
});

test("moveSymbolBefore는 같은 그룹 안에서 지정 종목 바로 앞이나 끝으로 옮기고 변함이 없으면 그대로 돌려준다", () => {
  const four: Watchlist = {
    id: "L",
    name: "기본",
    symbols: ["1", "2", "3", "4"],
    groups: [{ id: "G0", name: "기본", symbols: ["1", "2", "3", "4"] }],
  };
  const movedDown = moveSymbolBefore(four, { code: "1", groupId: "G0" }, "4");
  expect(symbolsOf(movedDown)).toEqual(["2", "3", "1", "4"]);
  assertGrouped(movedDown);

  const movedUp = moveSymbolBefore(four, { code: "4", groupId: "G0" }, "2");
  expect(symbolsOf(movedUp)).toEqual(["1", "4", "2", "3"]);
  assertGrouped(movedUp);

  const movedEnd = moveSymbolBefore(four, { code: "1", groupId: "G0" }, null);
  expect(symbolsOf(movedEnd)).toEqual(["2", "3", "4", "1"]);
  assertGrouped(movedEnd);

  expect(moveSymbolBefore(four, { code: "1", groupId: "G0" }, "2")).toBe(four);
  expect(moveSymbolBefore(four, { code: "2", groupId: "G0" }, "2")).toBe(four);
  expect(moveSymbolBefore(four, { code: "4", groupId: "G0" }, null)).toBe(four);
  expect(moveSymbolBefore(four, { code: "9", groupId: "G0" }, "2")).toBe(four);
  expect(moveSymbolBefore(four, { code: "1", groupId: "Z" }, "2")).toBe(four);
  expect(moveSymbolBefore(four, { code: "1", groupId: "G0" }, "9")).toBe(four);
});

test("Alt+↑/↓는 한 칸씩 옮기고, 끝에서는 그대로다", () => {
  expect(symbolsOf(moveSymbolBy(flat, { code: "000660", groupId: "G0" }, -1))).toEqual(["000660", "005930", "035420"]);
  expect(symbolsOf(moveSymbolBy(flat, { code: "000660", groupId: "G0" }, 1))).toEqual(["005930", "035420", "000660"]);
  expect(moveSymbolBy(flat, { code: "005930", groupId: "G0" }, -1)).toBe(flat);
  expect(moveSymbolBy(flat, { code: "035420", groupId: "G0" }, 1)).toBe(flat);
});

test("화면 순서는 그룹 순서와 각 그룹 안 순서를 따른다", () => {
  expect(watchSections(grouped()).map((s) => [s.group.id, s.symbols])).toEqual([["A", ["4", "2"]], ["B", ["5"]], ["C", ["1", "3", "6"]]]);
  expect(displayOrder(grouped())).toEqual(["4", "2", "5", "1", "3", "6"]);
  expect(watchSections(flat)).toEqual([{ group: flat.groups[0], symbols: flat.groups[0]!.symbols }]);
});

test("그룹 안 종목은 그 그룹 안에서만 옮긴다", () => {
  const l = grouped();
  expect(moveSymbolBy(l, { code: "2", groupId: "A" }, -1).groups[0]!.symbols).toEqual(["2", "4"]);
  expect(moveSymbolBy(l, { code: "2", groupId: "A" }, -1).symbols).toBe(l.symbols);
  expect(moveSymbolBy(l, { code: "4", groupId: "A" }, -1)).toBe(l);
  expect(moveSymbolBy(l, { code: "2", groupId: "A" }, 1)).toBe(l);
  expect(moveSymbol(l, { code: "2", groupId: "A" }, 0).groups[0]!.symbols).toEqual(["2", "4"]);
});

test("메모는 끝이나 어느 묶음 앞·뒤에 빈칸으로 생기고, id가 겹치거나 100개면 그대로다", () => {
  const l = grouped();
  expect(addMemo(l, "D", null).groups.map((g) => [g.id, g.name, g.symbols])).toEqual([
    ["A", "반도체", ["4", "2"]],
    ["B", "관찰", ["5"]],
    ["C", "기타", ["1", "3", "6"]],
    ["D", "", []],
  ]);
  expect(addMemo(l, "D", { after: "A" }).groups.map((g) => g.id)).toEqual(["A", "D", "B", "C"]);
  expect(addMemo(l, "D", { before: "A" }).groups.map((g) => g.id)).toEqual(["D", "A", "B", "C"]);
  expect(addMemo(l, "A", null)).toBe(l);
  let full = flat;
  for (let i = 0; i < MAX_WATCH_GROUPS + 2; i++) full = addMemo(full, `G${i}`, null);
  expect(full.groups).toHaveLength(MAX_WATCH_GROUPS);
});

test("줄 위에 메모를 넣으면 그 줄부터 아래 종목이 새 메모에 딸린다", () => {
  const l = grouped();
  const split = addMemoAboveRow(l, { code: "3", groupId: "C" }, "D");
  expect(split.groups.map((g) => [g.id, g.name, g.symbols])).toEqual([
    ["A", "반도체", ["4", "2"]],
    ["B", "관찰", ["5"]],
    ["C", "기타", ["1"]],
    ["D", "", ["3", "6"]],
  ]);
  expect(displayOrder(split)).toEqual(displayOrder(l));
  assertGrouped(split);
  expect(addMemoAboveRow(l, { code: "9", groupId: "C" }, "D")).toBe(l);
  expect(addMemoAboveRow(l, { code: "3", groupId: "C" }, "A")).toBe(l);
});

test("메모의 글자와 아이콘·배경색·농도·효과·아이콘 색은 같은 글자를 허용하고 40자로 자르며, 모두 지우면 빈칸이 된다", () => {
  const l = grouped();
  const edited = editMemo(l, "A", { name: "  관찰 ", icon: "star", color: "#6D4EBF", opacity: 50, effect: "edge", iconTint: true });
  expect(edited.groups[0]).toEqual({ id: "A", name: "관찰", icon: "star", color: "#6D4EBF", opacity: 50, effect: "edge", iconTint: true, symbols: ["4", "2"] });
  expect(sameWatchlist(l, edited)).toBe(false);
  expect(sameWatchlist(edited, editMemo(edited, "A", { name: "관찰", icon: "star", color: "#007061", opacity: 50, effect: "edge", iconTint: true }))).toBe(false);
  expect(sameWatchlist(edited, editMemo(edited, "A", { name: "관찰", icon: "star", color: "#6D4EBF", opacity: 70, effect: "edge", iconTint: true }))).toBe(false);
  expect(sameWatchlist(edited, editMemo(edited, "A", { name: "관찰", icon: "star", color: "#6D4EBF", opacity: 50, effect: "line", iconTint: true }))).toBe(false);
  expect(sameWatchlist(edited, editMemo(edited, "A", { name: "관찰", icon: "star", color: "#6D4EBF", opacity: 50, effect: "edge", iconTint: false }))).toBe(false);
  const textChanged = editMemo(edited, "A", { name: "반도체", icon: "cpu", color: edited.groups[0]!.color });
  expect(textChanged.groups[0]).toEqual({ id: "A", name: "반도체", icon: "cpu", color: "#6D4EBF", opacity: 50, effect: "edge", iconTint: true, symbols: ["4", "2"] });
  expect([...editMemo(l, "A", { name: "가".repeat(50), icon: undefined, color: undefined }).groups[0]!.name]).toHaveLength(MAX_WATCH_MEMO);
  const colorOnly = editMemo(edited, "A", { name: " ", icon: undefined, color: "#007061" });
  expect(colorOnly.groups[0]).toEqual({ id: "A", name: "", color: "#007061", opacity: 50, effect: "edge", iconTint: true, symbols: ["4", "2"] });
  expect(isBlankMemo(colorOnly.groups[0]!)).toBe(true);
  expect(isPlainBlankMemo(colorOnly.groups[0]!)).toBe(false);
  const blank = editMemo(colorOnly, "A", { name: " ", icon: undefined, color: undefined });
  expect(blank.groups[0]).toEqual({ id: "A", name: "", symbols: ["4", "2"] });
  expect(isBlankMemo(blank.groups[0]!)).toBe(true);
  expect(isPlainBlankMemo(blank.groups[0]!)).toBe(true);
  expect(isBlankMemo(editMemo(blank, "A", { name: "", icon: "star", color: undefined }).groups[0]!)).toBe(false);
  expect(editMemo(l, "A", { name: "반도체", icon: undefined, color: undefined })).toBe(l);
  expect(editMemo(l, "Z", { name: "칩", icon: undefined, color: undefined })).toBe(l);
});

test("editMemo는 생략된 스타일 필드를 유지하고 color가 undefined면 스타일을 지우며 addWatchPackResult도 스타일을 보존한다", () => {
  const styled: Watchlist = {
    id: "L",
    name: "기본",
    symbols: [],
    groups: [{ id: "G0", name: "", icon: "cpu", color: "#215FC4", opacity: 60, effect: "edge", iconTint: true, symbols: [] }],
  };

  const kept = editMemo(styled, "G0", { name: "반도체", icon: "cpu", color: "#215FC4" });
  expect(kept.groups[0]).toEqual({ id: "G0", name: "반도체", icon: "cpu", color: "#215FC4", opacity: 60, effect: "edge", iconTint: true, symbols: [] });

  const cleared = editMemo(kept, "G0", { name: "반도체", icon: "cpu", color: undefined, opacity: 60, effect: "edge", iconTint: true });
  expect(cleared.groups[0]).toEqual({ id: "G0", name: "반도체", icon: "cpu", symbols: [] });

  const addedWithoutColor = addMemo(styled, "G1", null, [], { opacity: 60, effect: "edge" });
  expect(addedWithoutColor.groups[1]).toEqual({ id: "G1", name: "", symbols: [] });

  const packed = addWatchPackResult(styled, THEME_WATCH_PACKS[0]!, "unused");
  expect(packed.list.groups[0]).toMatchObject({
    id: "G0",
    name: THEME_WATCH_PACKS[0]!.name,
    icon: "cpu",
    color: "#215FC4",
    opacity: 60,
    effect: "edge",
    iconTint: true,
  });
});

test("메모를 지우면 아래 종목은 위 묶음에 붙고, 맨 위 메모는 글자·아이콘·배경색·농도·효과·아이콘 색이 지워진다", () => {
  const l = editMemo(
    editMemo(grouped(), "A", { name: "반도체", icon: "cpu", color: "#6D4EBF", opacity: 60, effect: "edge", iconTint: true }),
    "B",
    { name: "관찰", icon: undefined, color: "#776100" },
  );
  const merged = removeMemo(l, "B", "A");
  expect(merged.groups.map((g) => [g.id, g.color, g.symbols])).toEqual([["A", "#6D4EBF", ["4", "2", "5"]], ["C", undefined, ["1", "3", "6"]]]);
  expect(merged.symbols).toEqual(l.symbols);
  assertGrouped(merged);
  const clearedTop = removeMemo(l, "A", null);
  expect(clearedTop.groups[0]).toEqual({ id: "A", name: "", symbols: ["4", "2"] });
  expect(clearedTop.groups.map((g) => [g.id, g.name])).toEqual([["A", ""], ["B", "관찰"], ["C", "기타"]]);
  expect(removeMemo(addMemo(l, "D", { before: "A" }), "D", null).groups.map((g) => g.id)).toEqual(["A", "B", "C"]);
});

test("묶음의 이름은 메모 글자이고, 비어 있으면 첫 종목과 나머지 수다", () => {
  const nameOf = (code: string) => `종목${code}`;
  expect(watchGroupLabel({ id: "a", name: "반도체", symbols: ["1"] }, nameOf)).toBe("반도체");
  expect(watchGroupLabel({ id: "a", name: "", symbols: ["1"] }, nameOf)).toBe("종목1");
  expect(watchGroupLabel({ id: "a", name: "", symbols: ["1", "2", "3"] }, nameOf)).toBe("종목1 외 2종목");
  expect(watchGroupLabel({ id: "a", name: "", symbols: [] }, nameOf)).toBe("빈 묶음");
});

test("종목은 칸 안에서 메모를 넘어 한 줄씩 옮기고 맨 위로도 간다", () => {
  const l = grouped();
  const step = (code: string, groupId: string, by: RowStep) => {
    const moved = moveRowInCell(l, { code, groupId }, by);
    if (moved !== null) assertGrouped(moved.list);
    return moved && { groups: moved.list.groups.map((g) => g.symbols.join("")), groupId: moved.row.groupId };
  };
  expect(step("2", "A", -1)).toEqual({ groups: ["24", "5", "136"], groupId: "A" });
  expect(step("2", "A", 1)).toEqual({ groups: ["4", "25", "136"], groupId: "B" });
  expect(step("1", "C", -1)).toEqual({ groups: ["42", "51", "36"], groupId: "B" });
  expect(step("2", "A", "top")).toEqual({ groups: ["24", "5", "136"], groupId: "A" });
  expect(step("3", "C", "top")).toEqual({ groups: ["342", "5", "16"], groupId: "A" });
  expect(step("4", "A", -1)).toBeNull();
  expect(step("4", "A", "top")).toBeNull();
  expect(step("6", "C", 1)).toBeNull();
  expect(moveRowInCell({ ...l, groups: [l.groups[0]!] }, { code: "2", groupId: "A" }, 1)).toBeNull();
  const overlap = dropped(l, { code: "4", groupId: "A" }, { groupId: "B", before: "5" }, "copy");
  expect(moveRowInCell(overlap, { code: "4", groupId: "B" }, -1)).toBeNull();
  expect(moveRowInCell(overlap, { code: "4", groupId: "B" }, "top")?.list.groups.map((g) => g.symbols.join(""))).toEqual(["42", "5", "136"]);
});

test("메모 줄만 옮기면 종목 순서와 배경색은 그대로이고 묶음의 경계만 바뀐다", () => {
  const l = editMemo(grouped(), "C", { name: "기타", icon: undefined, color: "green" });
  const moved = moveMemo(l, "C", { groupId: "A", code: "2" }, "spare")!;
  expect(moved.groups.map((g) => g.id)).toEqual(["A", "C", "B"]);
  expect(moved.groups.map((g) => [g.name, g.color, g.symbols.join("")])).toEqual([["반도체", undefined, "4"], ["기타", "green", "2"], ["관찰", undefined, "5136"]]);
  expect(displayOrder(moved)).toEqual(displayOrder(l));
  assertGrouped(moved);
  const toBottom = moveMemo(l, "B", null, "spare")!;
  expect(toBottom.groups.map((g) => [g.id, g.symbols.join("")])).toEqual([["A", "425"], ["C", "136"], ["B", ""]]);
  assertGrouped(toBottom);
  expect(moveMemo(l, "B", { groupId: "B", code: null }, "spare")).toBeNull();
  expect(moveMemo(l, "B", { groupId: "B", code: "5" }, "spare")).toBeNull();
});

test("parseWatchlists는 색·농도·효과·아이콘 색 필드를 보존하고 normalizeWatchlists는 구형 7색·13아이콘을 옮기고 빈칸을 위 묶음에 합친다", () => {
  const parsed = parseWatchlists([
    {
      id: "L",
      name: "기본",
      symbols: ["005930", "000660", "035420"],
      groups: [
        { id: "A", name: "반도체", icon: "chip", color: "purple", symbols: ["005930"] },
        { id: "B", name: "", color: "teal", opacity: 50, effect: "hatch", iconTint: true, symbols: ["000660"] },
        { id: "C", name: "전력", icon: "bolt", color: "yellow", symbols: ["035420"] },
      ],
    },
  ]);
  expect(parsed).toEqual([
    {
      id: "L",
      name: "기본",
      symbols: ["005930", "000660", "035420"],
      groups: [
        { id: "A", name: "반도체", icon: "chip", color: "purple", symbols: ["005930"] },
        { id: "B", name: "", color: "teal", opacity: 50, effect: "hatch", iconTint: true, symbols: ["000660"] },
        { id: "C", name: "전력", icon: "bolt", color: "yellow", symbols: ["035420"] },
      ],
    },
  ]);
  const normalized = normalizeWatchlists(parsed!);
  expect(normalized.changed).toBe(true);
  expect(normalized.lists[0]!.groups).toEqual([
    { id: "A", name: "반도체", icon: "cpu", color: "#6D4EBF", symbols: ["005930", "000660"] },
    { id: "C", name: "전력", icon: "zap", color: "#776100", symbols: ["035420"] },
  ]);
  expect(normalizeWatchlists(normalized.lists).changed).toBe(false);
});

test("맨 위 메모를 아래로 내리면 위에 남은 종목은 새 빈칸 묶음이 되고, 색 있는 빈칸은 지워지지 않는다", () => {
  const moved = moveMemo(editMemo(grouped(), "A", { name: "반도체", icon: undefined, color: "orange" }), "A", { groupId: "A", code: "2" }, "spare")!;
  expect(moved.groups.map((g) => [g.id, g.name, g.color, g.symbols.join("")])).toEqual([["spare", "", undefined, "4"], ["A", "반도체", "orange", "2"], ["B", "관찰", undefined, "5"], ["C", "기타", undefined, "136"]]);
  assertGrouped(moved);
  const coloredTop = editMemo(grouped(), "A", { name: "", icon: undefined, color: "teal" });
  const kept = moveMemo(coloredTop, "B", { groupId: "A", code: "4" }, "spare")!;
  expect(kept.groups[0]).toEqual({ id: "A", name: "", color: "teal", symbols: [] });
  const plainTop = editMemo(grouped(), "A", { name: "", icon: undefined, color: undefined });
  const droppedBlank = moveMemo(plainTop, "B", { groupId: "A", code: "4" }, "spare")!;
  expect(droppedBlank.groups.map((g) => [g.id, g.symbols.join("")])).toEqual([["B", "425"], ["C", "136"]]);
  assertGrouped(droppedBlank);
  const fullGroups = Array.from({ length: MAX_WATCH_GROUPS }, (_, i) => ({
    id: `G${i}`,
    name: `M${i}`,
    symbols: i === 0 ? ["1", "2"] : [],
  }));
  const full: Watchlist = { id: "L", name: "가득", symbols: ["1", "2"], groups: fullGroups };
  expect(moveMemo(full, "G0", { groupId: "G0", code: "2" }, "spare")).toBeNull();
});

test("메모를 한 줄씩 옮길 자리는 위·아래 줄이고, 색 없는 맨 위 빈칸 위로는 가지 않는다", () => {
  const l = grouped();
  expect(memoSpotBy(l, "B", -1)).toEqual({ groupId: "A", code: "2" });
  expect(memoSpotBy(l, "B", 1)).toEqual({ groupId: "C", code: null });
  expect(memoSpotBy(l, "A", -1)).toBeUndefined();
  expect(memoSpotBy(l, "C", 1)).toEqual({ groupId: "C", code: "3" });
  expect(memoSpotBy({ ...l, groups: l.groups.map((g) => (g.id === "C" ? { ...g, symbols: ["1"] } : g)) }, "C", 1)).toBeNull();
  expect(memoSpotBy({ ...l, groups: l.groups.map((g) => (g.id === "C" ? { ...g, symbols: [] } : g)) }, "C", 1)).toBeUndefined();
  expect(spotAfter(l, { groupId: "A", code: null })).toEqual({ groupId: "A", code: "4" });
  expect(spotAfter(l, { groupId: "A", code: "2" })).toEqual({ groupId: "B", code: null });
  expect(spotAfter(l, { groupId: "C", code: "6" })).toBeNull();
  expect(spotAfter(l, null)).toBeNull();
  const blankTop = editMemo(l, "A", { name: "", icon: undefined, color: undefined });
  expect(memoSpotBy({ ...blankTop, groups: blankTop.groups.map((g) => (g.id === "A" ? { ...g, symbols: [] } : g)) }, "B", -1)).toBeUndefined();
  const coloredBlankTop = editMemo(l, "A", { name: "", icon: undefined, color: "pink" });
  expect(memoSpotBy({ ...coloredBlankTop, groups: coloredBlankTop.groups.map((g) => (g.id === "A" ? { ...g, symbols: [] } : g)) }, "B", -1)).toEqual({ groupId: "A", code: null });
});

test("그룹을 지우면 그 그룹에만 있던 종목도 빠진다", () => {
  const gone = deleteGroup(grouped(), "A");
  expect(gone.symbols).toEqual(["1", "3", "5", "6"]);
  expect(gone.groups.map((g) => g.id)).toEqual(["B", "C"]);
  assertGrouped(gone);
  const l = grouped();
  expect(deleteGroup(l, "Z")).toBe(l);
});

const dropped = (l: Watchlist, row: { code: string; groupId: string }, target: DropTarget, how: DropHow = "move") => {
  const result = dropRow(l, row, target, how);
  if (!("list" in result)) throw new Error(result.refusal);
  assertGrouped(result.list);
  return result.list;
};
const refusal = (l: Watchlist, row: { code: string; groupId: string }, target: DropTarget, how: DropHow = "move") => {
  const result = dropRow(l, row, target, how);
  return "refusal" in result ? result.refusal : null;
};
const groupsOf = (l: Watchlist) => l.groups.map((g) => g.symbols);
const toEnd = (groupId: string): DropTarget => ({ groupId, before: null });

test("다른 그룹 줄 위에 놓으면 그 줄 앞으로 옮기고 원래 그룹에서 빠진다", () => {
  const l = grouped();
  expect(groupsOf(dropped(l, { code: "2", groupId: "A" }, { groupId: "B", before: "5" }))).toEqual([["4"], ["2", "5"], ["1", "3", "6"]]);
  expect(groupsOf(dropped(l, { code: "1", groupId: "C" }, { groupId: "A", before: "2" }))).toEqual([["4", "1", "2"], ["5"], ["3", "6"]]);
  expect(dropped(l, { code: "2", groupId: "A" }, { groupId: "B", before: "5" }).symbols).toBe(l.symbols);
});

test("놓을 줄이 그 그룹에 없으면 맨 끝으로 옮긴다", () => {
  const l = grouped();
  expect(groupsOf(dropped(l, { code: "2", groupId: "A" }, { groupId: "B", before: "9" }))).toEqual([["4"], ["5", "2"], ["1", "3", "6"]]);
});

test("그룹 머리에 놓으면 그 그룹 맨 끝으로 옮기며 메뉴의 옮기기·추가와 같은 결과다", () => {
  const l = grouped();
  const moved = dropped(l, { code: "2", groupId: "A" }, toEnd("B"));
  expect(groupsOf(moved)).toEqual([["4"], ["5", "2"], ["1", "3", "6"]]);
  expect(groupsOf(dropped(l, { code: "1", groupId: "C" }, toEnd("A")))).toEqual([["4", "2", "1"], ["5"], ["3", "6"]]);
  expect(groupsOf(dropped(l, { code: "2", groupId: "A" }, toEnd("B"), "copy"))).toEqual([["4", "2"], ["5", "2"], ["1", "3", "6"]]);
});

test("복사는 원래 그룹에도 남긴다", () => {
  const l = grouped();
  const copied = dropped(l, { code: "2", groupId: "A" }, { groupId: "B", before: "5" }, "copy");
  expect(groupsOf(copied)).toEqual([["4", "2"], ["2", "5"], ["1", "3", "6"]]);
  expect(copied.symbols).toBe(l.symbols);
});

test("대상 그룹에 이미 같은 종목이 있으면 놓을 수 없고, 메뉴의 옮기기는 원래 소속만 뺀다", () => {
  const l = dropped(grouped(), { code: "2", groupId: "A" }, toEnd("B"), "copy");
  expect(refusal(l, { code: "2", groupId: "B" }, toEnd("A"))).toBe("already-in-group");
  expect(refusal(l, { code: "2", groupId: "B" }, { groupId: "A", before: "4" }, "copy")).toBe("already-in-group");
  expect(groupsOf(dropped(l, { code: "2", groupId: "B" }, toEnd("A"), "move-merging"))).toEqual([["4", "2"], ["5"], ["1", "3", "6"]]);
  expect(refusal(l, { code: "2", groupId: "B" }, toEnd("A"), "move-merging")).toBeNull();
});

test("같은 구역이나 없는 줄·없는 그룹으로는 놓을 수 없다", () => {
  const l = grouped();
  expect(refusal(l, { code: "2", groupId: "A" }, toEnd("A"))).toBe("same-group");
  expect(refusal(l, { code: "1", groupId: "C" }, toEnd("Z"))).toBe("missing");
  expect(refusal(l, { code: "9", groupId: "C" }, toEnd("A"))).toBe("missing");
  expect(refusal(l, { code: "5", groupId: "A" }, toEnd("B"))).toBe("missing");
});

test("저장해 둔 목록의 아이콘은 글자열일 때만 남긴다", () => {
  const parsed = parseWatchlists([{ id: "L", name: "기본", symbols: ["1"], groups: [{ id: "A", name: "", icon: "star", symbols: ["1"] }, { id: "B", name: "", symbols: [] }] }])!;
  expect(parsed[0]!.groups).toEqual([{ id: "A", name: "", icon: "star", symbols: ["1"] }, { id: "B", name: "", symbols: [] }]);
});

test("저장해 둔 목록은 그룹 키가 없어도 받고, 그룹의 틀린 종목은 걸러 낸다", () => {
  expect(parseWatchlists([{ id: "L", name: "기본", symbols: ["1"] }])).toEqual([{ id: "L", name: "기본", symbols: ["1"], groups: [] }]);
  expect(parseWatchlists([{ ...grouped(), groups: [{ id: "A", name: "가", symbols: ["2", "9", "2"] }, { id: "B", name: "나", symbols: ["2", "3"] }] }])![0]!.groups)
    .toEqual([{ id: "A", name: "가", symbols: ["2"] }, { id: "B", name: "나", symbols: ["2", "3"] }]);
  expect(parseWatchlists([])).toBeNull();
  expect(parseWatchlists([{ id: "L", name: "기본", symbols: [1] }])).toBeNull();
  expect(parseWatchlists([{ id: "L", name: "기본", symbols: [], groups: [{ id: "A", symbols: [] }] }])).toBeNull();
  expect(parseWatchlists([{ id: "L", name: "기본", symbols: [], groups: {} }])).toBeNull();
});

test("다른 이름에서 만든 새 목록 이름은 20자로 자르고, 겹치면 뒤에 번호를 붙인다", () => {
  const named = (...names: string[]) => names.map((name, i): Watchlist => ({ id: `${i}`, name, symbols: [], groups: [] }));
  expect(listNameFrom(named("기본"), "  고가 200일 신고가 ")).toBe("고가 200일 신고가");
  expect(listNameFrom(named("고가 200일 신고가"), "고가 200일 신고가")).toBe("고가 200일 신고가 2");
  expect(listNameFrom(named("고가 200일 신고가", "고가 200일 신고가 2"), "고가 200일 신고가")).toBe("고가 200일 신고가 3");
  const long = "최근 5일 고가 200일 신고가와 거래량 60일 신고거래량";
  const cut = listNameFrom([], long);
  expect(cut).toBe("최근 5일 고가 200일 신고가와 거");
  expect([...cut].length).toBeLessThanOrEqual(20);
  expect(listNameFrom(named(cut), long)).toBe("최근 5일 고가 200일 신고가와 2");
  for (const name of [cut, listNameFrom(named(cut), long)]) expect([...name].length).toBeLessThanOrEqual(20);
});


test("겹치는 그룹 행은 정렬·빼기·이동에서 서로 독립적이고 마지막 소속을 빼면 목록에서도 빠진다", () => {
  const original = grouped();
  const l = dropped(original, { code: "2", groupId: "A" }, toEnd("B"), "copy");
  expect(l.symbols).toBe(original.symbols);
  expect(refusal(l, { code: "2", groupId: "A" }, toEnd("B"), "copy")).toBe("already-in-group");
  expect(displayOrder(l)).toEqual(["4", "2", "5", "2", "1", "3", "6"]);
  const row = { code: "2", groupId: "B" };
  expect(rowKey(row)).not.toBe(rowKey({ ...row, groupId: "A" }));
  expect(rowExists(l, { ...row, groupId: "C" })).toBe(false);
  const moved = moveSymbol(l, row, 0);
  expect(moved.groups.map((g) => g.symbols)).toEqual([["4", "2"], ["2", "5"], ["1", "3", "6"]]);
  const removed = removeRow(l, row);
  expect(removed.groups.map((g) => g.symbols)).toEqual([["4", "2"], ["5"], ["1", "3", "6"]]);
  expect(removed.symbols).toBe(l.symbols);
  expect(removeRow(removed, row)).toBe(removed);
  expect(moveSymbol(removed, row, 0)).toBe(removed);
  const removedLast = removeRow(removed, { code: "2", groupId: "A" });
  expect(removedLast.symbols).not.toContain("2");
  expect(removedLast.groups.map((g) => g.symbols)).toEqual([["4"], ["5"], ["1", "3", "6"]]);
  expect(removeSymbol(l, "2").groups.map((g) => g.symbols)).toEqual([["4"], ["5"], ["1", "3", "6"]]);
  expect(deleteGroup(l, "A")).toMatchObject({ symbols: ["1", "2", "3", "5", "6"], groups: [{ id: "B", symbols: ["5", "2"] }, { id: "C", symbols: ["1", "3", "6"] }] });
  expect(groupsOf(dropped(l, row, toEnd("A"), "move-merging"))).toEqual([["4", "2"], ["5"], ["1", "3", "6"]]);
  assertGrouped(l);
});

const withGroups = (): Watchlist => ({ id: "L", name: "기본", symbols: ["1", "2"], groups: [{ id: "g", name: "반도체", symbols: ["1"] }, { id: "h", name: "2차전지", symbols: ["2"] }] });

test("묶음을 골라 넣고 이미 그 묶음에 있으면 바꾸지 않는다", () => {
  const added = putSymbol(withGroups(), "3", "g");
  expect(added).toMatchObject({ outcome: "added", list: { symbols: ["1", "2", "3"], groups: [{ id: "g", symbols: ["1", "3"] }, { id: "h", symbols: ["2"] }] } });
  assertGrouped(added.list);
  const joined = putSymbol(withGroups(), "2", "g");
  expect(joined).toMatchObject({ outcome: "joined", list: { symbols: ["1", "2"], groups: [{ id: "g", symbols: ["1", "2"] }, { id: "h", symbols: ["2"] }] } });
  assertGrouped(joined.list);
  const before = withGroups();
  expect(putSymbol(before, "1", "g")).toEqual({ list: before, outcome: "already" });
});

test("새 종목을 그룹에 넣으면 목록과 그 그룹에만 들어간다", () => {
  const { list, outcome } = putSymbol(withGroups(), "3", "g");
  expect(outcome).toBe("added");
  expect(list.symbols).toEqual(["1", "2", "3"]);
  expect(list.groups.map((g) => g.symbols)).toEqual([["1", "3"], ["2"]]);
  assertGrouped(list);
});

test("이미 목록에 있는 종목은 그룹에 더하고 다른 그룹 소속은 그대로 둔다", () => {
  const { list, outcome } = putSymbol(withGroups(), "2", "g");
  expect(outcome).toBe("joined");
  expect(list.symbols).toEqual(["1", "2"]);
  expect(list.groups.map((g) => g.symbols)).toEqual([["1", "2"], ["2"]]);
  assertGrouped(list);
});

test("이미 그 그룹에 있거나 그룹이 지워졌으면 목록을 바꾸지 않는다", () => {
  const before = withGroups();
  expect(putSymbol(before, "1", "g")).toEqual({ list: before, outcome: "already" });
  expect(putSymbol(before, "3", "gone")).toEqual({ list: before, outcome: "missing" });
});

test("putSymbol은 before 위치 앞에 삽입하고 이미 다른 그룹에 있어도 겹쳐 넣는다", () => {
  const base: Watchlist = { id: "L", name: "기본", symbols: ["1", "2", "3"], groups: [{ id: "g", name: "반도체", symbols: ["1", "3"] }, { id: "h", name: "2차전지", symbols: ["2"] }] };
  const added = putSymbol(base, "4", "g", "3");
  expect(added.outcome).toBe("added");
  expect(added.list.symbols).toEqual(["1", "2", "3", "4"]);
  expect(added.list.groups[0]!.symbols).toEqual(["1", "4", "3"]);
  assertGrouped(added.list);

  const joined = putSymbol(base, "2", "g", "1");
  expect(joined.outcome).toBe("joined");
  expect(joined.list.symbols).toEqual(["1", "2", "3"]);
  expect(joined.list.groups.map((g) => g.symbols)).toEqual([["2", "1", "3"], ["2"]]);
  assertGrouped(joined.list);

  const defaultInsert = putSymbol({ id: "L", name: "기본", symbols: ["1", "2"], groups: [{ id: "g0", name: "기본", symbols: ["1", "2"] }] }, "3", "g0", "1");
  expect(defaultInsert.outcome).toBe("added");
  expect(defaultInsert.list.groups[0]!.symbols).toEqual(["3", "1", "2"]);
  assertGrouped(defaultInsert.list);

  expect(putSymbol(base, "1", "g", "3")).toEqual({ list: base, outcome: "already" });
});

test("createGroupWithSymbols는 새 종목을 목록과 새 묶음에 함께 넣고 기존 소속도 유지한다", () => {
  const base = withGroups();
  const added = createGroupWithSymbols(base, "k", "반도체", ["3"]).list;
  expect(added.symbols).toEqual(["1", "2", "3"]);
  expect(added.groups.map((g) => [g.id, g.symbols])).toEqual([["g", ["1"]], ["h", ["2"]], ["k", ["3"]]]);
  assertGrouped(added);

  const overlapped = createGroupWithSymbols(base, "k", "", ["2"]).list;
  expect(overlapped.symbols).toEqual(["1", "2"]);
  expect(overlapped.groups.map((g) => [g.id, g.symbols])).toEqual([["g", ["1"]], ["h", ["2"]], ["k", ["2"]]]);
  assertGrouped(overlapped);

  expect(createGroupWithSymbols(base, "g", "겹침", ["3"]).list).toBe(base);
});

test("groupLooseSymbols는 0그룹을 빈칸 묶음으로, 혼합 미분류를 맨 끝 기타로 정규화하고 표시 순서와 멱등성을 지킨다", () => {
  let seq = 0;
  const mk = () => `id-${++seq}`;

  const fromFlat = groupLooseSymbols({ id: "L1", name: "기본", symbols: ["005930", "000660"], groups: [] }, mk);
  expect(fromFlat.groups).toEqual([{ id: "id-1", name: "", symbols: ["005930", "000660"] }]);
  expect(displayOrder(fromFlat)).toEqual(["005930", "000660"]);
  assertGrouped(fromFlat);
  expect(groupLooseSymbols(fromFlat, mk)).toBe(fromFlat);

  const fromEmpty = groupLooseSymbols({ id: "L2", name: "빈", symbols: [], groups: [] }, mk);
  expect(fromEmpty.groups).toEqual([{ id: "id-2", name: "", symbols: [] }]);
  assertGrouped(fromEmpty);
  expect(groupLooseSymbols(fromEmpty, mk)).toBe(fromEmpty);

  const mixed: Watchlist = {
    id: "L",
    name: "기본",
    symbols: ["1", "2", "3", "4", "5", "6"],
    groups: [{ id: "A", name: "반도체", symbols: ["4", "2"] }, { id: "B", name: "관찰", symbols: ["5"] }],
  };
  const orderBefore = displayOrder(mixed);
  const fromMixed = groupLooseSymbols(mixed, mk);
  expect(fromMixed.groups).toEqual([
    { id: "A", name: "반도체", symbols: ["4", "2"] },
    { id: "B", name: "관찰", symbols: ["5"] },
    { id: "id-3", name: "기타", symbols: ["1", "3", "6"] },
  ]);
  expect(displayOrder(fromMixed)).toEqual(orderBefore);
  assertGrouped(fromMixed);
  expect(groupLooseSymbols(fromMixed, mk)).toBe(fromMixed);

  const clash: Watchlist = {
    id: "L3",
    name: "충돌",
    symbols: ["1", "2", "3"],
    groups: [
      { id: "g1", name: "기타", symbols: ["1"] },
      { id: "g2", name: "기타 2", symbols: ["2"] },
    ],
  };
  const resolvedClash = groupLooseSymbols(clash, mk);
  expect(resolvedClash.groups.at(-1)).toEqual({ id: "id-4", name: "기타 3", symbols: ["3"] });
  assertGrouped(resolvedClash);

  const clean = withGroups();
  expect(groupLooseSymbols(clean, mk)).toBe(clean);
  expect(DEFAULT_WATCHLISTS.every((l) => groupLooseSymbols(l, mk) === l)).toBe(true);
  DEFAULT_WATCHLISTS.forEach(assertGrouped);
});

test("groupLooseSymbols와 normalizeWatchlists는 그룹 100개 한도일 때 미분류를 마지막 그룹 끝에 붙이고 알림을 돌려준다", () => {
  const fullGroups = Array.from({ length: MAX_WATCH_GROUPS }, (_, i) => ({
    id: `G${i}`,
    name: `그룹 ${i + 1}`,
    symbols: i === MAX_WATCH_GROUPS - 1 ? ["1"] : [],
  }));
  const full: Watchlist = { id: "L", name: "가득참", symbols: ["1", "2", "3"], groups: fullGroups };
  const result = normalizeWatchlists([full], () => "unused");
  expect(result.changed).toBe(true);
  expect(result.lists[0]!.groups).toHaveLength(MAX_WATCH_GROUPS);
  expect(result.lists[0]!.groups.at(-1)!.symbols).toEqual(["1", "2", "3"]);
  expect(displayOrder(result.lists[0]!)).toEqual(displayOrder(full));
  expect(result.cappedMerges).toEqual([{ listName: "가득참", groupName: "그룹 100", count: 2 }]);
  assertGrouped(result.lists[0]!);
  const second = normalizeWatchlists(result.lists, () => "unused");
  expect(second.changed).toBe(false);
  expect(second.lists).toBe(result.lists);
  expect(second.cappedMerges).toEqual([]);
});

test("deleteGroup은 옮기고 지우기와 종목도 지우기를 지원하고 마지막 그룹은 지우지 않는다", () => {
  const base: Watchlist = {
    id: "L",
    name: "기본",
    symbols: ["1", "2", "3"],
    groups: [
      { id: "A", name: "반도체", symbols: ["1", "2"] },
      { id: "B", name: "2차전지", symbols: ["2", "3"] },
    ],
  };
  const moved = deleteGroup(base, "A", { moveTo: "B" });
  expect(moved).toEqual({
    id: "L",
    name: "기본",
    symbols: ["1", "2", "3"],
    groups: [{ id: "B", name: "2차전지", symbols: ["2", "3", "1"] }],
  });
  assertGrouped(moved);
  expect(deleteGroup(moved, "B")).toBe(moved);
  expect(deleteGroup(base, "A", { moveTo: "A" })).toBe(base);
  expect(deleteGroup(base, "A", { moveTo: "missing" })).toBe(base);

  const droppedGroup = deleteGroup(base, "A");
  expect(droppedGroup).toEqual({
    id: "L",
    name: "기본",
    symbols: ["2", "3"],
    groups: [{ id: "B", name: "2차전지", symbols: ["2", "3"] }],
  });
  assertGrouped(droppedGroup);
});

test("모든 공개 연산이 assertGrouped 불변식을 유지한다", () => {
  let l: Watchlist = { id: "L", name: "기본", symbols: [], groups: [{ id: "g0", name: "기본", symbols: [] }] };
  assertGrouped(l);
  expect(defaultPutGroup(l)).toBe("g0");
  l = putSymbol(l, "1", "g0").list;
  assertGrouped(l);
  l = putSymbols(l, ["2", "3", "1"], "g0").list;
  assertGrouped(l);
  l = createGroupWithSymbols(l, "g1", "반도체", ["2", "4"]).list;
  assertGrouped(l);
  expect(defaultPutGroup(l)).toBe("g1");
  l = editMemo(l, "g1", { name: "칩", icon: undefined, color: undefined });
  assertGrouped(l);
  l = moveGroupBefore(l, "g1", "g0");
  assertGrouped(l);
  l = moveSymbol(l, { code: "3", groupId: "g0" }, 0);
  assertGrouped(l);
  l = moveSymbolBy(l, { code: "3", groupId: "g0" }, 1);
  assertGrouped(l);
  const movedRow = dropRow(l, { code: "1", groupId: "g0" }, { groupId: "g1", before: "4" }, "move");
  if (!("list" in movedRow)) throw new Error(movedRow.refusal);
  l = movedRow.list;
  assertGrouped(l);
  l = removeRow(l, { code: "3", groupId: "g0" });
  assertGrouped(l);
  l = removeSymbol(l, "4");
  assertGrouped(l);
});

test("목록 ID가 길어도 미분류 그룹 ID는 서버 상한 64바이트를 넘지 않고 겹치지 않는다", () => {
  const longId = "가".repeat(30);
  const list: Watchlist = { id: longId, name: "목록", symbols: ["1"], groups: [] };
  const first = looseGroupIdOf(list);
  expect(new TextEncoder().encode(first).length).toBeLessThanOrEqual(64);
  expect(first.endsWith(":loose")).toBe(true);
  const second = looseGroupIdOf({ ...list, groups: [{ id: first, name: "x", symbols: [] }] });
  expect(second).not.toBe(first);
  expect(new TextEncoder().encode(second).length).toBeLessThanOrEqual(64);
  const ascii = looseGroupIdOf({ ...list, id: "a".repeat(64) });
  expect(ascii).toBe(`${"a".repeat(58)}:loose`);
});

test("미분류 그룹 ID는 목록 ID에서 결정적으로 정해지고 기존 그룹 ID와 겹치지 않는다", () => {
  const loose: Watchlist = { id: "L", name: "목록", symbols: ["1", "2"], groups: [{ id: "G", name: "그룹", symbols: ["1"] }] };
  const first = normalizeWatchlists([loose]);
  const second = normalizeWatchlists([loose]);
  expect(first.lists[0]!.groups.at(-1)!.id).toBe("L:loose");
  expect(second.lists[0]!.groups.at(-1)!.id).toBe(first.lists[0]!.groups.at(-1)!.id);
  expect(looseGroupIdOf({ ...loose, groups: [{ id: "L:loose", name: "x", symbols: [] }, { id: "L:loose-2", name: "y", symbols: [] }] })).toBe("L:loose-3");
  assertGrouped(first.lists[0]!);
});

test("symbolCap에 도달하거나 넘었을 때 새 종목은 막고 기존 종목의 다른 그룹 합류는 허용한다", () => {
  const base: Watchlist = {
    id: "L",
    name: "기본",
    symbols: ["1", "2", "3"],
    groups: [
      { id: "g1", name: "반도체", symbols: ["1", "2"] },
      { id: "g2", name: "AI", symbols: ["3"] },
    ],
  };

  expect(putSymbol(base, "4", "g1", null, 3)).toEqual({ list: base, outcome: "limit" });
  expect(putSymbol(base, "4", "g1", null, 2)).toEqual({ list: base, outcome: "limit" });
  expect(putSymbol(base, "1", "g1", null, 2)).toEqual({ list: base, outcome: "already" });

  const joinedAtCap = putSymbol(base, "3", "g1", null, 3);
  expect(joinedAtCap.outcome).toBe("joined");
  expect(joinedAtCap.list.symbols).toEqual(["1", "2", "3"]);
  expect(joinedAtCap.list.groups[0]!.symbols).toEqual(["1", "2", "3"]);
  assertGrouped(joinedAtCap.list);

  const joinedOverCap = putSymbol(base, "3", "g1", null, 2);
  expect(joinedOverCap.outcome).toBe("joined");
  expect(joinedOverCap.list.symbols).toEqual(["1", "2", "3"]);
  assertGrouped(joinedOverCap.list);
});

test("putSymbols는 남은 한도만큼 새 종목을 넣고 기존 목록 종목 합류는 한도를 쓰지 않는다", () => {
  const base: Watchlist = {
    id: "L",
    name: "기본",
    symbols: ["1", "2"],
    groups: [
      { id: "g1", name: "반도체", symbols: ["1"] },
      { id: "g2", name: "AI", symbols: ["2"] },
    ],
  };

  const partial = putSymbols(base, ["1", "2", "3", "4", "5"], "g1", 3);
  expect(partial.added).toBe(2);
  expect(partial.blocked).toBe(2);
  expect(partial.list.symbols).toEqual(["1", "2", "3"]);
  expect(partial.list.groups[0]!.symbols).toEqual(["1", "2", "3"]);
  assertGrouped(partial.list);

  const blockedAll = putSymbols(partial.list, ["6", "7"], "g1", 3);
  expect(blockedAll).toEqual({ list: partial.list, added: 0, blocked: 2 });

  const overCapJoinOnly = putSymbols(partial.list, ["3", "8"], "g2", 2);
  expect(overCapJoinOnly.added).toBe(1);
  expect(overCapJoinOnly.blocked).toBe(1);
  expect(overCapJoinOnly.list.symbols).toEqual(["1", "2", "3"]);
  expect(overCapJoinOnly.list.groups[1]!.symbols).toEqual(["2", "3"]);
  assertGrouped(overCapJoinOnly.list);
});

test("createGroupWithSymbols는 모든 종목이 한도에 막히면 빈 그룹을 만들지 않는다", () => {
  const base: Watchlist = {
    id: "L",
    name: "기본",
    symbols: ["1", "2"],
    groups: [{ id: "g1", name: "기본", symbols: ["1", "2"] }],
  };

  expect(createGroupWithSymbols(base, "g2", "새그룹", ["3", "4"], 2)).toEqual({
    list: base,
    created: false,
    added: 0,
    blocked: 2,
  });

  const partial = createGroupWithSymbols(base, "g2", "새그룹", ["2", "3", "4"], 3);
  expect(partial.created).toBe(true);
  expect(partial.added).toBe(2);
  expect(partial.blocked).toBe(1);
  expect(partial.list.symbols).toEqual(["1", "2", "3"]);
  expect(partial.list.groups[1]).toEqual({ id: "g2", name: "새그룹", symbols: ["2", "3"] });
  assertGrouped(partial.list);

  const existingOverlap = createGroupWithSymbols(base, "g2", "새그룹", ["2"], 1).list;
  expect(existingOverlap.symbols).toEqual(["1", "2"]);
  expect(existingOverlap.groups[1]).toEqual({ id: "g2", name: "새그룹", symbols: ["2"] });
  assertGrouped(existingOverlap);
});

test("normalizeWatchlists와 parseWatchlists는 종목 수가 많아도 기존 종목을 지우지 않는다", () => {
  const symbols = Array.from({ length: 250 }, (_, i) => String(i + 1).padStart(6, "0"));
  const raw: Watchlist = { id: "L", name: "큰목록", symbols, groups: [] };
  const parsed = parseWatchlists([raw]);
  expect(parsed?.[0]!.symbols).toHaveLength(250);
  const normalized = normalizeWatchlists(parsed!);
  expect(normalized.lists[0]!.symbols).toHaveLength(250);
  expect(normalized.lists[0]!.groups[0]!.symbols).toHaveLength(250);
  assertGrouped(normalized.lists[0]!);
});

test("그룹을 다른 그룹 앞이나 목록 끝으로 옮기고, 자리가 같으면 목록을 그대로 둔다", () => {
  const list: Watchlist = { id: "L", name: "기본", symbols: [], groups: ["A", "B", "C"].map((id) => ({ id, name: id, symbols: [] })) };
  const order = (l: Watchlist) => l.groups.map((g) => g.id).join("");
  expect(order(moveGroupBefore(list, "C", "A"))).toBe("CAB");
  expect(order(moveGroupBefore(list, "A", "C"))).toBe("BAC");
  expect(order(moveGroupBefore(list, "A", null))).toBe("BCA");
  expect(moveGroupBefore(list, "A", "B")).toBe(list);
  expect(moveGroupBefore(list, "A", "A")).toBe(list);
  expect(moveGroupBefore(list, "A", "없음")).toBe(list);
  expect(moveGroupBefore(list, "없음", "A")).toBe(list);
});

test("normalizeWatchlists는 여러 목록을 합치지 않고 각 목록의 미분류만 정리한다", () => {
  const many: Watchlist[] = [
    { id: "A", name: "단타", symbols: ["1"], groups: [{ id: "a1", name: "기본", symbols: ["1"] }] },
    { id: "B", name: "스윙", symbols: ["2", "3"], groups: [{ id: "b1", name: "", symbols: ["2"] }] },
  ];
  const normalized = normalizeWatchlists(many);
  expect(normalized.changed).toBe(true);
  expect(normalized.lists).toHaveLength(2);
  expect(normalized.lists[0]).toBe(many[0]);
  expect(normalized.lists[1]!.groups.map((g) => g.symbols)).toEqual([["2"], ["3"]]);
  const stable = normalizeWatchlists(normalized.lists);
  expect(stable).toEqual({ lists: normalized.lists, changed: false, cappedMerges: [] });
  expect(stable.lists).toBe(normalized.lists);
});

test("usedSymbols를 넘기면 전체 목록 합집합 기준으로 종목 상한을 적용한다", () => {
  const first: Watchlist = { id: "A", name: "하나", symbols: ["1", "2"], groups: [{ id: "a", name: "", symbols: ["1", "2"] }] };
  const second: Watchlist = { id: "B", name: "둘", symbols: ["2"], groups: [{ id: "b", name: "", symbols: ["2"] }] };
  const used = allWatchlistSymbols([first, second]);
  expect(putSymbol(second, "3", "b", null, 2, used).outcome).toBe("limit");
  expect(putSymbol(second, "1", "b", null, 2, used)).toMatchObject({ outcome: "added", list: { symbols: ["2", "1"] } });
  const batch = putSymbols(second, ["1", "3", "4"], "b", 3, used);
  expect(batch.added).toBe(2);
  expect(batch.blocked).toBe(1);
  expect(batch.list.symbols).toEqual(["2", "1", "3"]);
  const groupedAdd = createGroupWithSymbols(second, "g", "새", ["1", "3"], 2, used);
  expect(groupedAdd).toMatchObject({ created: true, added: 1, blocked: 1 });
  expect(groupedAdd.list.symbols).toEqual(["2", "1"]);
});

test("다중 목록 이름 검증과 생성·이름 변경·삭제가 동작한다", () => {
  const base: Watchlist[] = [{ id: "A", name: "반도체", symbols: [], groups: [{ id: "a", name: "", symbols: [] }] }];
  expect(validateWatchlistName(base, "   ")).toEqual({ ok: false, reason: "empty" });
  expect(validateWatchlistName(base, "가".repeat(21))).toEqual({ ok: false, reason: "too_long" });
  expect(validateWatchlistName(base, " 반도체 ")).toEqual({ ok: false, reason: "duplicate" });
  expect(validateWatchlistName(base, "반도체", "A")).toEqual({ ok: true, name: "반도체" });
  expect(deleteList(base, "A")).toBeNull();
  const created = createList(base, "B", " 단타 ", "b")!;
  expect(created).toHaveLength(2);
  expect(created[1]).toEqual({ id: "B", name: "단타", symbols: [], groups: [{ id: "b", name: "", symbols: [] }] });
  const renamed = renameList(created, "B", "스윙")!;
  expect(renamed[1]!.name).toBe("스윙");
  expect(renameList(created, "B", "반도체")).toBeNull();
  expect(sameWatchlists(deleteList(renamed, "B")!, base)).toBe(true);
  const full = Array.from({ length: MAX_WATCHLISTS }, (_, i) => ({ id: `L${i}`, name: `목록 ${i}`, symbols: [], groups: [{ id: `g${i}`, name: "", symbols: [] }] }));
  expect(createList(full, "extra", "추가", "gx")).toBeNull();
});

test("dropRowAcrossLists와 moveMemoAcrossLists는 다른 목록 간 종목·메모 이동과 불변식을 지킨다", () => {
  const lists: Watchlist[] = [
    { id: "A", name: "하나", symbols: ["1", "2"], groups: [{ id: "a1", name: "메모", icon: "star", symbols: ["1", "2"] }] },
    { id: "B", name: "둘", symbols: ["3"], groups: [{ id: "b1", name: "", symbols: ["3"] }] },
  ];
  const copied = dropRowAcrossLists(lists, "A", { code: "1", groupId: "a1" }, "B", "b1", "3", "copy");
  expect(copied.kind).toBe("ok");
  if (copied.kind === "ok") {
    expect(copied.lists[0]!.symbols).toEqual(["1", "2"]);
    expect(copied.lists[1]!.groups[0]!.symbols).toEqual(["1", "3"]);
    expect(dropRowAcrossLists(copied.lists, "A", { code: "1", groupId: "a1" }, "B", "b1", null, "copy")).toEqual({ kind: "refused", reason: "already" });
  }
  const moved = dropRowAcrossLists(lists, "A", { code: "2", groupId: "a1" }, "B", "b1", null, "move");
  expect(moved.kind).toBe("ok");
  if (moved.kind === "ok") {
    expect(moved.lists[0]!.symbols).toEqual(["1"]);
    expect(moved.lists[1]!.symbols).toEqual(["3", "2"]);
    moved.lists.forEach(assertGrouped);
  }
  const memoMoved = moveMemoAcrossLists(lists, "A", "a1", "B", "b1", "fallback");
  expect(memoMoved.kind).toBe("ok");
  if (memoMoved.kind === "ok") {
    expect(memoMoved.lists[0]!.groups).toEqual([{ id: "fallback", name: "", symbols: [] }]);
    expect(memoMoved.lists[0]!.symbols).toEqual([]);
    expect(memoMoved.lists[1]!.groups.map((g) => g.id)).toEqual(["a1", "b1"]);
    expect(memoMoved.lists[1]!.symbols).toEqual(["3", "1", "2"]);
    memoMoved.lists.forEach(assertGrouped);
  }
});

test("migrateWatchlistToCellLists는 단일 목록과 창 배열을 칸별 목록으로 옮기고 불변식을 지킨다", () => {
  const blank: Watchlist = { id: "W", name: "기본", symbols: [], groups: [{ id: "g1", name: "", symbols: [] }] };
  expect(migrateWatchlistToCellLists(blank, [{ id: "w1" }]).lists.map((l) => [l.id, l.name])).toEqual([["W", "목록 1"]]);

  const named: Watchlist = { id: "W", name: "기본", symbols: ["1"], groups: [{ id: "g1", name: "반도체", icon: "cpu", symbols: ["1"] }] };
  const oneCell = migrateWatchlistToCellLists(named, [{ id: "w1" }]);
  expect(oneCell.lists[0]).toMatchObject({ id: "W", name: "반도체" });
  expect(oneCell.windowGrids.get("w1")).toBeUndefined();

  const longName: Watchlist = { id: "W", name: "기본", symbols: [], groups: [{ id: "g1", name: "가".repeat(25), symbols: [] }] };
  expect(migrateWatchlistToCellLists(longName, []).lists[0]!.name).toBe("가".repeat(20));

  const multi: Watchlist = {
    id: "W",
    name: "기본",
    symbols: ["1", "2", "3", "4"],
    groups: [
      { id: "g1", name: "중복", icon: "a", symbols: ["1", "2"] },
      { id: "g2", name: "보조", symbols: ["2"] },
      { id: "g3", name: "중복", icon: "b", symbols: ["3"] },
      { id: "g4", name: "숨김", symbols: ["4"] },
    ],
  };
  const migrated = migrateWatchlistToCellLists(multi, [
    { id: "small", grid: { cols: 2, rows: 1, cells: [["g1"], ["g2"]], hidden: ["g3", "g4"] } },
    { id: "primary", grid: { cols: 2, rows: 1, cells: [["g1", "g2"], ["g3"]], hidden: ["g4"] } },
  ]);
  expect(migrated.lists.map((l) => l.name)).toEqual(["중복", "중복 2", "나머지"]);
  expect(migrated.lists[0]!.id).toBe("W");
  expect(migrated.lists[0]!.groups.map((g) => g.id)).toEqual(["g1", "g2"]);
  expect(migrated.windowGrids.get("primary")).toEqual({ cols: 2, rows: 1, slots: ["W", "W:cell-1"] });
  expect(migrated.windowGrids.get("small")).toEqual({ cols: 2, rows: 1, slots: ["W"] });
  expect(allWatchlistSymbols(migrated.lists)).toEqual(new Set(multi.symbols));
  migrated.lists.forEach(assertGrouped);

  const shrunk = migrateWatchlistToCellLists(multi, [
    { id: "only", grid: { cols: 1, rows: 1, cells: [["g1", "g2"], ["g3"]], hidden: ["g4"] } },
  ]);
  expect(shrunk.windowGrids.get("only")).toEqual({ cols: 1, rows: 1, slots: ["W", "W:cell-1"] });

  const manyGroups = Array.from({ length: 22 }, (_, i) => ({ id: `g${i}`, name: `메모${i}`, symbols: [String(i)] }));
  const huge: Watchlist = { id: "W", name: "기본", symbols: manyGroups.map((g) => g.symbols[0]!), groups: manyGroups };
  const capped = migrateWatchlistToCellLists(huge, [{
    id: "w",
    grid: { cols: 6, rows: 4, cells: manyGroups.slice(0, 21).map((g) => [g.id]), hidden: ["g21"] },
  }]);
  expect(capped.lists).toHaveLength(MAX_WATCHLISTS);
  expect(capped.lists[19]!.groups.map((g) => g.id)).toEqual(["g19", "g20", "g21"]);
  expect(allWatchlistSymbols(capped.lists)).toEqual(new Set(huge.symbols));

  expect(migrateWindowGrid({ list: "W" }, migrated.lists)).toEqual({ cols: 1, rows: 1, slots: ["W"] });
  expect(migrateWindowGrid({ list: "W", grid: { cols: 2, rows: 1, cells: [["g1"], ["g3"]] } }, migrated.lists)).toEqual({ cols: 2, rows: 1, slots: ["W", "W:cell-1"] });
  expect(migrateWindowGrid({ list: "W", view: { arrange: "flow", columns: 3 } }, migrated.lists)).toEqual({ cols: 3, rows: 1, slots: ["W"] });
  expect(migrateWindowGrid({ grid: { cols: 2, rows: 1, slots: ["W", "W:cell-1"] } }, migrated.lists)).toEqual({ cols: 2, rows: 1, slots: ["W", "W:cell-1"] });
});

test("빈칸을 없애도 종목과 순서는 그대로이고, 글자를 쓰는 중인 메모는 남긴다", () => {
  const list: Watchlist = {
    id: "L",
    name: "기본",
    symbols: ["1", "2", "3", "4"],
    groups: [
      { id: "top", name: "", color: "#007061", symbols: ["1"] },
      { id: "gap", name: "", symbols: ["2", "1"] },
      { id: "memo", name: "관찰", symbols: ["3"] },
      { id: "draft", name: "", symbols: ["4"] },
    ],
  };
  expect(foldBlankMemos(list).groups).toEqual([{ id: "top", name: "", symbols: ["1", "2"] }, { id: "memo", name: "관찰", symbols: ["3", "4"] }]);
  expect(foldBlankMemos(list, "draft").groups.map((g) => g.id)).toEqual(["top", "memo", "draft"]);
  const folded = foldBlankMemos(list);
  expect(foldBlankMemos(folded)).toBe(folded);
});
