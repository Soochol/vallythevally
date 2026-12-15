import { beforeEach, expect, test } from "vitest";
import { useServerModeStore } from "../api/serverMode";
import { assertGrouped, DEFAULT_WATCHLISTS, FIRST_WATCH_GROUP_ID, FIRST_WATCHLIST_ID, MAX_WATCHLISTS } from "../lib/watchlist";
import { THEME_WATCH_PACKS } from "../lib/watchPacks";
import { useKeyPresenceStore } from "./keyPresence";
import { activeWatchlist, windowWatchlist, useWatchlistStore, type WatchlistRemoval } from "./watchlist";

function commit(undo: WatchlistRemoval) {
  const state = useWatchlistStore.getState();
  const lists = undo.restore(state.lists);
  if (lists) state.load(lists, state.revision + 1);
}

function setPublicKeys(count: number) {
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  const presence = useKeyPresenceStore.getState();
  presence.setEngine("off");
  presence.setEngine("ready");
  const listings = Array.from({ length: count }, (_, i) => ({
    id: `K${i}`.padEnd(43, "X"),
    broker: "kiwoom" as const,
    alias: `계좌${i + 1}`,
  }));
  presence.receiveKeys(listings);
  for (const item of listings) {
    presence.receiveEvent({ type: "key", key: item.id, view: { type: "ready" } });
    presence.setOwner(item.id, "owned");
  }
}

beforeEach(() => {
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useKeyPresenceStore.getState().setEngine("off");
  useWatchlistStore.getState().load(DEFAULT_WATCHLISTS);
});

test("마지막 목록은 지우지 않는다", () => {
  const before = useWatchlistStore.getState();
  before.removeList(FIRST_WATCHLIST_ID);
  expect(useWatchlistStore.getState().lists).toBe(before.lists);
  expect(useWatchlistStore.getState().revision).toBe(before.revision);
});

test("목록은 20개까지 만든다", () => {
  for (let i = 0; i < MAX_WATCHLISTS + 3; i++) useWatchlistStore.getState().create(`L${i}`, `목록 ${i}`);
  expect(useWatchlistStore.getState().lists).toHaveLength(MAX_WATCHLISTS);
});

test("종목 편집은 그 목록만 바꾸고 편집마다 revision이 는다", () => {
  const s = useWatchlistStore.getState();
  s.create("L2", "둘");
  const g2 = useWatchlistStore.getState().lists[1]!.groups[0]!.id;
  s.addAll("L2", ["005930"]);
  s.addAll("L2", ["000660"]);
  s.moveBy("L2", { code: "000660", groupId: g2 }, -1);
  s.addAll("L2", ["005930"]);
  const after = useWatchlistStore.getState();
  expect(after.lists.map((l) => l.groups[0]!.symbols)).toEqual([[], ["000660", "005930"]]);
  expect(after.revision - s.revision).toBe(4);
  after.lists.forEach(assertGrouped);
});

test("결과 전체를 한 번에 넣으면 revision은 한 번만 는다", () => {
  const s = useWatchlistStore.getState();
  s.create("L2", "둘");
  s.addAll("L2", ["000002"]);
  const codes = Array.from({ length: 3960 }, (_, i) => String(i).padStart(6, "0"));
  const before = useWatchlistStore.getState().revision;
  useWatchlistStore.getState().addAll("L2", codes);
  const after = useWatchlistStore.getState();
  expect(after.revision - before).toBe(1);
  expect(after.lists[1]!.symbols).toHaveLength(3960);
  expect(after.lists[1]!.symbols.slice(0, 3)).toEqual(["000002", "000000", "000001"]);
  useWatchlistStore.getState().addAll("L2", codes);
  expect(useWatchlistStore.getState().revision).toBe(after.revision);
});

