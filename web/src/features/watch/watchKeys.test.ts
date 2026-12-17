import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AccountStatus } from "../../api/accountTypes";
import type { Watchlist } from "../../api/generated/Watchlist";
import { rowKey, type WatchRowRef, watchSections } from "../../lib/watchlist";
import { windowId } from "../../layout/kinds";
import { useAccountStore } from "../../stores/account";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useWizardStore } from "../../stores/setupWizardOpen";
import { createActiveRowStore, createRowPreviewStore, createRowSelectionStore, nextWatchRow, nextWatchRowAfterRemoval, resolveWatchRow, syncWatchActiveRows, type WatchKeyEvent, watchKeyStep, type WatchRowBoard, watchRowsOf } from "./watchKeys";

class KeyTarget extends EventTarget {
  constructor(
    readonly tagName = "BUTTON",
    private readonly matched: readonly string[] = [],
    readonly isContentEditable = false,
  ) {
    super();
  }

  closest(selector: string) {
    const selectors = selector.split(",").map((part) => part.trim());
    return selectors.some((part) => this.matched.includes(part)) ? this : null;
  }
}

const DOWN = { axis: "row", step: 1 } as const;
const UP = { axis: "row", step: -1 } as const;
const RIGHT = { axis: "col", step: 1 } as const;
const LEFT = { axis: "col", step: -1 } as const;

const oneCell = (rows: readonly WatchRowRef[]): WatchRowBoard => ({ cols: 1, cells: [rows] });

const key = (patch: Partial<WatchKeyEvent> = {}): WatchKeyEvent => ({
  key: "ArrowDown",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  defaultPrevented: false,
  repeat: false,
  target: new KeyTarget(),
  preventDefault: vi.fn(),
  ...patch,
});

beforeEach(() => {
  vi.stubGlobal("HTMLElement", KeyTarget);
  vi.stubGlobal("Element", KeyTarget);
  useSelectionStore.setState({ dialog: null });
  useAccountStore.setState({ status: null });
  useWizardStore.setState({ open: false });
});

afterEach(() => {
  useAccountStore.setState({ status: null });
  useWizardStore.setState({ open: false });
  vi.unstubAllGlobals();
});

test("접힌 그룹의 종목을 빼고 화면 순서대로 줄 목록을 만든다", () => {
  const list: Watchlist = {
    id: "L",
    name: "기본",
    symbols: ["005930", "086520", "005935", "000660"],
    groups: [
      { id: "g1", name: "첫째", symbols: ["005930", "086520"] },
      { id: "g2", name: "둘째", symbols: ["086520", "005935"] },
      { id: "g3", name: "기타", symbols: ["000660"] },
    ],
  };
  expect(watchRowsOf(watchSections(list), [])).toEqual([
    { code: "005930", groupId: "g1" },
    { code: "086520", groupId: "g1" },
    { code: "086520", groupId: "g2" },
    { code: "005935", groupId: "g2" },
    { code: "000660", groupId: "g3" },
  ]);
  expect(watchRowsOf(watchSections(list), ["g2"])).toEqual([
    { code: "005930", groupId: "g1" },
    { code: "086520", groupId: "g1" },
    { code: "000660", groupId: "g3" },
  ]);
});

test("다음 줄 계산은 초점 줄·첫 줄·미리보기 줄과 양 끝 멈춤 규칙을 따른다", () => {
  const rows = [
    { code: "005930", groupId: "g1" },
    { code: "086520", groupId: "g1" },
    { code: "086520", groupId: "g2" },
    { code: "005935", groupId: "g2" },
  ];
  expect(nextWatchRow(oneCell(rows), DOWN, { previewKey: null, watched: "000660", focusedKey: null })).toEqual(rows[0]);
  expect(nextWatchRow(oneCell(rows), UP, { previewKey: null, watched: "000660", focusedKey: null })).toEqual(rows[3]);
  expect(nextWatchRow(oneCell(rows), DOWN, { previewKey: null, watched: "086520", focusedKey: null })).toEqual(rows[2]);
  expect(nextWatchRow(oneCell(rows), DOWN, { previewKey: null, watched: "086520", focusedKey: rowKey(rows[2]!) })).toEqual(rows[3]);
  expect(nextWatchRow(oneCell(rows), UP, { previewKey: null, watched: "005930", focusedKey: null })).toBeNull();
  expect(nextWatchRow(oneCell(rows), DOWN, { previewKey: null, watched: "005935", focusedKey: null })).toBeNull();
  expect(nextWatchRow(oneCell(rows), DOWN, { previewKey: rowKey(rows[1]!), watched: "005930", focusedKey: null })).toEqual(rows[2]);
  expect(nextWatchRow(oneCell([]), DOWN, { previewKey: null, watched: "005930", focusedKey: null })).toBeNull();
});

