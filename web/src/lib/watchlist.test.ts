import { expect, test } from "vitest";
import type { Watchlist } from "../api/generated/Watchlist";
import {
  addSymbol,
  addSymbols,
  addSymbolToNewGroup,
  assertGrouped,
  createGroup,
  createGroupWithSymbols,
  createWatchlist,
  DEFAULT_WATCHLISTS,
  defaultPutGroup,
  deleteGroup,
  displayOrder,
  dropRow,
  type DropHow,
  type DropTarget,
  duplicateWatchlist,
  groupLooseSymbols,
  groupNameProblem,
  listNameFrom,
  MAX_WATCH_GROUPS,
  moveGroupBy,
  moveSymbol,
  moveSymbolBy,
  nameProblem,
  nextGroupName,
  nextListName,
  normalizeWatchlists,
  parseWatchlists,
  putSymbol,
  putSymbols,
  removeRow,
  removeSymbol,
  renameGroup,
  rowExists,
  rowKey,
  transferSymbol,
  ungroup,
  watchSections,
} from "./watchlist";

const list = ["005930", "000660", "035420"] as const;
const flat: Watchlist = { id: "L", name: "기본", symbols: [...list], groups: [] };
const symbolsOf = (l: Watchlist) => l.symbols;

const grouped = (): Watchlist => ({
  id: "L",
  name: "기본",
  symbols: ["1", "2", "3", "4", "5", "6"],
  groups: [{ id: "A", name: "반도체", symbols: ["4", "2"] }, { id: "B", name: "관찰", symbols: ["5"] }],
});

function expectInvariants(l: Watchlist) {
  const members = new Set(l.symbols);
  const grouped = l.groups.flatMap((g) => g.symbols);
  expect(grouped.every((c) => members.has(c)), "그룹의 종목은 목록에 있다").toBe(true);
  for (const group of l.groups) expect(new Set(group.symbols).size).toBe(group.symbols.length);
  expect(members.size).toBe(l.symbols.length);
  expect(new Set(l.groups.map((g) => g.name)).size).toBe(l.groups.length);
  expect(new Set(l.groups.map((g) => g.id)).size).toBe(l.groups.length);
}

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
  expect(symbolsOf(removeSymbol(flat, "000660"))).toEqual(["005930", "035420"]);
  expect(removeSymbol(flat, "999999")).toBe(flat);
});

test("그룹에 있는 종목을 지우면 그룹에서도 빠진다", () => {
  const after = removeSymbol(grouped(), "2");
  expect(after).toEqual({ ...grouped(), symbols: ["1", "3", "4", "5", "6"], groups: [{ id: "A", name: "반도체", symbols: ["4"] }, grouped().groups[1]] });
  expectInvariants(after);
});

test("끌어 놓으면 그 자리로 옮긴다", () => {
  expect(symbolsOf(moveSymbol(flat, { code: "035420", groupId: null }, 0))).toEqual(["035420", "005930", "000660"]);
  expect(symbolsOf(moveSymbol(flat, { code: "005930", groupId: null }, 2))).toEqual(["000660", "035420", "005930"]);
  expect(symbolsOf(moveSymbol(flat, { code: "005930", groupId: null }, 99))).toEqual(["000660", "035420", "005930"]);
  expect(moveSymbol(flat, { code: "005930", groupId: null }, 0)).toBe(flat);
  expect(moveSymbol(flat, { code: "999999", groupId: null }, 0)).toBe(flat);
});

test("Alt+↑/↓는 한 칸씩 옮기고, 끝에서는 그대로다", () => {
  expect(symbolsOf(moveSymbolBy(flat, { code: "000660", groupId: null }, -1))).toEqual(["000660", "005930", "035420"]);
  expect(symbolsOf(moveSymbolBy(flat, { code: "000660", groupId: null }, 1))).toEqual(["005930", "035420", "000660"]);
  expect(moveSymbolBy(flat, { code: "005930", groupId: null }, -1)).toBe(flat);
  expect(moveSymbolBy(flat, { code: "035420", groupId: null }, 1)).toBe(flat);
});