test("가리키는 목록이 없으면 첫 목록을 본다", () => {
  const two = [...DEFAULT_WATCHLISTS, { id: "L2", name: "둘", symbols: [], groups: [] }];
  expect(activeWatchlist(two, "L2").id).toBe("L2");
  expect(activeWatchlist(two, "gone").id).toBe(FIRST_WATCHLIST_ID);
  expect(activeWatchlist(two, null).id).toBe(FIRST_WATCHLIST_ID);
});

test("복제는 이름을 겹치지 않게 만들고 종목 순서를 독립적으로 보존한다", () => {
  const s = useWatchlistStore.getState();
  s.addAll(FIRST_WATCHLIST_ID, ["000660", "005930"]);
  s.duplicate(FIRST_WATCHLIST_ID, "copy1");
  s.duplicate(FIRST_WATCHLIST_ID, "copy2");
  const copy1Group = useWatchlistStore.getState().lists[1]!.groups[0]!.id;
  s.move("copy1", { code: "005930", groupId: copy1Group }, 0);
  expect(useWatchlistStore.getState().lists).toMatchObject([
    { name: "기본", symbols: ["000660", "005930"], groups: [{ name: "기본", symbols: ["000660", "005930"] }] },
    { name: "기본 복사", symbols: ["000660", "005930"], groups: [{ name: "기본", symbols: ["005930", "000660"] }] },
    { name: "기본 복사 2", symbols: ["000660", "005930"], groups: [{ name: "기본", symbols: ["000660", "005930"] }] },
  ]);
});

test("빼기 되돌리기는 원래 순서를 한 번만 복원하고 없는 종목은 작업을 만들지 않는다", () => {
  const s = useWatchlistStore.getState();
  s.addAll(FIRST_WATCHLIST_ID, ["000660", "005930", "035420"]);
  expect(s.removeFromListWithUndo(FIRST_WATCHLIST_ID, "999999")).toBeNull();
  const undo = s.removeFromListWithUndo(FIRST_WATCHLIST_ID, "005930")!;
  expect(undo.available()).toBe(true);
  commit(undo);
  expect(useWatchlistStore.getState().lists[0]!.symbols).toEqual(["000660", "005930", "035420"]);
  expect(undo.available()).toBe(false);
  const revision = useWatchlistStore.getState().revision;
  commit(undo);
  expect(useWatchlistStore.getState().revision).toBe(revision);
});

test("다른 목록 편집과 서버 재적재 뒤 오래된 빼기 되돌리기는 실행되지 않는다", () => {
  const s = useWatchlistStore.getState();
  s.addAll(FIRST_WATCHLIST_ID, ["000660", "005930"]);
  const undo = s.removeFromListWithUndo(FIRST_WATCHLIST_ID, "005930")!;
  const notified = { count: 0 };
  const unsubscribe = undo.subscribe(() => notified.count++);
  s.create("next", "새 목록");
  expect(notified.count).toBeGreaterThan(0);
  expect(undo.available()).toBe(false);
  commit(undo);
  expect(useWatchlistStore.getState().lists[0]!.symbols).toEqual(["000660"]);
  const next = s.removeFromListWithUndo(FIRST_WATCHLIST_ID, "000660")!;
  s.load([{ id: FIRST_WATCHLIST_ID, name: "서버", symbols: ["035420"], groups: [] }]);
  commit(next);
  expect(next.available()).toBe(false);
  expect(useWatchlistStore.getState().lists[0]!.symbols).toEqual(["035420"]);
  unsubscribe();
});