test("보조 키·입력칸·열린 메뉴·대화상자·이미 처리된 키는 쓰지 않는다", () => {
  expect(watchKeyStep(key({ key: "ArrowDown" }))).toEqual({ axis: "row", step: 1 });
  expect(watchKeyStep(key({ key: "ArrowUp" }))).toEqual({ axis: "row", step: -1 });
  expect(watchKeyStep(key({ key: "ArrowLeft" }))).toBeNull();
  expect(watchKeyStep(key({ key: "ArrowRight" }))).toBeNull();
  expect(watchKeyStep(key({ key: "PageDown" }))).toBeNull();

  expect(watchKeyStep(key({ key: "ArrowLeft" }), true)).toEqual({ axis: "col", step: -1 });
  expect(watchKeyStep(key({ key: "ArrowRight" }), true)).toEqual({ axis: "col", step: 1 });
  expect(watchKeyStep(key({ key: "PageUp" }), true)).toBeNull();
  expect(watchKeyStep(key({ key: "PageDown" }), true)).toBeNull();

  for (const patch of [
    { altKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
    { isComposing: true },
    { defaultPrevented: true },
    { target: new KeyTarget("INPUT") },
    { target: new KeyTarget("TEXTAREA") },
    { target: new KeyTarget("SELECT") },
    { target: new KeyTarget("DIV", [], true) },
    { target: new KeyTarget("BUTTON", ["[popover]:popover-open"]) },
    { target: new KeyTarget("BUTTON", ["[role=menu]"]) },
    { target: new KeyTarget("BUTTON", ["[role=dialog]"]) },
    { target: new KeyTarget("BUTTON", ["[role=alertdialog]"]) },
  ]) {
    expect(watchKeyStep(key(patch))).toBeNull();
    expect(watchKeyStep(key({ key: "ArrowRight", ...patch }), true)).toBeNull();
  }

  useSelectionStore.getState().openSearch();
  expect(watchKeyStep(key())).toBeNull();
});

const BOARD_CELLS = [["a1", "a2", "a3"], ["b1"], [], ["d1", "d2"], [], ["f1", "f2"]].map((codes, cell) => codes.map((code) => ({ code, groupId: `g${cell}` })));
const BOARD: WatchRowBoard = { cols: 3, cells: BOARD_CELLS };

test.each([
  ["칸 안에서 아래로", "a1", DOWN, "a2"],
  ["칸 끝에서 같은 열 아래 칸의 첫 줄로", "a3", DOWN, "d1"],
  ["칸 처음에서 같은 열 위 칸의 마지막 줄로", "d1", UP, "a3"],
  ["아래 칸이 비어 있으면 멈춤", "b1", DOWN, null],
  ["맨 아래 칸의 끝에서 멈춤", "d2", DOWN, null],
  ["옆 칸의 같은 순번 줄로, 짧으면 마지막 줄로", "a3", RIGHT, "b1"],
  ["빈 칸을 건너 같은 행의 다음 칸으로", "d2", RIGHT, "f2"],
  ["왼쪽으로도 빈 칸을 건너뜀", "f1", LEFT, "d1"],
  ["행의 끝에서는 다음 행으로 넘어가지 않음", "b1", RIGHT, null],
  ["행의 처음에서 멈춤", "d1", LEFT, null],
] as const)("여러 칸의 방향키: %s", (_name, from, move, to) => {
  const next = nextWatchRow(BOARD, move, { previewKey: null, watched: from, focusedKey: null });
  expect(next?.code ?? null).toBe(to);
});

test("여러 칸에서 기준 줄이 없으면 첫 종목이나 마지막 종목에서 시작한다", () => {
  expect(nextWatchRow(BOARD, DOWN, { previewKey: null, watched: null, focusedKey: null })?.code).toBe("a1");
  expect(nextWatchRow(BOARD, UP, { previewKey: null, watched: null, focusedKey: null })?.code).toBe("f2");
});

test("셋업 마법사가 보이는 동안에는 방향키를 쓰지 않는다", () => {
  const signedIn: AccountStatus = {
    state: "signed_in",
    provider: "google",
    accountId: "0123456789abcdef0123",
    signedInAt: 1_762_650_000,
    sync: { state: "running", lastSuccessAt: 1_762_650_000, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
  };
  useAccountStore.setState({ status: signedIn });
  useWizardStore.getState().show();
  expect(watchKeyStep(key({ key: "ArrowDown" }))).toBeNull();
  expect(watchKeyStep(key({ key: "ArrowUp" }))).toBeNull();

  useWizardStore.getState().hide();
  expect(watchKeyStep(key({ key: "ArrowDown" }))).toEqual({ axis: "row", step: 1 });

  useAccountStore.setState({ status: { state: "local_only" } });
  useWizardStore.getState().show();
  expect(watchKeyStep(key({ key: "ArrowDown" }))).toBeNull();
});

test("반복 미리보기 저장소는 줄 이동 때 떠난 줄과 새 줄 구독자만 깨운다", () => {
  const store = createRowPreviewStore();
  const calls = { a: 0, b: 0, c: 0, d: 0 };
  const unsubs = [
    store.subscribe("a", () => { calls.a += 1; }),
    store.subscribe("b", () => { calls.b += 1; }),
    store.subscribe("c", () => { calls.c += 1; }),
    store.subscribe("d", () => { calls.d += 1; }),
  ];

  store.set("b");
  expect(calls).toEqual({ a: 1, b: 1, c: 1, d: 1 });

  calls.a = calls.b = calls.c = calls.d = 0;
  store.set("c");
  expect(calls).toEqual({ a: 0, b: 1, c: 1, d: 0 });

  calls.a = calls.b = calls.c = calls.d = 0;
  store.set("c");
  expect(calls).toEqual({ a: 0, b: 0, c: 0, d: 0 });

  store.set(null);
  expect(calls).toEqual({ a: 1, b: 1, c: 1, d: 1 });

  for (const stop of unsubs) stop();
});

test("행 선택 저장소는 처음 선택과 이동 모두 이전·새 줄 구독자만 깨운다", () => {
  const store = createRowSelectionStore();
  const calls = { a: 0, b: 0, c: 0, d: 0 };
  const unsubs = [
    store.subscribe("a", () => { calls.a += 1; }),
    store.subscribe("b", () => { calls.b += 1; }),
    store.subscribe("c", () => { calls.c += 1; }),
    store.subscribe("d", () => { calls.d += 1; }),
  ];

  store.set("b");
  expect(store.get()).toBe("b");
  expect(calls).toEqual({ a: 0, b: 1, c: 0, d: 0 });

  calls.b = 0;
  store.set("c");
  expect(store.get()).toBe("c");
  expect(calls).toEqual({ a: 0, b: 1, c: 1, d: 0 });

  calls.b = calls.c = 0;
  store.set("c");
  expect(calls).toEqual({ a: 0, b: 0, c: 0, d: 0 });

  store.set(null);
  expect(store.get()).toBeNull();
  expect(calls).toEqual({ a: 0, b: 0, c: 1, d: 0 });

  for (const stop of unsubs) stop();
});

test("차트 없는 연동 색에 묶인 관심종목의 방향키 이동은 groupSymbols의 현재 종목을 기준으로 다음·이전 줄을 고른다", () => {
  const cell = windowId("cell-0");
  const watchlist = windowId("watchlist");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setSymbol(cell, { code: "005930" });
  useLayoutStore.getState().openWindow("program", undefined, { link: "c" });
  useLayoutStore.getState().setLink(watchlist, "c", cell);
  useLayoutStore.getState().sendSymbol(watchlist, cell, { code: "086520" });
  useSelectionStore.setState({ activeCell: cell });

  const rows = [
    { code: "005930", groupId: "g0" },
    { code: "086520", groupId: "g0" },
    { code: "005935", groupId: "g0" },
  ];
  expect(resolveWatchRow(watchlist, oneCell(rows), DOWN, { previewKey: null, focusedKey: null })).toEqual(rows[2]);
  expect(resolveWatchRow(watchlist, oneCell(rows), UP, { previewKey: null, focusedKey: null })).toEqual(rows[0]);
});

test("미연결 관심종목의 방향키 이동은 차트 종목이 아니라 선택된 줄을 기준으로 다음·이전 줄을 고른다", () => {
  const cell = windowId("cell-0");
  const watchlist = windowId("watchlist");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setLink(watchlist, null, cell);
  useLayoutStore.getState().setSymbol(cell, { code: "005930" });
  useSelectionStore.setState({ activeCell: cell });

  const rows = [
    { code: "005930", groupId: "g0" },
    { code: "086520", groupId: "g0" },
    { code: "005935", groupId: "g0" },
  ];
  expect(resolveWatchRow(watchlist, oneCell(rows), DOWN, { previewKey: null, selectedKey: null, focusedKey: null })).toEqual(rows[0]);
  expect(resolveWatchRow(watchlist, oneCell(rows), UP, { previewKey: null, selectedKey: null, focusedKey: null })).toEqual(rows[2]);
  expect(resolveWatchRow(watchlist, oneCell(rows), DOWN, { previewKey: null, selectedKey: rowKey(rows[1]!), focusedKey: null })).toEqual(rows[2]);
  expect(resolveWatchRow(watchlist, oneCell(rows), UP, { previewKey: null, selectedKey: rowKey(rows[1]!), focusedKey: null })).toEqual(rows[0]);
  expect(resolveWatchRow(watchlist, oneCell(rows), DOWN, { previewKey: null, selectedKey: rowKey(rows[2]!), focusedKey: null })).toBeNull();
  expect(resolveWatchRow(watchlist, oneCell(rows), UP, { previewKey: null, selectedKey: rowKey(rows[0]!), focusedKey: null })).toBeNull();
  expect(resolveWatchRow(watchlist, oneCell(rows), DOWN, { previewKey: rowKey(rows[1]!), selectedKey: rowKey(rows[0]!), focusedKey: null })).toEqual(rows[2]);
});

test("showToast 같은 무관한 selection 변경 뒤 ActiveRowStore 줄 스냅숏 알림 횟수는 0이고 종목 전환은 바뀐 두 줄만 깨운다", () => {
  const cell = windowId("cell-0");
  const watchlist = windowId("watchlist");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setLink(cell, "a", cell);
  useLayoutStore.getState().setLink(watchlist, "a", cell);
  useLayoutStore.getState().setSymbol(cell, { code: "005930" });
  useSelectionStore.setState({ activeCell: cell });

  const preview = createRowPreviewStore();
  const selection = createRowSelectionStore();
  const activeRow = createActiveRowStore();
  const stopSync = syncWatchActiveRows(activeRow, watchlist, preview, selection);

  const codes = ["005930", "086520", "000660", "005935", "035420"];
  const calls: Record<string, number> = Object.fromEntries(codes.map((c) => [c, 0]));
  const unsubs = codes.map((code) => {
    const key = rowKey({ code, groupId: "g0" });
    return activeRow.subscribe(code, key, () => {
      calls[code] = (calls[code] ?? 0) + 1;
      activeRow.isActive(code, key);
    });
  });

  useSelectionStore.getState().showToast("알림");
  expect(Object.values(calls).reduce((sum, n) => sum + n, 0)).toBe(0);

  useLayoutStore.getState().setSymbol(cell, { code: "000660" });
  expect(calls).toEqual({ "005930": 1, "086520": 0, "000660": 1, "005935": 0, "035420": 0 });
  expect(activeRow.isActive("000660", rowKey({ code: "000660", groupId: "g0" }))).toBe(true);
  expect(activeRow.isActive("005930", rowKey({ code: "005930", groupId: "g0" }))).toBe(false);

  for (const stop of unsubs) stop();
  stopSync();
});

test("삭제 후 다음 줄은 같은 칸에서 메모를 넘어가 찾고 끝 줄이면 위 줄로 가며 없으면 null이다", () => {
  const board: WatchRowBoard = {
    cols: 2,
    cells: [
      [
        { code: "005930", groupId: "g1" },
        { code: "086520", groupId: "g1" },
        { code: "086520", groupId: "g2" },
        { code: "005935", groupId: "g2" },
      ],
      [{ code: "000660", groupId: "g3" }],
    ],
  };
  expect(nextWatchRowAfterRemoval(board, { code: "005930", groupId: "g1" })).toEqual({ code: "086520", groupId: "g1" });
  expect(nextWatchRowAfterRemoval(board, { code: "086520", groupId: "g1" })).toEqual({ code: "086520", groupId: "g2" });
  expect(nextWatchRowAfterRemoval(board, { code: "086520", groupId: "g1" }, true)).toEqual({ code: "005935", groupId: "g2" });
  expect(nextWatchRowAfterRemoval(board, { code: "005935", groupId: "g2" })).toEqual({ code: "086520", groupId: "g2" });
  expect(nextWatchRowAfterRemoval(board, { code: "000660", groupId: "g3" })).toBeNull();
  expect(nextWatchRowAfterRemoval(oneCell([
    { code: "005930", groupId: "g1" },
    { code: "086520", groupId: "g1" },
    { code: "086520", groupId: "g2" },
  ]), { code: "086520", groupId: "g1" }, true)).toEqual({ code: "005930", groupId: "g1" });
  expect(nextWatchRowAfterRemoval(oneCell([]), { code: "005930", groupId: "g1" })).toBeNull();
});