test("화면 순서는 그룹 순서, 그룹 안 순서, 마지막에 그룹 없음을 목록 순서대로 둔다", () => {
  expect(watchSections(grouped()).map((s) => [s.group?.id ?? null, s.symbols])).toEqual([["A", ["4", "2"]], ["B", ["5"]], [null, ["1", "3", "6"]]]);
  expect(displayOrder(grouped())).toEqual(["4", "2", "5", "1", "3", "6"]);
  expect(watchSections(flat)).toEqual([{ group: null, symbols: flat.symbols }]);
});

test("그룹 안 종목은 그 그룹 안에서만 옮긴다", () => {
  const l = grouped();
  expect(moveSymbolBy(l, { code: "2", groupId: "A" }, -1).groups[0]!.symbols).toEqual(["2", "4"]);
  expect(moveSymbolBy(l, { code: "2", groupId: "A" }, -1).symbols).toBe(l.symbols);
  expect(moveSymbolBy(l, { code: "4", groupId: "A" }, -1)).toBe(l);
  expect(moveSymbolBy(l, { code: "2", groupId: "A" }, 1)).toBe(l);
  expect(moveSymbol(l, { code: "2", groupId: "A" }, 0).groups[0]!.symbols).toEqual(["2", "4"]);
});

test("그룹 없음의 종목은 그룹 없음 안에서 옮기고 그룹의 종목 자리는 그대로 둔다", () => {
  const l = grouped();
  const down = moveSymbolBy(l, { code: "3", groupId: null }, 1);
  expect(down.symbols).toEqual(["1", "2", "6", "4", "5", "3"]);
  expect(watchSections(down).at(-1)!.symbols).toEqual(["1", "6", "3"]);
  expect(down.groups).toBe(l.groups);
  expect(watchSections(moveSymbol(l, { code: "6", groupId: null }, 0)).at(-1)!.symbols).toEqual(["6", "1", "3"]);
  expect(moveSymbolBy(l, { code: "1", groupId: null }, -1)).toBe(l);
  expect(moveSymbolBy(l, { code: "6", groupId: null }, 1)).toBe(l);
});

test("그룹을 만들면 끝에 붙고, 이름이나 id가 겹치거나 100개면 그대로다", () => {
  const made = createGroup(grouped(), "C", "새 그룹");
  expect(made.groups.map((g) => [g.id, g.name, g.symbols])).toEqual([["A", "반도체", ["4", "2"]], ["B", "관찰", ["5"]], ["C", "새 그룹", []]]);
  expect(made.symbols).toEqual(grouped().symbols);
  const l = grouped();
  expect(createGroup(l, "C", "관찰")).toBe(l);
  expect(createGroup(l, "A", "다른 이름")).toBe(l);
  let full = flat;
  for (let i = 0; i < MAX_WATCH_GROUPS + 2; i++) full = createGroup(full, `G${i}`, `그룹 ${i}`);
  expect(full.groups).toHaveLength(MAX_WATCH_GROUPS);
});

test("종목을 넣어 그룹을 만들면 원래 그룹에도 남는다. 목록에 없는 종목은 넣지 않는다", () => {
  const made = createGroup(grouped(), "C", "새 그룹", ["2", "9", "1"]);
  expect(made.groups.map((g) => g.symbols)).toEqual([["4", "2"], ["5"], ["2", "1"]]);
  expectInvariants(made);
});

test("그룹 이름 바꾸기는 겹치는 이름이나 같은 이름이면 그대로다", () => {
  const l = grouped();
  expect(renameGroup(l, "A", "칩").groups[0]!.name).toBe("칩");
  expect(renameGroup(l, "A", "관찰")).toBe(l);
  expect(renameGroup(l, "A", "반도체")).toBe(l);
  expect(renameGroup(l, "Z", "칩")).toBe(l);
});

test("그룹을 위·아래로 옮기고, 끝에서는 그대로다", () => {
  const l = grouped();
  expect(moveGroupBy(l, "B", -1).groups.map((g) => g.id)).toEqual(["B", "A"]);
  expect(moveGroupBy(l, "A", 1).groups.map((g) => g.id)).toEqual(["B", "A"]);
  expect(moveGroupBy(l, "A", -1)).toBe(l);
  expect(moveGroupBy(l, "B", 1)).toBe(l);
});