test("바깥에서 복제한 목록을 유지하며 해당 종목만 원래 위치에 다시 넣는다", () => {
  const s = useWatchlistStore.getState();
  s.addAll(FIRST_WATCHLIST_ID, ["000660", "005930", "035420"]);
  const undo = s.removeFromListWithUndo(FIRST_WATCHLIST_ID, "005930")!;
  s.load([
    { id: FIRST_WATCHLIST_ID, name: "기본", symbols: ["000660", "035420"], groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660", "035420"] }] },
    { id: "copy", name: "기본 복사", symbols: ["000660", "035420"], groups: [{ id: "g-copy", name: "기본", symbols: ["000660", "035420"] }] },
  ]);
  expect(undo.available()).toBe(true);
  commit(undo);
  expect(useWatchlistStore.getState().lists).toEqual([
    { id: FIRST_WATCHLIST_ID, name: "기본", symbols: ["000660", "005930", "035420"], groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660", "005930", "035420"] }] },
    { id: "copy", name: "기본 복사", symbols: ["000660", "035420"], groups: [{ id: "g-copy", name: "기본", symbols: ["000660", "035420"] }] },
  ]);
});

test.each([
  { name: "목록 삭제", lists: [{ id: "other", name: "다른 목록", symbols: [], groups: [{ id: "g-other", name: "기본", symbols: [] }] }] },
  { name: "이름 변경", lists: [{ id: FIRST_WATCHLIST_ID, name: "새 이름", symbols: ["000660", "035420"], groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660", "035420"] }] }] },
  { name: "다른 종목 변경", lists: [{ id: FIRST_WATCHLIST_ID, name: "기본", symbols: ["035420", "000660"], groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["035420", "000660"] }] }] },
  { name: "종목 재추가", lists: [{ id: FIRST_WATCHLIST_ID, name: "기본", symbols: ["000660", "005930", "035420"], groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660", "005930", "035420"] }] }] },
])("바깥에서 $name 뒤 되돌리기는 비활성이며 눌러도 바뀌지 않는다", ({ lists }) => {
  const s = useWatchlistStore.getState();
  s.addAll(FIRST_WATCHLIST_ID, ["000660", "005930", "035420"]);
  const undo = s.removeFromListWithUndo(FIRST_WATCHLIST_ID, "005930")!;
  s.load(lists);
  expect(undo.available()).toBe(false);
  const before = useWatchlistStore.getState();
  commit(undo);
  expect(useWatchlistStore.getState()).toBe(before);
});

test("마지막 종목을 뺀 작업은 목록 끝에 한 번만 다시 넣는다", () => {
  const s = useWatchlistStore.getState();
  s.addAll(FIRST_WATCHLIST_ID, ["000660", "005930"]);
  const undo = s.removeFromListWithUndo(FIRST_WATCHLIST_ID, "005930")!;
  s.load([{ id: FIRST_WATCHLIST_ID, name: "기본", symbols: ["000660"], groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660"] }] }]);
  commit(undo);
  commit(undo);
  expect(useWatchlistStore.getState().lists[0]!.symbols).toEqual(["000660", "005930"]);
});

test("그룹 안 종목을 되돌리면 원래 그룹의 원래 자리로 돌아간다", () => {
  const s = useWatchlistStore.getState();
  s.addAll(FIRST_WATCHLIST_ID, ["000660", "005930", "035420", "051910"]);
  s.createGroup(FIRST_WATCHLIST_ID, "G", "반도체", ["051910", "005930", "000660"]);
  const undo = s.removeFromListWithUndo(FIRST_WATCHLIST_ID, "005930")!;
  expect(useWatchlistStore.getState().lists[0]!.groups[1]!.symbols).toEqual(["051910", "000660"]);
  commit(undo);
  expect(useWatchlistStore.getState().lists[0]).toMatchObject({
    symbols: ["000660", "005930", "035420", "051910"],
    groups: [
      { id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660", "005930", "035420", "051910"] },
      { id: "G", name: "반도체", symbols: ["051910", "005930", "000660"] },
    ],
  });
});

test("바깥에서 그룹이 바뀐 뒤 되돌리기는 비활성이며 눌러도 바뀌지 않는다", () => {
  const s = useWatchlistStore.getState();
  s.addAll(FIRST_WATCHLIST_ID, ["000660", "005930"]);
  s.createGroup(FIRST_WATCHLIST_ID, "G", "반도체", ["005930", "000660"]);
  const undo = s.removeFromListWithUndo(FIRST_WATCHLIST_ID, "005930")!;
  s.load([{ id: FIRST_WATCHLIST_ID, name: "기본", symbols: ["000660"], groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660"] }] }]);
  expect(undo.available()).toBe(false);
  const before = useWatchlistStore.getState();
  commit(undo);
  expect(useWatchlistStore.getState()).toBe(before);
});

test("그룹 편집은 목록 하나만 바꾸고 편집마다 revision이 늘며, 같은 그룹을 다시 load해도 그대로다", () => {
  const s = useWatchlistStore.getState();
  s.addAll(FIRST_WATCHLIST_ID, ["000660", "005930"]);
  const r0 = useWatchlistStore.getState().revision;
  s.createGroup(FIRST_WATCHLIST_ID, "G", "반도체");
  s.dropRow(FIRST_WATCHLIST_ID, { code: "005930", groupId: FIRST_WATCH_GROUP_ID }, { groupId: "G", before: null }, "move");
  s.renameGroup(FIRST_WATCHLIST_ID, "G", "칩");
  s.createGroup(FIRST_WATCHLIST_ID, "H", "관찰");
  s.moveGroupBy(FIRST_WATCHLIST_ID, "H", -1);
  expect(useWatchlistStore.getState().revision).toBe(r0 + 5);
  const grouped = useWatchlistStore.getState().lists[0]!;
  expect(grouped.groups.map((g) => [g.id, g.name, g.symbols])).toEqual([
    [FIRST_WATCH_GROUP_ID, "기본", ["000660"]],
    ["H", "관찰", []],
    ["G", "칩", ["005930"]],
  ]);
  s.load(structuredClone([grouped]));
  expect(useWatchlistStore.getState().lists[0]).toBe(grouped);
  s.deleteGroup(FIRST_WATCHLIST_ID, "H");
  s.deleteGroup(FIRST_WATCHLIST_ID, "G");
  expect(useWatchlistStore.getState().lists[0]).toMatchObject({
    symbols: ["000660"],
    groups: [{ id: FIRST_WATCH_GROUP_ID, name: "기본", symbols: ["000660"] }],
  });
  s.deleteGroup(FIRST_WATCHLIST_ID, FIRST_WATCH_GROUP_ID);
  expect(useWatchlistStore.getState().lists[0]!.groups).toHaveLength(1);
});

test("목록 복제는 그룹을 새 id로 복제한다", () => {
  const s = useWatchlistStore.getState();
  s.addAll(FIRST_WATCHLIST_ID, ["000660", "005930"]);
  s.createGroup(FIRST_WATCHLIST_ID, "G", "반도체", ["005930"]);
  s.duplicate(FIRST_WATCHLIST_ID, "copy");
  const copy = useWatchlistStore.getState().lists[1]!;
  expect(copy).toMatchObject({
    id: "copy",
    name: "기본 복사",
    symbols: ["000660", "005930"],
    groups: [{ name: "기본", symbols: ["000660", "005930"] }, { name: "반도체", symbols: ["005930"] }],
  });
  expect(copy.groups[0]!.id).not.toBe(FIRST_WATCH_GROUP_ID);
  expect(copy.groups[1]!.id).not.toBe("G");
});

test("새 그룹으로 행을 옮기면 한 번에 선택한 소속만 바꾸고 오래된 행은 무시한다", () => {
  const s = useWatchlistStore.getState();
  s.load([{
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["000660", "005930"],
    groups: [
      { id: "A", name: "첫째", symbols: ["000660", "005930"] },
      { id: "B", name: "둘째", symbols: ["005930"] },
    ],
  }]);
  const before = useWatchlistStore.getState();
  const updates: unknown[] = [];
  const unsubscribe = useWatchlistStore.subscribe((state) => updates.push(state.lists[0]));
  s.moveToNewGroup(FIRST_WATCHLIST_ID, { code: "005930", groupId: "A" }, "C", "셋째");
  unsubscribe();
  const after = useWatchlistStore.getState();
  expect(after.revision).toBe(before.revision + 1);
  expect(updates).toEqual([after.lists[0]]);
  expect(after.lists[0]).toMatchObject({ symbols: ["000660", "005930"], groups: [
    { id: "A", symbols: ["000660"] }, { id: "B", symbols: ["005930"] }, { id: "C", symbols: ["005930"] },
  ] });
  s.moveToNewGroup(FIRST_WATCHLIST_ID, { code: "005930", groupId: "A" }, "D", "넷째");
  expect(useWatchlistStore.getState()).toBe(after);
  s.moveToNewGroup(FIRST_WATCHLIST_ID, { code: "005930", groupId: "B" }, "C", "넷째");
  expect(useWatchlistStore.getState()).toBe(after);
});

test("그룹 행 빼기 되돌리기는 모든 그룹 순서와 공유 소속을 그대로 복원한다", () => {
  const s = useWatchlistStore.getState();
  s.load([{
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["000660", "005930"],
    groups: [
      { id: "A", name: "첫째", symbols: ["000660", "005930"] },
      { id: "B", name: "둘째", symbols: ["005930", "000660"] },
    ],
  }]);
  const before = structuredClone(useWatchlistStore.getState().lists);
  const undo = s.removeRowWithUndo(FIRST_WATCHLIST_ID, { code: "005930", groupId: "B" })!;
  expect(useWatchlistStore.getState().lists[0]!.groups.map((g) => g.symbols)).toEqual([["000660", "005930"], ["000660"]]);
  commit(undo);
  expect(useWatchlistStore.getState().lists).toEqual(before);
});

const seedGroups = () => useWatchlistStore.getState().load([{
  id: FIRST_WATCHLIST_ID,
  name: "기본",
  symbols: ["000660", "005930"],
  groups: [
    { id: "g", name: "반도체", symbols: ["000660"] },
    { id: "h", name: "기타", symbols: ["005930"] },
  ],
}]);

test("그룹으로 넣기는 한 번의 편집이고 새 종목의 되돌리기는 목록에서도 뺀다", () => {
  seedGroups();
  const s = useWatchlistStore.getState();
  const { outcome, undo } = s.put(FIRST_WATCHLIST_ID, "035420", "g");
  expect(outcome).toBe("added");
  const after = useWatchlistStore.getState();
  expect(after.revision - s.revision).toBe(1);
  expect(after.lists[0]).toEqual({
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["000660", "005930", "035420"],
    groups: [
      { id: "g", name: "반도체", symbols: ["000660", "035420"] },
      { id: "h", name: "기타", symbols: ["005930"] },
    ],
  });
  commit(undo!);
  expect(useWatchlistStore.getState().lists[0]).toEqual({
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["000660", "005930"],
    groups: [
      { id: "g", name: "반도체", symbols: ["000660"] },
      { id: "h", name: "기타", symbols: ["005930"] },
    ],
  });
});

test("이미 목록에 있던 종목의 되돌리기는 그 그룹에서만 뺀다", () => {
  seedGroups();
  const { outcome, undo } = useWatchlistStore.getState().put(FIRST_WATCHLIST_ID, "005930", "g");
  expect(outcome).toBe("joined");
  expect(useWatchlistStore.getState().lists[0]!.groups[0]!.symbols).toEqual(["000660", "005930"]);
  commit(undo!);
  expect(useWatchlistStore.getState().lists[0]).toEqual({
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["000660", "005930"],
    groups: [
      { id: "g", name: "반도체", symbols: ["000660"] },
      { id: "h", name: "기타", symbols: ["005930"] },
    ],
  });
});

test("이미 있거나 그룹이 지워졌으면 편집도 되돌리기도 만들지 않고, 그 뒤의 편집은 되돌리기를 막는다", () => {
  seedGroups();
  const s = useWatchlistStore.getState();
  expect(s.put(FIRST_WATCHLIST_ID, "000660", "g")).toEqual({ outcome: "already", undo: null, cap: null });
  expect(s.put(FIRST_WATCHLIST_ID, "035420", "gone")).toEqual({ outcome: "missing", undo: null, cap: null });
  expect(s.put("nope", "035420", "g")).toEqual({ outcome: "missing", undo: null, cap: null });
  expect(useWatchlistStore.getState().revision).toBe(s.revision);
  const { undo } = s.put(FIRST_WATCHLIST_ID, "035420", "g");
  s.addAll(FIRST_WATCHLIST_ID, ["000001"]);
  expect(undo!.available()).toBe(false);
});

test("창의 목록이 있으면 그 목록을, 없거나 지워졌으면 앱 전체 마지막 목록을 본다", () => {
  const lists = [...DEFAULT_WATCHLISTS, { id: "L2", name: "둘", symbols: [], groups: [] }, { id: "L3", name: "셋", symbols: [], groups: [] }];
  expect(windowWatchlist(lists, "L2", "L3").id).toBe("L2");
  expect(windowWatchlist(lists, null, "L3").id).toBe("L3");
  expect(windowWatchlist(lists, "gone", "L3").id).toBe("L3");
  expect(windowWatchlist(lists, "gone", "alsoGone").id).toBe(FIRST_WATCHLIST_ID);
});

test("여러 종목을 그룹에 한 번에 넣으면 중복은 건너뛰고 목록에 없던 종목도 함께 넣으며 되돌릴 수 있다", () => {
  seedGroups();
  const s = useWatchlistStore.getState();
  const r0 = s.revision;
  const { added, undo } = s.putAll(FIRST_WATCHLIST_ID, ["000660", "005930", "035420"], "g");
  expect(added).toBe(2);
  expect(useWatchlistStore.getState().revision).toBe(r0 + 1);
  expect(useWatchlistStore.getState().lists[0]).toEqual({
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["000660", "005930", "035420"],
    groups: [
      { id: "g", name: "반도체", symbols: ["000660", "005930", "035420"] },
      { id: "h", name: "기타", symbols: ["005930"] },
    ],
  });
  expect(useWatchlistStore.getState().putAll(FIRST_WATCHLIST_ID, ["000660", "035420"], "g")).toEqual({ added: 0, blocked: 0, cap: null, undo: null });
  commit(undo!);
  expect(useWatchlistStore.getState().lists[0]).toEqual({
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["000660", "005930"],
    groups: [
      { id: "g", name: "반도체", symbols: ["000660"] },
      { id: "h", name: "기타", symbols: ["005930"] },
    ],
  });
});

test("새 그룹을 만들며 목록에 없던 종목까지 한 번에 넣고 되돌리면 모두 원상 복구한다", () => {
  seedGroups();
  const s = useWatchlistStore.getState();
  const r0 = s.revision;
  const { created, undo } = s.createGroupWithSymbols(FIRST_WATCHLIST_ID, "ai", "AI", ["000660", "035420", "035420"]);
  expect(created).toBe(true);
  expect(useWatchlistStore.getState().revision).toBe(r0 + 1);
  expect(useWatchlistStore.getState().lists[0]).toEqual({
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["000660", "005930", "035420"],
    groups: [
      { id: "g", name: "반도체", symbols: ["000660"] },
      { id: "h", name: "기타", symbols: ["005930"] },
      { id: "ai", name: "AI", symbols: ["000660", "035420"] },
    ],
  });
  expect(useWatchlistStore.getState().createGroupWithSymbols(FIRST_WATCHLIST_ID, "dup", "AI", ["005930"])).toEqual({ created: false, added: 0, blocked: 0, cap: null, undo: null });
  commit(undo!);
  expect(useWatchlistStore.getState().lists[0]).toEqual({
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["000660", "005930"],
    groups: [
      { id: "g", name: "반도체", symbols: ["000660"] },
      { id: "h", name: "기타", symbols: ["005930"] },
    ],
  });
});

test("before를 넘긴 put은 지정 위치 앞에 넣고 되돌리기가 원래 목록을 복원한다", () => {
  seedGroups();
  const s = useWatchlistStore.getState();
  const { outcome, undo } = s.put(FIRST_WATCHLIST_ID, "035420", "g", "000660");
  expect(outcome).toBe("added");
  expect(useWatchlistStore.getState().lists[0]!.groups[0]!.symbols).toEqual(["035420", "000660"]);
  commit(undo!);
  expect(useWatchlistStore.getState().lists[0]!.groups[0]!.symbols).toEqual(["000660"]);
  expect(useWatchlistStore.getState().lists[0]!.symbols).toEqual(["000660", "005930"]);
});

test("addToNewGroup은 한 번의 편집으로 종목을 목록과 새 그룹에 넣고 기존 소속을 유지한다", () => {
  seedGroups();
  const before = useWatchlistStore.getState();
  before.addToNewGroup(FIRST_WATCHLIST_ID, "035420", "g2", "새그룹");
  const afterNew = useWatchlistStore.getState();
  expect(afterNew.revision).toBe(before.revision + 1);
  expect(afterNew.lists[0]).toMatchObject({
    symbols: ["000660", "005930", "035420"],
    groups: [{ id: "g", symbols: ["000660"] }, { id: "h", symbols: ["005930"] }, { id: "g2", name: "새그룹", symbols: ["035420"] }],
  });

  afterNew.addToNewGroup(FIRST_WATCHLIST_ID, "000660", "g3", "겹침그룹");
  const afterOverlap = useWatchlistStore.getState();
  expect(afterOverlap.revision).toBe(afterNew.revision + 1);
  expect(afterOverlap.lists[0]).toMatchObject({
    symbols: ["000660", "005930", "035420"],
    groups: [
      { id: "g", symbols: ["000660"] },
      { id: "h", symbols: ["005930"] },
      { id: "g2", symbols: ["035420"] },
      { id: "g3", name: "겹침그룹", symbols: ["000660"] },
    ],
  });
});

test("deleteGroupWithUndo와 applyWatchPack은 불변식을 지키며 되돌릴 수 있다", () => {
  seedGroups();
  const s = useWatchlistStore.getState();
  const undoMove = s.deleteGroupWithUndo(FIRST_WATCHLIST_ID, "g", { moveTo: "h" })!;
  expect(useWatchlistStore.getState().lists[0]).toEqual({
    id: FIRST_WATCHLIST_ID,
    name: "기본",
    symbols: ["000660", "005930"],
    groups: [{ id: "h", name: "기타", symbols: ["005930", "000660"] }],
  });
  expect(s.deleteGroupWithUndo(FIRST_WATCHLIST_ID, "h")).toBeNull();
  commit(undoMove);
  expect(useWatchlistStore.getState().lists[0]!.groups).toHaveLength(2);

  s.load(DEFAULT_WATCHLISTS);
  const semi = THEME_WATCH_PACKS[0]!;
  const applied = s.applyWatchPack(FIRST_WATCHLIST_ID, semi, "new-id");
  expect(applied.changed).toBe(true);
  expect(applied.groupId).toBe(FIRST_WATCH_GROUP_ID);
  expect(useWatchlistStore.getState().lists[0]).toMatchObject({
    symbols: [...semi.codes],
    groups: [{ id: FIRST_WATCH_GROUP_ID, name: semi.name, symbols: [...semi.codes] }],
  });
  assertGrouped(useWatchlistStore.getState().lists[0]!);
  commit(applied.undo!);
  expect(useWatchlistStore.getState().lists[0]).toEqual(DEFAULT_WATCHLISTS[0]);
});

test("미분류 종목이 있는 문서를 반복해 load해도 '기타' 그룹 ID가 바뀌지 않는다", () => {
  const raw = [{ id: "L-loose", name: "옛 문서", symbols: ["005930", "000660"], groups: [{ id: "G-main", name: "기본", symbols: ["005930"] }] }];
  const s = useWatchlistStore.getState();
  s.load(raw, 100);
  const first = useWatchlistStore.getState().lists.find((l) => l.id === "L-loose")!;
  expect(first.groups.map((g) => g.name)).toEqual(["기본", "기타"]);
  const looseId = first.groups[1]!.id;

  s.load(raw, 101);
  const second = useWatchlistStore.getState().lists.find((l) => l.id === "L-loose")!;
  expect(second.groups[1]!.id).toBe(looseId);
  expect(second).toBe(first);
});

test("공개 모드 키 사용자는 사용 가능 키당 198종목 상한을 적용하고 키가 줄어도 기존 종목을 지우지 않는다", () => {
  const codes250 = Array.from({ length: 250 }, (_, i) => String(i + 1).padStart(6, "0"));
  const s = useWatchlistStore.getState();

  setPublicKeys(1);
  const cappedAdd = s.addAll(FIRST_WATCHLIST_ID, codes250);
  expect(cappedAdd).toEqual({ added: 198, blocked: 52, cap: 198 });
  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(198);

  setPublicKeys(2);
  const growAdd = s.addAll(FIRST_WATCHLIST_ID, codes250);
  expect(growAdd).toEqual({ added: 52, blocked: 0, cap: 396 });
  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(250);

  s.createGroup(FIRST_WATCHLIST_ID, "g2", "보조");
  setPublicKeys(1);
  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(250);

  s.load(structuredClone(useWatchlistStore.getState().lists), 200);
  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(250);

  expect(s.put(FIRST_WATCHLIST_ID, "999999", FIRST_WATCH_GROUP_ID)).toEqual({ outcome: "limit", undo: null, cap: 198 });
  expect(s.addToNewGroup(FIRST_WATCHLIST_ID, "999999", "g3", "새그룹")).toEqual({ added: false, blocked: true, cap: 198 });
  expect(s.createGroupWithSymbols(FIRST_WATCHLIST_ID, "g3", "새그룹", ["999999"])).toEqual({
    created: false,
    added: 0,
    blocked: 1,
    cap: 198,
    undo: null,
  });
  expect(s.duplicate(FIRST_WATCHLIST_ID, "copy-blocked")).toEqual({ blocked: true, cap: 198 });
  expect(useWatchlistStore.getState().lists).toHaveLength(1);

  const joined = s.put(FIRST_WATCHLIST_ID, "000001", "g2");
  expect(joined.outcome).toBe("joined");
  expect(joined.cap).toBe(198);
  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(250);
  expect(useWatchlistStore.getState().lists[0]!.groups[1]!.symbols).toEqual(["000001"]);

  s.create("L2", "대상");
  s.addAll("L2", codes250.slice(0, 198));
  expect(s.transfer(FIRST_WATCHLIST_ID, "L2", { code: "000250", groupId: FIRST_WATCH_GROUP_ID }, "move")).toEqual({
    blocked: true,
    cap: 198,
  });
  expect(useWatchlistStore.getState().lists[0]!.symbols).toContain("000250");
  expect(useWatchlistStore.getState().lists[1]!.symbols).toHaveLength(198);

  for (const code of codes250.slice(197)) s.remove(FIRST_WATCHLIST_ID, code);
  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(197);
  const afterTrim = s.put(FIRST_WATCHLIST_ID, "999999", FIRST_WATCH_GROUP_ID);
  expect(afterTrim.outcome).toBe("added");
  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(198);
});

test("키 없는 공개 모드와 로컬 모드는 198 상한이 없다", () => {
  const codes250 = Array.from({ length: 250 }, (_, i) => String(i + 1).padStart(6, "0"));
  setPublicKeys(0);
  expect(useWatchlistStore.getState().addAll(FIRST_WATCHLIST_ID, codes250)).toEqual({ added: 250, blocked: 0, cap: null });
  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(250);

  useWatchlistStore.getState().load(DEFAULT_WATCHLISTS);
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  expect(useWatchlistStore.getState().addAll(FIRST_WATCHLIST_ID, codes250)).toEqual({ added: 250, blocked: 0, cap: null });
  expect(useWatchlistStore.getState().lists[0]!.symbols).toHaveLength(250);
});
