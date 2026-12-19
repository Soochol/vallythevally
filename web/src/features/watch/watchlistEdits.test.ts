import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Watchlist } from "../../api/generated/Watchlist";
import type { Watchlists } from "../../api/generated/Watchlists";
import { sendJson } from "../../api/http";
import { useServerModeStore } from "../../api/serverMode";
import type { WindowId } from "../../layout/kinds";
import type { WatchGrid } from "../../layout/windows/watchGrid";
import { MAX_WATCHLIST_NAME, MAX_WATCHLISTS } from "../../lib/watchlist";
import { THEME_WATCH_PACKS } from "../../lib/watchPacks";
import { startAutosave, type Autosave } from "../../persist/autosave";
import { createLayoutReceipt } from "../../persist/layoutReceipt";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { type ToastUndo, useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { WATCH_SYMBOLS_PER_KEY, watchlistCapToast } from "../../vault-client/directFeedCopy";
import {
  applyWatchPackToList,
  createWatchlistInCell,
  deleteWatchlist,
  dropWatchRow,
  moveMemoToList,
  putSymbolInNewWatchlist,
  putWatchSymbol,
  putWatchSymbolAtPutTarget,
  removeSymbolFromAllWatchlists,
  removeSymbolFromWatchlist,
  removeWatchRow,
  sendWatchRowToList,
  sendWatchRowToNewList,
  stepMemo,
  toggleWatchList,
} from "./watchlistEdits";

let autosave: Autosave | null = null;
let server: Watchlists;
let reads: number[];
let writes: Watchlists[];
let onRead: (() => void) | null;
let onWrite: (() => void) | null;
let putFailure: boolean;

const TWO_PLACES: Watchlist = {
  id: "L",
  name: "첫째",
  symbols: ["A", "X", "B"],
  groups: [
    { id: "G", name: "반도체", symbols: ["A", "X"] },
    { id: "H", name: "기타", symbols: ["X", "B"] },
  ],
};

const SECOND: Watchlist = { id: "L2", name: "둘째", symbols: ["C"], groups: [{ id: "K", name: "", symbols: ["C"] }] };

function seed(lists: readonly Watchlist[], revision = 100) {
  autosave?.stop();
  server = { revision, lists: structuredClone([...lists]) };
  useWatchlistStore.getState().load(structuredClone(server.lists), server.revision);
  usePersistStore.getState().setSave("watchlist", { kind: "idle" });
  autosave = startAutosave({
    put: (path, body, opts) => sendJson("PUT", path, body, opts),
    toast: (text) => useSelectionStore.getState().showToast(text),
    revisions: { layout: 0, ui: 0, watchlist: server.revision },
    receipt: createLayoutReceipt(),
  });
}

function watchWindows(grids: readonly WatchGrid[]): WindowId[] {
  const layout = useLayoutStore.getState();
  layout.load(DEFAULT_LAYOUT);
  const existing = useLayoutStore.getState().layout.windows.filter((w) => w.kind === "watchlist").map((w) => w.id);
  const ids = [...existing];
  while (ids.length < grids.length) ids.push(layout.openWindow("watchlist")!);
  grids.forEach((grid, index) => layout.setWindowWatchGrid(ids[index]!, grid));
  return ids.slice(0, grids.length);
}

function slotsOf(id: WindowId): readonly (string | null)[] | undefined {
  const window = useLayoutStore.getState().layout.windows.find((w) => w.id === id);
  return window?.kind === "watchlist" ? window.grid?.slots : undefined;
}

const toastText = () => useSelectionStore.getState().toast?.text;

function toastUndo(): ToastUndo {
  const undo = useSelectionStore.getState().toast?.undo;
  if (undo === undefined) throw new Error("되돌리기가 없는 알림입니다");
  return undo;
}

const saved = () => vi.advanceTimersByTimeAsync(0);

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
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal("window", new EventTarget());
  reads = []; writes = []; onRead = null; onWrite = null; putFailure = false;
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (_url, init) => {
    if (init?.method === "PUT") {
      if (typeof init.body !== "string") throw new Error("Missing request body");
      const body: Watchlists = JSON.parse(init.body);
      writes.push(body);
      onWrite?.();
      if (putFailure) return Response.json({ error: { code: "internal", message: "실패" } }, { status: 500 });
      if (body.revision <= server.revision) return Response.json({ error: { code: "stale_revision", message: "경쟁 저장" } }, { status: 409 });
      server = structuredClone(body);
      return Response.json(server);
    }
    const snapshot = structuredClone(server);
    reads.push(snapshot.revision);
    onRead?.();
    return Response.json(snapshot);
  }));
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
  useKeyPresenceStore.getState().setEngine("off");
  useSelectionStore.setState({ putTarget: null, toast: null, toasts: [] });
  seed([{ id: "L", name: "기본", symbols: ["A", "X", "B"], groups: [{ id: "gL", name: "기본", symbols: ["A", "X", "B"] }] }]);
});