test("그룹을 풀면 종목은 그룹 없음으로 남고, 그룹을 지우면 종목도 빠진다", () => {
  const loose = ungroup(grouped(), "A");
  expect(loose.symbols).toEqual(grouped().symbols);
  expect(loose.groups.map((g) => g.id)).toEqual(["B"]);
  expect(watchSections(loose).at(-1)!.symbols).toEqual(["1", "2", "3", "4", "6"]);
  const gone = deleteGroup(grouped(), "A");
  expect(gone.symbols).toEqual(["1", "3", "5", "6"]);
  expect(gone.groups.map((g) => g.id)).toEqual(["B"]);
  const l = grouped();
  expect(ungroup(l, "Z")).toBe(l);
  expect(deleteGroup(l, "Z")).toBe(l);
});

const dropped = (l: Watchlist, row: { code: string; groupId: string | null }, target: DropTarget, how: DropHow = "move") => {
  const result = dropRow(l, row, target, how);
  if (!("list" in result)) throw new Error(result.refusal);
  expectInvariants(result.list);
  return result.list;
};
const refusal = (l: Watchlist, row: { code: string; groupId: string | null }, target: DropTarget, how: DropHow = "move") => {
  const result = dropRow(l, row, target, how);
  return "refusal" in result ? result.refusal : null;
};
const groupsOf = (l: Watchlist) => l.groups.map((g) => g.symbols);
const toEnd = (groupId: string | null): DropTarget => ({ groupId, before: null });

test("다른 그룹 줄 위에 놓으면 그 줄 앞으로 옮기고 원래 그룹에서 빠진다", () => {
  const l = grouped();
  expect(groupsOf(dropped(l, { code: "2", groupId: "A" }, { groupId: "B", before: "5" }))).toEqual([["4"], ["2", "5"]]);
  expect(groupsOf(dropped(l, { code: "1", groupId: null }, { groupId: "A", before: "2" }))).toEqual([["4", "1", "2"], ["5"]]);
  expect(dropped(l, { code: "2", groupId: "A" }, { groupId: "B", before: "5" }).symbols).toBe(l.symbols);
});

test("놓을 줄이 그 그룹에 없으면 맨 끝으로 옮긴다", () => {
  const l = grouped();
  expect(groupsOf(dropped(l, { code: "2", groupId: "A" }, { groupId: "B", before: "9" }))).toEqual([["4"], ["5", "2"]]);
});

test("그룹 머리에 놓으면 그 그룹 맨 끝으로 옮기며 메뉴의 옮기기·추가와 같은 결과다", () => {
  const l = grouped();
  const moved = dropped(l, { code: "2", groupId: "A" }, toEnd("B"));
  expect(groupsOf(moved)).toEqual([["4"], ["5", "2"]]);
  expect(groupsOf(dropped(l, { code: "1", groupId: null }, toEnd("A")))).toEqual([["4", "2", "1"], ["5"]]);
  expect(groupsOf(dropped(l, { code: "2", groupId: "A" }, toEnd("B"), "copy"))).toEqual([["4", "2"], ["5", "2"]]);
});

test("복사는 원래 그룹에도 남기고, 그룹 없음에서 끈 줄은 복사로 놓아도 옮긴다", () => {
  const l = grouped();
  const copied = dropped(l, { code: "2", groupId: "A" }, { groupId: "B", before: "5" }, "copy");
  expect(groupsOf(copied)).toEqual([["4", "2"], ["2", "5"]]);
  expect(copied.symbols).toBe(l.symbols);
  const fromLoose = dropped(l, { code: "1", groupId: null }, toEnd("A"), "copy");
  expect(groupsOf(fromLoose)).toEqual([["4", "2", "1"], ["5"]]);
  expect(watchSections(fromLoose).at(-1)!.symbols).toEqual(["3", "6"]);
});

test("대상 그룹에 이미 같은 종목이 있으면 놓을 수 없고, 메뉴의 옮기기는 원래 소속만 뺀다", () => {
  const l = dropped(grouped(), { code: "2", groupId: "A" }, toEnd("B"), "copy");
  expect(refusal(l, { code: "2", groupId: "B" }, toEnd("A"))).toBe("already-in-group");
  expect(refusal(l, { code: "2", groupId: "B" }, { groupId: "A", before: "4" }, "copy")).toBe("already-in-group");
  expect(groupsOf(dropped(l, { code: "2", groupId: "B" }, toEnd("A"), "move-merging"))).toEqual([["4", "2"], ["5"]]);
  expect(refusal(l, { code: "2", groupId: "B" }, toEnd("A"), "move-merging")).toBeNull();
});

test("그룹 없음에 놓으면 원래 그룹에서 빼고, 다른 그룹에도 있으면 놓을 수 없다", () => {
  const l = grouped();
  const freed = dropped(l, { code: "4", groupId: "A" }, toEnd(null));
  expect(groupsOf(freed)).toEqual([["2"], ["5"]]);
  expect(watchSections(freed).at(-1)!.symbols).toEqual(["1", "3", "4", "6"]);
  expect(freed.symbols).toBe(l.symbols);
  expect(groupsOf(dropped(l, { code: "4", groupId: "A" }, { groupId: null, before: "1" }, "copy"))).toEqual([["2"], ["5"]]);
  const shared = dropped(l, { code: "2", groupId: "A" }, toEnd("B"), "copy");
  expect(refusal(shared, { code: "2", groupId: "A" }, toEnd(null))).toBe("in-other-group");
  expect(refusal(shared, { code: "2", groupId: "B" }, toEnd(null))).toBe("in-other-group");
});

test("같은 구역이나 없는 줄·없는 그룹으로는 놓을 수 없다", () => {
  const l = grouped();
  expect(refusal(l, { code: "2", groupId: "A" }, toEnd("A"))).toBe("same-group");
  expect(refusal(l, { code: "1", groupId: null }, toEnd(null))).toBe("same-group");
  expect(refusal(l, { code: "1", groupId: null }, toEnd("Z"))).toBe("missing");
  expect(refusal(l, { code: "9", groupId: null }, toEnd("A"))).toBe("missing");
  expect(refusal(l, { code: "5", groupId: "A" }, toEnd("B"))).toBe("missing");
});

test("목록을 복제하면 그룹도 복제하고 그룹 id는 새로 만든다", () => {
  let n = 0;
  const copy = duplicateWatchlist(grouped(), "L2", "기본 복사", () => `new-${++n}`);
  expect(copy).toEqual({ id: "L2", name: "기본 복사", symbols: grouped().symbols, groups: [{ id: "new-1", name: "반도체", symbols: ["4", "2"] }, { id: "new-2", name: "관찰", symbols: ["5"] }] });
});