afterEach(() => {
  autosave?.stop();
  autosave = null;
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("행 빼기는 남은 자리를 알리고 되돌리기 한 번으로 서버에도 원래 자리로 돌아간다", async () => {
  seed([TWO_PLACES]);
  expect(removeWatchRow(TWO_PLACES, { code: "X", groupId: "G" }, "엑스")).toBe(true);
  expect(toastText()).toBe("반도체에서 뺐습니다: 엑스");
  await saved();
  expect(server.lists[0]!.groups.map((g) => g.symbols)).toEqual([["A"], ["X", "B"]]);
  toastUndo().run();
  await vi.waitFor(() => expect(server.lists).toEqual([TWO_PLACES]));
  expect(useWatchlistStore.getState().lists).toEqual([TWO_PLACES]);

  expect(removeWatchRow(TWO_PLACES, { code: "X", groupId: "H" }, "엑스", true)).toBe(true);
  expect(toastText()).toBe("관심종목에서 뺐습니다: 엑스");
  await saved();
  expect(server.lists[0]!.symbols).toEqual(["A", "B"]);
  toastUndo().run();
  await vi.waitFor(() => expect(server.lists).toEqual([TWO_PLACES]));
});

test("한 자리에만 있던 행을 빼면 관심종목에서 뺐다고 알린다", () => {
  seed([TWO_PLACES]);
  removeWatchRow(TWO_PLACES, { code: "A", groupId: "G" }, "에이");
  expect(toastText()).toBe("관심종목에서 뺐습니다: 에이");
});

test("목록 안에서 다른 메모로 끈 행은 옮긴 곳을 알리고 되돌리면 돌아온다", async () => {
  seed([TWO_PLACES]);
  expect(dropWatchRow("L", { code: "A", groupId: "G" }, "L", { groupId: "H", before: null }, "move", "에이")).toBe(true);
  expect(toastText()).toBe("옮겼습니다: 에이 → 기타");
  await saved();
  expect(server.lists[0]!.groups.map((g) => g.symbols)).toEqual([["X"], ["X", "B", "A"]]);
  toastUndo().run();
  await vi.waitFor(() => expect(server.lists).toEqual([TWO_PLACES]));

  expect(dropWatchRow("L", { code: "A", groupId: "G" }, "L", { groupId: "H", before: "B" }, "copy", "에이")).toBe(true);
  expect(toastText()).toBe("복사했습니다: 에이 → 기타");
  expect(useWatchlistStore.getState().lists[0]!.groups.map((g) => g.symbols)).toEqual([["A", "X"], ["X", "A", "B"]]);

  useSelectionStore.setState({ toast: null, toasts: [] });
  expect(dropWatchRow("L", { code: "X", groupId: "G" }, "L", { groupId: "H", before: null }, "move", "엑스")).toBe(false);
  expect(useSelectionStore.getState().toast).toBeNull();
});

test("다른 목록으로 끈 행은 복사하거나 옮기고 되돌리기 한 번으로 두 목록이 함께 돌아온다", async () => {
  seed([TWO_PLACES, SECOND]);
  expect(dropWatchRow("L", { code: "A", groupId: "G" }, "L2", { groupId: "K", before: null }, "copy", "에이")).toBe(true);
  expect(toastText()).toBe("에이 · 둘째에 넣었습니다");
  await saved();
  expect(server.lists.map((l) => l.symbols)).toEqual([["A", "X", "B"], ["C", "A"]]);
  toastUndo().run();
  await vi.waitFor(() => expect(server.lists).toEqual([TWO_PLACES, SECOND]));

  expect(dropWatchRow("L", { code: "A", groupId: "G" }, "L2", { groupId: "K", before: "C" }, "move", "에이")).toBe(true);
  expect(toastText()).toBe("에이 · 둘째로 옮겼습니다");
  await saved();
  expect(server.lists.map((l) => l.groups.map((g) => g.symbols))).toEqual([[["X"], ["X", "B"]], [["A", "C"]]]);
  toastUndo().run();
  await vi.waitFor(() => expect(server.lists).toEqual([TWO_PLACES, SECOND]));

  expect(dropWatchRow("L2", { code: "C", groupId: "K" }, "L2", { groupId: "K", before: null }, "copy", "씨")).toBe(false);
  seed([TWO_PLACES, { ...SECOND, symbols: ["C", "A"], groups: [{ id: "K", name: "", symbols: ["C", "A"] }] }]);
  expect(dropWatchRow("L", { code: "A", groupId: "G" }, "L2", { groupId: "K", before: null }, "copy", "에이")).toBe(false);
  expect(toastText()).toBe("이미 둘째에 있습니다");
});

test("다른 목록으로 보내기는 옮기기·복사를 첫 묶음에 반영하고 되돌리기 한 번으로 두 목록이 돌아온다", async () => {
  const multiGroupTarget: Watchlist = {
    id: "L2",
    name: "스윙",
    symbols: ["C", "D"],
    groups: [
      { id: "K1", name: "첫째묶음", symbols: ["C"] },
      { id: "K2", name: "둘째묶음", symbols: ["D"] },
    ],
  };
  seed([TWO_PLACES, multiGroupTarget]);

  expect(sendWatchRowToList("L", { code: "A", groupId: "G" }, "L2", "move", "에이")).toBe(true);
  expect(toastText()).toBe("에이 · 스윙으로 옮겼습니다");
  await saved();
  expect(server.lists[0]!.groups.map((g) => g.symbols)).toEqual([["X"], ["X", "B"]]);
  expect(server.lists[1]!.groups.map((g) => g.symbols)).toEqual([["C", "A"], ["D"]]);
  toastUndo().run();
  await vi.waitFor(() => expect(server.lists).toEqual([TWO_PLACES, multiGroupTarget]));

  expect(sendWatchRowToList("L", { code: "A", groupId: "G" }, "L2", "copy", "에이")).toBe(true);
  expect(toastText()).toBe("에이 · 스윙에 넣었습니다");
  await saved();
  expect(server.lists[0]!.groups.map((g) => g.symbols)).toEqual([["A", "X"], ["X", "B"]]);
  expect(server.lists[1]!.groups.map((g) => g.symbols)).toEqual([["C", "A"], ["D"]]);
  toastUndo().run();
  await vi.waitFor(() => expect(server.lists).toEqual([TWO_PLACES, multiGroupTarget]));

  expect(sendWatchRowToList("L", { code: "X", groupId: "G" }, "L2", "move", "엑스")).toBe(true);
  await saved();
  expect(server.lists[0]!.groups.map((g) => g.symbols)).toEqual([["A"], ["X", "B"]]);
  expect(server.lists[0]!.symbols).toEqual(["A", "X", "B"]);
  expect(server.lists[1]!.groups.map((g) => g.symbols)).toEqual([["C", "X"], ["D"]]);

  expect(sendWatchRowToList("L", { code: "A", groupId: "G" }, "L", "move", "에이")).toBe(false);
  expect(sendWatchRowToList("L", { code: "A", groupId: "G" }, "missing", "move", "에이")).toBe(false);
  expect(sendWatchRowToList("L", { code: "NOPE", groupId: "G" }, "L2", "copy", "없음")).toBe(false);
});

test("대상 목록의 다른 묶음에 이미 있는 종목은 복사하면 거절하고 옮기면 대상 목록은 그대로 둔 채 현재 행만 뺀다", async () => {
  const targetWithXInSecondGroup: Watchlist = {
    id: "L2",
    name: "둘째",
    symbols: ["C", "X"],
    groups: [
      { id: "K1", name: "첫째묶음", symbols: ["C"] },
      { id: "K2", name: "둘째묶음", symbols: ["X"] },
    ],
  };
  seed([TWO_PLACES, targetWithXInSecondGroup]);

  expect(sendWatchRowToList("L", { code: "X", groupId: "G" }, "L2", "copy", "엑스")).toBe(false);
  expect(toastText()).toBe("이미 둘째에 있습니다");
  expect(useWatchlistStore.getState().lists).toEqual([TWO_PLACES, targetWithXInSecondGroup]);

  expect(sendWatchRowToList("L", { code: "X", groupId: "G" }, "L2", "move", "엑스")).toBe(true);
  expect(toastText()).toBe("엑스 · 둘째로 옮겼습니다");
  await saved();
  expect(server.lists[1]).toEqual(targetWithXInSecondGroup);
  expect(server.lists[0]!.groups.map((g) => g.symbols)).toEqual([["A"], ["X", "B"]]);
  expect(server.lists[0]!.symbols).toEqual(["A", "X", "B"]);
  toastUndo().run();
  await vi.waitFor(() => expect(server.lists).toEqual([TWO_PLACES, targetWithXInSecondGroup]));
});

test("새 목록 만들고 보내기는 옮기기·복사를 한 번에 되돌리고 이름·개수 규칙을 지키며 키 한도에 걸리지 않는다", async () => {
  seed([TWO_PLACES]);

  expect(sendWatchRowToNewList("L", { code: "X", groupId: "G" }, " 반도체2 ", "move", "엑스")).toBe(true);
  expect(toastText()).toBe("엑스 · 반도체2로 옮겼습니다");
  await saved();
  expect(server.lists).toHaveLength(2);
  expect(server.lists[0]!.groups.map((g) => g.symbols)).toEqual([["A"], ["X", "B"]]);
  expect(server.lists[1]).toMatchObject({ name: "반도체2", symbols: ["X"] });
  expect(server.lists[1]!.groups[0]!.symbols).toEqual(["X"]);
  toastUndo().run();
  await vi.waitFor(() => expect(server.lists).toEqual([TWO_PLACES]));

  expect(sendWatchRowToNewList("L", { code: "A", groupId: "G" }, "스윙", "copy", "에이")).toBe(true);
  expect(toastText()).toBe("에이 · 스윙에 넣었습니다");
  await saved();
  expect(server.lists[0]).toEqual(TWO_PLACES);
  expect(server.lists[1]).toMatchObject({ name: "스윙", symbols: ["A"] });
  toastUndo().run();
  await vi.waitFor(() => expect(server.lists).toEqual([TWO_PLACES]));

  expect(sendWatchRowToNewList("L", { code: "A", groupId: "G" }, "", "move", "에이")).toBe(false);
  expect(sendWatchRowToNewList("L", { code: "A", groupId: "G" }, "첫째", "move", "에이")).toBe(false);
  expect(sendWatchRowToNewList("L", { code: "A", groupId: "G" }, "가".repeat(MAX_WATCHLIST_NAME + 1), "move", "에이")).toBe(false);

  const maxLists: Watchlist[] = Array.from({ length: MAX_WATCHLISTS }, (_, i) => ({
    id: `L${i}`,
    name: `목록${i}`,
    symbols: i === 0 ? ["A"] : [],
    groups: [{ id: `G${i}`, name: "", symbols: i === 0 ? ["A"] : [] }],
  }));
  seed(maxLists);
  expect(sendWatchRowToNewList("L0", { code: "A", groupId: "G0" }, "초과", "move", "에이")).toBe(false);

  enableSingleDirectKey();
  const full = Array.from({ length: WATCH_SYMBOLS_PER_KEY }, (_, i) => String(100000 + i));
  seed([{ id: "L", name: "기본", symbols: full, groups: [{ id: "g1", name: "", symbols: full }] }], 1);
  expect(sendWatchRowToNewList("L", { code: full[0]!, groupId: "g1" }, "복사본", "copy", "첫종목")).toBe(true);
  expect(useWatchlistStore.getState().lists.at(-1)).toMatchObject({ name: "복사본", symbols: [full[0]] });
  expect(sendWatchRowToNewList("L", { code: full[1]!, groupId: "g1" }, "이동본", "move", "둘종목")).toBe(true);
  expect(useWatchlistStore.getState().lists[0]!.symbols).not.toContain(full[1]);
  expect(useWatchlistStore.getState().lists.at(-1)).toMatchObject({ name: "이동본", symbols: [full[1]] });
});

test("메모 옮기기는 목록 안에서도 다른 목록으로도 되돌리기 한 번으로 돌아온다", async () => {
  seed([TWO_PLACES, SECOND]);
  expect(stepMemo(TWO_PLACES, TWO_PLACES.groups[1]!, -1)).toBe(true);
  expect(toastText()).toBe("메모를 옮겼습니다");
  await saved();
  expect(server.lists[0]!.groups.map((g) => [g.name, g.symbols])).toEqual([["반도체", ["A"]], ["기타", ["X", "B"]]]);
  toastUndo().run();
  await vi.waitFor(() => expect(server.lists).toEqual([TWO_PLACES, SECOND]));

  expect(moveMemoToList("L", "H", "L2", null)).toBe(true);
  expect(toastText()).toBe("'기타' · 둘째로 옮겼습니다");
  await saved();
  expect(server.lists[1]!.groups.map((g) => g.id)).toEqual(["K", "H"]);
  expect(server.lists[0]!.groups.map((g) => g.id)).toEqual(["G"]);
  toastUndo().run();
  await vi.waitFor(() => expect(server.lists).toEqual([TWO_PLACES, SECOND]));
});

test("키 사용자 한도에 차면 모든 넣기가 같은 한도 알림을 보이고 목록을 바꾸지 않는다", () => {
  enableSingleDirectKey();
  const full = Array.from({ length: WATCH_SYMBOLS_PER_KEY }, (_, i) => String(100000 + i));
  seed([{ id: "L", name: "기본", symbols: full, groups: [{ id: "g1", name: "", symbols: full }, { id: "g2", name: "보조", symbols: [] }] }], 1);
  const before = useWatchlistStore.getState().lists;
  const cap = watchlistCapToast(WATCH_SYMBOLS_PER_KEY);
  const refusals: (() => void)[] = [
    () => expect(putWatchSymbol(before[0]!, { code: "999999", name: "새종목" }, "g1")).toBe("limit"),
    () => expect(putWatchSymbolAtPutTarget({ code: "999999", name: "새종목" })).toBe("limit"),
    () => toggleWatchList("L", { code: "999999", name: "새종목" }),
    () => applyWatchPackToList("L", THEME_WATCH_PACKS[0]!),
    () => expect(putSymbolInNewWatchlist("새 목록", { code: "999999", name: "새종목" })).toBe(false),
  ];
  for (const refuse of refusals) {
    useSelectionStore.setState({ toast: null, toasts: [] });
    refuse();
    expect(toastText()).toBe(cap);
    expect(useWatchlistStore.getState().lists).toBe(before);
  }
  expect(putWatchSymbol(before[0]!, { code: full[0]!, name: "있던종목" }, "g2")).toBe("joined");
});

test("히트맵 빠른 넣기는 넣을 곳 목록의 첫 묶음에 넣고 데스크톱과 같은 문구와 되돌리기를 보인다", async () => {
  seed([
    { id: "L", name: "기본", symbols: [], groups: [{ id: "g1", name: "반도체", symbols: [] }, { id: "g2", name: "2차전지", symbols: [] }] },
    { id: "L2", name: "스윙", symbols: [], groups: [{ id: "g3", name: "주도주", symbols: [] }, { id: "g4", name: "후보", symbols: [] }] },
  ], 1);
  expect(putWatchSymbolAtPutTarget({ code: "005930", name: "삼성전자" })).toBe("added");
  expect(useWatchlistStore.getState().lists[0]!.groups.map((g) => g.symbols)).toEqual([["005930"], []]);
  expect(toastText()).toBe("삼성전자 · 반도체에 넣었습니다");
  await saved();
  toastUndo().run();
  await vi.waitFor(() => expect(server.lists[0]!.symbols).toEqual([]));

  useSelectionStore.setState({ putTarget: { listId: "L2", groupId: "g4" } });
  putWatchSymbolAtPutTarget({ code: "086520", name: "에코프로" });
  expect(useWatchlistStore.getState().lists[1]!.groups.map((g) => g.symbols)).toEqual([["086520"], []]);
  expect(toastText()).toBe("에코프로 · 주도주에 넣었습니다");
  expect(putWatchSymbolAtPutTarget({ code: "086520", name: "에코프로" })).toBe("already");
  expect(toastText()).toBe("이미 주도주에 있습니다");

  seed([{ id: "L", name: "기본", symbols: [], groups: [{ id: "g1", name: "", symbols: [] }] }], 1);
  useSelectionStore.setState({ putTarget: null });
  putWatchSymbolAtPutTarget({ code: "005930", name: "삼성전자" });
  expect(toastText()).toBe("삼성전자 · 관심종목에 넣었습니다");
});

test("칸에서 만든 목록은 그 칸에 놓이고 되돌리기 한 번으로 목록과 칸 자리가 함께 돌아온다", async () => {
  seed([TWO_PLACES]);
  const [window] = watchWindows([{ cols: 2, rows: 1, slots: ["L"] }]);
  const created = createWatchlistInCell(window!, 1, " 새 목록 ");
  if (!created.ok) throw new Error(created.reason);
  expect(created.list.name).toBe("새 목록");
  expect(slotsOf(window!)).toEqual(["L", created.list.id]);
  expect(toastText()).toBe("'새 목록' 목록을 만들었습니다");
  await saved();
  expect(server.lists.map((l) => l.name)).toEqual(["첫째", "새 목록"]);
  toastUndo().run();
  await vi.waitFor(() => expect(slotsOf(window!)).toEqual(["L"]));
  expect(server.lists).toEqual([TWO_PLACES]);
  expect(useWatchlistStore.getState().lists).toEqual([TWO_PLACES]);
  expect(createWatchlistInCell(window!, 1, "첫째")).toEqual({ ok: false, reason: "duplicate" });
});

test("목록을 지우면 그 목록을 보이던 모든 칸이 비고 되돌리기 한 번으로 목록과 칸 자리가 함께 돌아온다", async () => {
  seed([TWO_PLACES, SECOND]);
  const [wide, single] = watchWindows([{ cols: 2, rows: 1, slots: ["L", "L2"] }, { cols: 1, rows: 1, slots: ["L2"] }]);
  expect(deleteWatchlist("L2")).toBe(true);
  expect(toastText()).toBe("'둘째' 목록을 지웠습니다");
  expect(slotsOf(wide!)).toEqual(["L"]);
  expect(slotsOf(single!)).toEqual([]);
  await saved();
  expect(server.lists).toEqual([TWO_PLACES]);
  toastUndo().run();
  await vi.waitFor(() => expect(slotsOf(single!)).toEqual(["L2"]));
  expect(slotsOf(wide!)).toEqual(["L", "L2"]);
  expect(server.lists).toEqual([TWO_PLACES, SECOND]);
  expect(deleteWatchlist("missing")).toBe(false);
});

test("하나뿐인 목록은 지우지 않고, 되돌리기가 충돌하면 칸 자리도 그대로 둔다", async () => {
  seed([TWO_PLACES]);
  expect(deleteWatchlist("L")).toBe(false);
  seed([TWO_PLACES, SECOND]);
  const [window] = watchWindows([{ cols: 2, rows: 1, slots: ["L", "L2"] }]);
  deleteWatchlist("L2");
  await saved();
  onRead = () => {
    onRead = null;
    server = { revision: server.revision + 1, lists: [{ ...TWO_PLACES, name: "바뀐 이름" }] };
  };
  toastUndo().run();
  await vi.waitFor(() => expect(toastText()).toBe("다른 곳에서 바뀌어 되돌리지 못했습니다"));
  expect(slotsOf(window!)).toEqual(["L"]);
});

test("목록 넣고 빼기는 다른 목록에 남았는지에 따라 알림을 바꾸고 완전히 빼기는 모든 목록에서 뺀다", () => {
  seed([
    { id: "L1", name: "반도체", symbols: ["005930"], groups: [{ id: "g1", name: "", symbols: ["005930"] }, { id: "g2", name: "메모", symbols: ["005930"] }] },
    { id: "L2", name: "단타", symbols: [], groups: [{ id: "g3", name: "", symbols: [] }] },
  ]);
  const samsung = { code: "005930", name: "삼성전자" };
  toggleWatchList("missing", samsung);
  expect(useSelectionStore.getState().toast).toBeNull();

  toggleWatchList("L2", samsung);
  expect(useWatchlistStore.getState().lists[1]!.symbols).toEqual(["005930"]);
  expect(toastText()).toBe("삼성전자 · 단타에 넣었습니다");

  toggleWatchList("L1", samsung);
  expect(useWatchlistStore.getState().lists[0]!.groups.every((g) => g.symbols.length === 0)).toBe(true);
  expect(toastText()).toBe("반도체에서 뺐습니다: 삼성전자");

  toggleWatchList("L2", samsung);
  expect(toastText()).toBe("관심종목에서 뺐습니다: 삼성전자");

  const hynix = { code: "000660", name: "SK하이닉스" };
  toggleWatchList("L1", hynix);
  toggleWatchList("L2", hynix);
  removeSymbolFromAllWatchlists(hynix);
  expect(useWatchlistStore.getState().lists.every((l) => l.symbols.length === 0)).toBe(true);
  expect(toastText()).toBe("관심종목에서 뺐습니다: SK하이닉스");

  expect(putSymbolInNewWatchlist("새 목록", samsung)).toBe(true);
  expect(useWatchlistStore.getState().lists.at(-1)).toMatchObject({ name: "새 목록", symbols: ["005930"] });
  expect(toastText()).toBe("삼성전자 · '새 목록'에 넣었습니다");
});

test("스타터 묶음은 이름 붙은 묶음으로 넣고 되돌리기를 보인다", () => {
  seed([{ id: "L", name: "기본", symbols: [], groups: [{ id: "g", name: "", symbols: [] }] }]);
  const semi = THEME_WATCH_PACKS[0]!;
  applyWatchPackToList("L", semi);
  expect(useWatchlistStore.getState().lists[0]!.groups).toMatchObject([{ name: semi.name, symbols: [...semi.codes] }]);
  expect(toastText()).toBe(`'${semi.name}' ${semi.codes.length}종목을 넣었습니다`);
  expect(useSelectionStore.getState().toast?.undo).toBeDefined();
  applyWatchPackToList("L", semi);
  expect(toastText()).toBe(`${semi.name}에 이미 모두 있습니다`);
});

async function removeX(): Promise<ToastUndo> {
  removeSymbolFromWatchlist("L", { code: "X", name: "엑스" });
  const undo = toastUndo();
  await saved();
  expect(server.lists[0]!.symbols).toEqual(["A", "B"]);
  reads.length = 0; writes.length = 0;
  return undo;
}

test("늦은 GET의 revision+1이 거절되면 최신 목록에서 다시 넣고 그 revision부터 이어 저장한다", async () => {
  const undo = await removeX();
  onRead = () => {
    onRead = null;
    server = { ...server, revision: server.revision + 10 };
  };
  undo.run();
  await vi.waitFor(() => expect(server.lists[0]!.symbols).toEqual(["A", "X", "B"]));
  await vi.waitFor(() => expect(usePersistStore.getState().saves.watchlist.kind).toBe("saved"));
  expect(writes.map((w) => w.revision)).toEqual(reads.map((r) => r + 1));
  expect(writes).toHaveLength(2);
  expect(useWatchlistStore.getState().revision).toBe(server.revision);
  expect(useWatchlistStore.getState().lists).toEqual(server.lists);
  const accepted = server.revision;
  useWatchlistStore.getState().moveBy("L", { code: "B", groupId: "gL" }, -1);
  await saved();
  expect(server.revision).toBeGreaterThan(accepted);
  expect(server.lists[0]!.groups[0]!.symbols).toEqual(["A", "B", "X"]);
});

test("충돌 뒤 목록이 다른 목록으로 바뀌면 다시 쓰지 않고 알림을 남긴다", async () => {
  const undo = await removeX();
  const other = [{ id: "other", name: "다른 목록", symbols: [], groups: [{ id: "gOther", name: "기본", symbols: [] }] }];
  onRead = () => { onRead = null; server = { revision: server.revision + 1, lists: other }; };
  undo.run();
  await vi.waitFor(() => expect(toastText()).toBe("다른 곳에서 바뀌어 되돌리지 못했습니다"));
  expect(writes).toHaveLength(1);
  expect(server.lists).toEqual(other);
});

test("계속 경쟁하면 세 번만 PUT하고 성공으로 처리하지 않는다", async () => {
  const undo = await removeX();
  const before = structuredClone(server.lists);
  onWrite = () => { server.revision++; };
  undo.run();
  await vi.waitFor(() => expect(toastText()).toBe("다른 곳에서 바뀌어 되돌리지 못했습니다"));
  expect(writes).toHaveLength(3);
  expect(reads).toHaveLength(3);
  expect(server.lists).toEqual(before);
  expect(useWatchlistStore.getState().lists).toEqual(before);
});

test("조건부 PUT 500은 현재 목록과 서버 자료를 그대로 둔다", async () => {
  const undo = await removeX();
  const before = structuredClone(server);
  putFailure = true;
  undo.run();
  await vi.waitFor(() => expect(toastText()).toContain("되돌리지 않았습니다"));
  expect(writes).toHaveLength(1);
  expect(server).toEqual(before);
  expect(useWatchlistStore.getState().lists).toEqual(before.lists);
});

test("다른 곳에서 다시 들어왔으면 충돌 재조회 뒤 덧붙이지 않는다", async () => {
  const undo = await removeX();
  onRead = () => { onRead = null; server = { revision: server.revision + 1, lists: [{ ...server.lists[0]!, symbols: ["A", "X", "B"] }] }; };
  undo.run();
  await vi.waitFor(() => expect(toastText()).toBe("다른 곳에서 바뀌어 되돌리지 못했습니다"));
  expect(writes).toHaveLength(1);
  expect(server.lists[0]!.symbols).toEqual(["A", "X", "B"]);
});

test("GET을 받는 동안 로컬 순서를 바꾸면 늦은 응답은 넣지 않는다", async () => {
  const undo = await removeX();
  onRead = () => { onRead = null; useWatchlistStore.getState().moveBy("L", { code: "B", groupId: "gL" }, -1); };
  undo.run();
  await vi.waitFor(() => expect(server.lists[0]!.groups[0]!.symbols).toEqual(["B", "A"]));
  expect(writes.every((w) => !w.lists[0]!.symbols.includes("X"))).toBe(true);
  expect(useWatchlistStore.getState().lists[0]!.groups[0]!.symbols).toEqual(["B", "A"]);
});

test("같은 되돌리기를 두 번 실행해도 조건부 PUT은 한 번뿐이다", async () => {
  const undo = await removeX();
  undo.run(); undo.run();
  await vi.waitFor(() => expect(server.lists[0]!.symbols).toEqual(["A", "X", "B"]));
  expect(writes).toHaveLength(1);
});

test("되돌리기 알림은 주기적으로 조회하지 않고 focus 또는 storage 때만 갱신한다", async () => {
  const undo = await removeX();
  const stop = undo.subscribe(() => {});
  await saved();
  expect(reads).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(reads).toHaveLength(1);
  window.dispatchEvent(new Event("focus"));
  await saved();
  expect(reads).toHaveLength(2);
  stop();
  window.dispatchEvent(new Event("storage"));
  await saved();
  expect(reads).toHaveLength(2);
});