test("새 그룹 이름은 비어 있는 가장 작은 번호이고, 그룹 이름은 목록 이름과 같은 규칙을 그 목록의 그룹끼리 적용한다", () => {
  expect(nextGroupName(flat)).toBe("그룹 1");
  expect(nextGroupName({ ...flat, groups: [{ id: "a", name: "그룹 1", symbols: [] }, { id: "b", name: "그룹 3", symbols: [] }] })).toBe("그룹 2");
  const l = grouped();
  expect(groupNameProblem(l, "  ", null)).toBe("이름을 입력하세요");
  expect(groupNameProblem(l, " 관찰 ", null)).toBe("같은 이름의 그룹이 있습니다");
  expect(groupNameProblem(l, "가".repeat(21), null)).toBe("이름은 20자까지입니다");
  expect(groupNameProblem(l, "관찰", "B")).toBeNull();
  expect(groupNameProblem(l, "기본", null)).toBeNull();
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

const lists = (...xs: [string, string[]][]) => xs.map(([id, symbols]): Watchlist => ({
  id,
  name: `이름 ${id}`,
  symbols,
  groups: [{ id: `g-${id}`, name: "기본", symbols: [...symbols] }],
}));

test("옮기기는 대상의 기본 그룹 끝에 붙이고 원래 목록에서 뺀다. 이미 있으면 빼기만 한다", () => {
  const moved = transferSymbol(lists(["A", ["1", "2"]], ["B", ["3"]]), "A", "B", { code: "1", groupId: "g-A" }, "move");
  expect(moved).toEqual(lists(["A", ["2"]], ["B", ["3", "1"]]));
  moved.forEach(assertGrouped);
  const dedup = transferSymbol(lists(["A", ["1", "2"]], ["B", ["1"]]), "A", "B", { code: "1", groupId: "g-A" }, "move");
  expect(dedup).toEqual(lists(["A", ["2"]], ["B", ["1"]]));
  dedup.forEach(assertGrouped);
});

test("다른 목록으로 옮기면 원래 목록의 그룹에서 빼고 대상의 지정 그룹 또는 첫 그룹에 붙는다", () => {
  const src: Watchlist = {
    id: "L",
    name: "기본",
    symbols: ["4", "2", "5"],
    groups: [{ id: "A", name: "반도체", symbols: ["4", "2"] }, { id: "B", name: "관찰", symbols: ["5"] }],
  };
  const target: Watchlist = {
    id: "T",
    name: "대상",
    symbols: ["7"],
    groups: [{ id: "C", name: "가", symbols: ["7"] }, { id: "D", name: "나", symbols: [] }],
  };
  const [source, after] = transferSymbol([src, target], "L", "T", { code: "2", groupId: "A" }, "move");
  expect(source!.groups[0]!.symbols).toEqual(["4"]);
  expect(source!.symbols).toEqual(["4", "5"]);
  expect(after).toEqual({ ...target, symbols: ["7", "2"], groups: [{ id: "C", name: "가", symbols: ["7", "2"] }, { id: "D", name: "나", symbols: [] }] });
  assertGrouped(source!);
  assertGrouped(after!);

  const [, targeted] = transferSymbol([src, target], "L", "T", { code: "2", groupId: "A" }, "copy", "D");
  expect(targeted!.groups).toEqual([{ id: "C", name: "가", symbols: ["7"] }, { id: "D", name: "나", symbols: ["2"] }]);
  assertGrouped(targeted!);
  const [kept] = transferSymbol([src, target], "L", "T", { code: "2", groupId: "A" }, "copy");
  expect(kept).toEqual(src);
});

test("복사는 원래 목록을 그대로 둔다. 이미 대상 그룹에 있거나 원래 목록에 없으면 바꾸지 않는다", () => {
  const copied = transferSymbol(lists(["A", ["1"]], ["B", []]), "A", "B", { code: "1", groupId: "g-A" }, "copy");
  expect(copied).toEqual(lists(["A", ["1"]], ["B", ["1"]]));
  copied.forEach(assertGrouped);
  const same = lists(["A", ["1"]], ["B", ["1"]]);
  expect(transferSymbol(same, "A", "B", { code: "1", groupId: "g-A" }, "copy")).toBe(same);
  expect(transferSymbol(same, "A", "B", { code: "9", groupId: "g-A" }, "move")).toBe(same);
  expect(transferSymbol(same, "A", "A", { code: "1", groupId: "g-A" }, "move")).toBe(same);
  expect(transferSymbol(same, "A", "B", { code: "1", groupId: "g-A" }, "copy", "missing")).toBe(same);
});

test("새 목록 이름은 비어 있는 가장 작은 번호다", () => {
  expect(nextListName([])).toBe("목록 1");
  expect(nextListName([{ id: "a", name: "목록 1", symbols: [], groups: [] }, { id: "b", name: "목록 3", symbols: [], groups: [] }])).toBe("목록 2");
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
  for (const name of [cut, listNameFrom(named(cut), long)]) expect(nameProblem([], name, null)).toBeNull();
});

test("이름은 앞뒤 공백을 지우고 비지 않으며 20자까지이며 다른 목록과 겹치지 않는다. 자기 이름은 그대로 둘 수 있다", () => {
  const two: Watchlist[] = [{ id: "a", name: "기본", symbols: [], groups: [] }, { id: "b", name: "반도체", symbols: [], groups: [] }];
  expect(nameProblem(two, "  ", null)).toBe("이름을 입력하세요");
  expect(nameProblem(two, " 기본 ", null)).toBe("같은 이름의 목록이 있습니다");
  expect(nameProblem(two, "가".repeat(21), null)).toBe("이름은 20자까지입니다");
  expect(nameProblem(two, "가".repeat(20), null)).toBeNull();
  expect(nameProblem(two, "반도체", "a")).toBe("같은 이름의 목록이 있습니다");
  expect(nameProblem(two, "반도체", "b")).toBeNull();
});


test("겹치는 그룹 행은 정렬·빼기·이동에서 서로 독립적이고 마지막 소속을 빼면 목록에서도 빠진다", () => {
  const original = grouped();
  const l = dropped(original, { code: "2", groupId: "A" }, toEnd("B"), "copy");
  expect(l.symbols).toBe(original.symbols);
  expect(refusal(l, { code: "2", groupId: "A" }, toEnd("B"), "copy")).toBe("already-in-group");
  expect(displayOrder(l)).toEqual(["4", "2", "5", "2", "1", "3", "6"]);
  const row = { code: "2", groupId: "B" };
  expect(rowKey(row)).not.toBe(rowKey({ ...row, groupId: "A" }));
  expect(rowExists(l, { ...row, groupId: null })).toBe(false);
  const moved = moveSymbol(l, row, 0);
  expect(moved.groups.map((g) => g.symbols)).toEqual([["4", "2"], ["2", "5"]]);
  const removed = removeRow(l, row);
  expect(removed.groups.map((g) => g.symbols)).toEqual([["4", "2"], ["5"]]);
  expect(removed.symbols).toBe(l.symbols);
  expect(removeRow(removed, row)).toBe(removed);
  expect(moveSymbol(removed, row, 0)).toBe(removed);
  const removedLast = removeRow(removed, { code: "2", groupId: "A" });
  expect(removedLast.symbols).not.toContain("2");
  expect(removedLast.groups.map((g) => g.symbols)).toEqual([["4"], ["5"]]);
  expect(removeSymbol(l, "2").groups.map((g) => g.symbols)).toEqual([["4"], ["5"]]);
  expect(deleteGroup(l, "A")).toMatchObject({ symbols: ["1", "2", "3", "5", "6"], groups: [{ id: "B", symbols: ["5", "2"] }] });
  expect(groupsOf(dropped(l, row, toEnd("A"), "move-merging"))).toEqual([["4", "2"], ["5"]]);
  expectInvariants(l);
});

test("다른 목록으로 행을 옮겨도 원래 목록의 다른 그룹 소속은 남는다", () => {
  const l = dropped(grouped(), { code: "2", groupId: "A" }, toEnd("B"), "copy");
  const target: Watchlist = createWatchlist("T", "대상", "tg");
  const after = transferSymbol([l, target], "L", "T", { code: "2", groupId: "A" }, "move");
  expect(after[0]).toMatchObject({ symbols: l.symbols, groups: [{ symbols: ["4"] }, { symbols: ["5", "2"] }] });
  expect(after[1]!.symbols).toEqual(["2"]);
  expect(after[1]!.groups[0]!.symbols).toEqual(["2"]);
  assertGrouped(after[1]!);
  const final = transferSymbol(after, "L", "T", { code: "2", groupId: "B" }, "move");
  expect(final[0]!.symbols).not.toContain("2");
  expect(final[1]!.symbols).toEqual(["2"]);
  assertGrouped(final[1]!);
});

const withGroups = (): Watchlist => ({ id: "L", name: "기본", symbols: ["1", "2"], groups: [{ id: "g", name: "반도체", symbols: ["1"] }, { id: "h", name: "2차전지", symbols: ["2"] }] });

test("넣을 곳이 null이면 첫 그룹(defaultPutGroup)에 넣고 이미 그 그룹에 있으면 바꾸지 않는다", () => {
  const added = putSymbol(withGroups(), "3", null);
  expect(added).toMatchObject({ outcome: "added", list: { symbols: ["1", "2", "3"], groups: [{ id: "g", symbols: ["1", "3"] }, { id: "h", symbols: ["2"] }] } });
  assertGrouped(added.list);
  const joined = putSymbol(withGroups(), "2", null);
  expect(joined).toMatchObject({ outcome: "joined", list: { symbols: ["1", "2"], groups: [{ id: "g", symbols: ["1", "2"] }, { id: "h", symbols: ["2"] }] } });
  assertGrouped(joined.list);
  const before = withGroups();
  expect(putSymbol(before, "1", null)).toEqual({ list: before, outcome: "already" });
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

  const defaultInsert = putSymbol({ id: "L", name: "기본", symbols: ["1", "2"], groups: [{ id: "g0", name: "기본", symbols: ["1", "2"] }] }, "3", null, "1");
  expect(defaultInsert.outcome).toBe("added");
  expect(defaultInsert.list.groups[0]!.symbols).toEqual(["3", "1", "2"]);
  assertGrouped(defaultInsert.list);

  expect(putSymbol(base, "1", "g", "3")).toEqual({ list: base, outcome: "already" });
});

test("addSymbolToNewGroup은 새 종목을 목록과 새 그룹에 함께 넣고 기존 그룹 소속도 유지한다", () => {
  const base = withGroups();
  const added = addSymbolToNewGroup(base, "3", "k", "새그룹");
  expect(added.symbols).toEqual(["1", "2", "3"]);
  expect(added.groups.map((g) => [g.id, g.symbols])).toEqual([["g", ["1"]], ["h", ["2"]], ["k", ["3"]]]);
  assertGrouped(added);

  const overlapped = addSymbolToNewGroup(base, "2", "k", "새그룹");
  expect(overlapped.symbols).toEqual(["1", "2"]);
  expect(overlapped.groups.map((g) => [g.id, g.symbols])).toEqual([["g", ["1"]], ["h", ["2"]], ["k", ["2"]]]);
  assertGrouped(overlapped);

  expect(addSymbolToNewGroup(base, "3", "g", "겹침")).toBe(base);
  expect(addSymbolToNewGroup(base, "3", "k", "반도체")).toBe(base);
});

test("groupLooseSymbols는 0그룹을 기본으로, 혼합 미분류를 맨 끝 기타로 정규화하고 표시 순서와 멱등성을 지킨다", () => {
  let seq = 0;
  const mk = () => `id-${++seq}`;

  const fromFlat = groupLooseSymbols({ id: "L1", name: "기본", symbols: ["005930", "000660"], groups: [] }, mk);
  expect(fromFlat.groups).toEqual([{ id: "id-1", name: "기본", symbols: ["005930", "000660"] }]);
  expect(displayOrder(fromFlat)).toEqual(["005930", "000660"]);
  assertGrouped(fromFlat);
  expect(groupLooseSymbols(fromFlat, mk)).toBe(fromFlat);

  const fromEmpty = groupLooseSymbols({ id: "L2", name: "빈", symbols: [], groups: [] }, mk);
  expect(fromEmpty.groups).toEqual([{ id: "id-2", name: "기본", symbols: [] }]);
  assertGrouped(fromEmpty);
  expect(groupLooseSymbols(fromEmpty, mk)).toBe(fromEmpty);

  const mixed = grouped();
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
  let l = createWatchlist("L", "기본", "g0");
  assertGrouped(l);
  expect(defaultPutGroup(l)).toBe("g0");
  l = putSymbol(l, "1", null).list;
  assertGrouped(l);
  l = putSymbols(l, ["2", "3", "1"], "g0").list;
  assertGrouped(l);
  l = createGroupWithSymbols(l, "g1", "반도체", ["2", "4"]).list;
  assertGrouped(l);
  expect(defaultPutGroup(l, "g1")).toBe("g1");
  expect(defaultPutGroup(l, "gone")).toBe("g0");
  l = renameGroup(l, "g1", "칩");
  assertGrouped(l);
  l = moveGroupBy(l, "g1", -1);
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
  const copy = duplicateWatchlist(l, "L2", "기본 복사", () => crypto.randomUUID());
  assertGrouped(copy);
});
