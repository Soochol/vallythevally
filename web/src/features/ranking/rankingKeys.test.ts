import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AccountStatus } from "../../api/generated/AccountStatus";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { windowId } from "../../layout/kinds";
import { useAccountStore } from "../../stores/account";
import { DEFAULT_LAYOUT, chartWindow, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { createRowPreviewStore, type ListKeyEvent } from "../list/listKeys";
import { useWizardStore } from "../setup-wizard/wizardOpen";
import {
  commitRankingRow,
  createActiveRankingRowStore,
  createLocalRankingSelectionStore,
  nextRankingRow,
  openRankingRowInCell,
  rankingActiveCode,
  rankingKeyAction,
  resolveRankingRow,
  syncRankingActiveRows,
} from "./rankingKeys";

const UNLISTED_NOTICE = "차트로 열 수 없는 종목입니다";

const makeRow = (rank: number, code: SymbolCode, name: string, listed = true): RankingRow => ({
  rank,
  code,
  name,
  listed,
  price: 70_000,
  changeRate: 1.5,
  figures: { kind: "tradeAmount", tradeAmount: 100_000_000_000, volume: 1_000_000, placesGained: 0 },
});

const SAMPLE_ROWS: readonly RankingRow[] = [
  makeRow(1, "005930", "삼성전자"),
  makeRow(2, "000660", "SK하이닉스"),
  makeRow(3, "035420", "NAVER"),
  makeRow(4, "051910", "LG화학"),
];

class KeyTarget extends EventTarget {
  constructor(
    readonly tagName = "TR",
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

const key = (patch: Partial<ListKeyEvent> = {}): ListKeyEvent => ({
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

function setupLayoutWithRanking(link: "a" | "b" | "c" | null = "a") {
  const cell = windowId("cell-0");
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  useLayoutStore.getState().setLink(cell, "a");
  useLayoutStore.getState().setSymbol(cell, { code: "005930" });
  const ranking = useLayoutStore.getState().openWindow("ranking", undefined, { link })!;
  useSelectionStore.setState({ activeCell: cell, toast: null, dialog: null });
  return { cell, ranking };
}

beforeEach(() => {
  vi.stubGlobal("HTMLElement", KeyTarget);
  vi.stubGlobal("Element", KeyTarget);
  useSelectionStore.setState({ dialog: null, toast: null });
  useAccountStore.setState({ status: null });
  useWizardStore.setState({ open: false });
});

afterEach(() => {
  useAccountStore.setState({ status: null });
  useWizardStore.setState({ open: false });
  useSelectionStore.setState({ dialog: null, toast: null });
  vi.unstubAllGlobals();
});

test("nextRankingRow는 위아래·Home·End 이동과 빈 목록·양 끝 멈춤 규칙을 따른다", () => {
  expect(nextRankingRow([], "down", null)).toBeNull();
  expect(nextRankingRow([], "home", null)).toBeNull();

  expect(nextRankingRow(SAMPLE_ROWS, "down", null)).toEqual(SAMPLE_ROWS[0]);
  expect(nextRankingRow(SAMPLE_ROWS, "up", null)).toEqual(SAMPLE_ROWS[3]);
  expect(nextRankingRow(SAMPLE_ROWS, "down", "999999")).toEqual(SAMPLE_ROWS[0]);
  expect(nextRankingRow(SAMPLE_ROWS, "up", "999999")).toEqual(SAMPLE_ROWS[3]);

  expect(nextRankingRow(SAMPLE_ROWS, "down", "005930")).toEqual(SAMPLE_ROWS[1]);
  expect(nextRankingRow(SAMPLE_ROWS, "up", "005930")).toBeNull();
  expect(nextRankingRow(SAMPLE_ROWS, "down", "051910")).toBeNull();
  expect(nextRankingRow(SAMPLE_ROWS, "up", "051910")).toEqual(SAMPLE_ROWS[2]);

  expect(nextRankingRow(SAMPLE_ROWS, "home", "035420")).toEqual(SAMPLE_ROWS[0]);
  expect(nextRankingRow(SAMPLE_ROWS, "home", "005930")).toBeNull();
  expect(nextRankingRow(SAMPLE_ROWS, "end", "005930")).toEqual(SAMPLE_ROWS[3]);
  expect(nextRankingRow(SAMPLE_ROWS, "end", "051910")).toBeNull();
});

test("rankingKeyAction은 방향키·Home·End만 받고 보조키·입력칸·열린 메뉴·대화상자·마법사를 막는다", () => {
  expect(rankingKeyAction(key({ key: "ArrowDown" }))).toBe("down");
  expect(rankingKeyAction(key({ key: "ArrowUp" }))).toBe("up");
  expect(rankingKeyAction(key({ key: "Home" }))).toBe("home");
  expect(rankingKeyAction(key({ key: "End" }))).toBe("end");
  expect(rankingKeyAction(key({ key: "ArrowLeft" }))).toBeNull();
  expect(rankingKeyAction(key({ key: "Enter" }))).toBeNull();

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
    expect(rankingKeyAction(key(patch))).toBeNull();
  }

  useSelectionStore.getState().openSearch();
  expect(rankingKeyAction(key())).toBeNull();
  useSelectionStore.setState({ dialog: null });

  const signedIn: AccountStatus = {
    state: "signed_in",
    provider: "google",
    accountId: "0123456789abcdef0123",
    signedInAt: 1_762_650_000,
    sync: { state: "running", lastSuccessAt: 1_762_650_000, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
  };
  useAccountStore.setState({ status: signedIn });
  useWizardStore.getState().show();
  expect(rankingKeyAction(key({ key: "ArrowDown" }))).toBeNull();
  useWizardStore.getState().hide();
  expect(rankingKeyAction(key({ key: "ArrowDown" }))).toBe("down");
});

test("ActiveRankingRowStore는 무관한 showToast에서 0회 알리고 종목 전환 때 바뀐 두 줄만 깨운다", () => {
  const { cell, ranking } = setupLayoutWithRanking("a");
  const preview = createRowPreviewStore();
  const selection = createLocalRankingSelectionStore();
  const activeRow = createActiveRankingRowStore();
  const stopSync = syncRankingActiveRows(activeRow, ranking, preview, selection);

  const codes = ["005930", "000660", "035420", "051910"];
  const calls: Record<string, number> = Object.fromEntries(codes.map((c) => [c, 0]));
  const unsubs = codes.map((code) =>
    activeRow.subscribe(code, () => {
      calls[code] = (calls[code] ?? 0) + 1;
      activeRow.isActive(code);
    }),
  );

  expect(activeRow.isActive("005930")).toBe(true);
  useSelectionStore.getState().showToast("알림");
  expect(Object.values(calls).reduce((sum, n) => sum + n, 0)).toBe(0);

  useLayoutStore.getState().setSymbol(cell, { code: "035420" });
  expect(calls).toEqual({ "005930": 1, "000660": 0, "035420": 1, "051910": 0 });
  expect(activeRow.isActive("035420")).toBe(true);
  expect(activeRow.isActive("005930")).toBe(false);

  preview.set("051910");
  expect(calls).toEqual({ "005930": 1, "000660": 0, "035420": 2, "051910": 1 });
  expect(activeRow.isActive("051910")).toBe(true);
  expect(activeRow.isActive("035420")).toBe(false);

  preview.set(null);
  expect(activeRow.isActive("035420")).toBe(true);

  for (const stop of unsubs) stop();
  stopSync();
});

test("연동 차트가 있는 순위 창은 commitRankingRow로 즉시 차트 종목을 바꾸고 다음 줄 계산은 본 종목을 따른다", () => {
  const { cell, ranking } = setupLayoutWithRanking("a");
  const queryClient = new QueryClient();
  const selection = createLocalRankingSelectionStore();

  const next = resolveRankingRow(ranking, SAMPLE_ROWS, "down", { previewCode: null, localSelection: selection.get() });
  expect(next).toEqual(SAMPLE_ROWS[1]);

  commitRankingRow(queryClient, ranking, next!, selection, UNLISTED_NOTICE);
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("000660");
  expect(selection.get()).toBeNull();
  expect(rankingActiveCode(ranking, null, selection.get())).toBe("000660");
  expect(resolveRankingRow(ranking, SAMPLE_ROWS, "down", { previewCode: null, localSelection: selection.get() })).toEqual(SAMPLE_ROWS[2]);
});

test("차트 없는 연동 색에 따라가는 창이 있으면 groupSymbols를 갱신하고 그 종목 기준으로 이동한다", () => {
  const { cell, ranking } = setupLayoutWithRanking("c");
  useLayoutStore.getState().openWindow("program", undefined, { link: "c" });
  const queryClient = new QueryClient();
  const selection = createLocalRankingSelectionStore();

  commitRankingRow(queryClient, ranking, SAMPLE_ROWS[1]!, selection, UNLISTED_NOTICE);
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  expect(useLayoutStore.getState().groupSymbols.c).toBe("000660");
  expect(selection.get()).toBeNull();
  expect(resolveRankingRow(ranking, SAMPLE_ROWS, "down", { previewCode: null, localSelection: selection.get() })).toEqual(SAMPLE_ROWS[2]);
  expect(resolveRankingRow(ranking, SAMPLE_ROWS, "up", { previewCode: null, localSelection: selection.get() })).toEqual(SAMPLE_ROWS[0]);
});

test("연동 색에 따라가는 창이 없으면 차트를 바꾸지 않고 창 안 선택으로 줄을 옮긴다", () => {
  const { cell, ranking } = setupLayoutWithRanking("b");
  const queryClient = new QueryClient();
  const selection = createLocalRankingSelectionStore();

  const first = resolveRankingRow(ranking, SAMPLE_ROWS, "down", { previewCode: null, localSelection: selection.get() });
  expect(first).toEqual(SAMPLE_ROWS[0]);
  commitRankingRow(queryClient, ranking, first!, selection, UNLISTED_NOTICE);
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  expect(useSelectionStore.getState().toast).toBeNull();
  expect(rankingActiveCode(ranking, null, selection.get())).toBe("005930");

  const second = resolveRankingRow(ranking, SAMPLE_ROWS, "down", { previewCode: null, localSelection: selection.get() });
  expect(second).toEqual(SAMPLE_ROWS[1]);
  commitRankingRow(queryClient, ranking, second!, selection, UNLISTED_NOTICE);
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  expect(rankingActiveCode(ranking, null, selection.get())).toBe("000660");
});

test("미연결 순위 창은 차트를 바꾸지 않고 창 안 선택을 옮기며 이 칸에 열기만 차트를 바꾼다", () => {
  const { cell, ranking } = setupLayoutWithRanking(null);
  const queryClient = new QueryClient();
  const selection = createLocalRankingSelectionStore();

  expect(rankingActiveCode(ranking, null, selection.get())).toBeNull();
  const first = resolveRankingRow(ranking, SAMPLE_ROWS, "down", { previewCode: null, localSelection: selection.get() });
  expect(first).toEqual(SAMPLE_ROWS[0]);
  commitRankingRow(queryClient, ranking, first!, selection, UNLISTED_NOTICE);
  expect(rankingActiveCode(ranking, null, selection.get())).toBe("005930");

  const second = resolveRankingRow(ranking, SAMPLE_ROWS, "down", { previewCode: null, localSelection: selection.get() });
  expect(second).toEqual(SAMPLE_ROWS[1]);
  commitRankingRow(queryClient, ranking, second!, selection, UNLISTED_NOTICE);
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  expect(rankingActiveCode(ranking, null, selection.get())).toBe("000660");

  openRankingRowInCell(queryClient, ranking, SAMPLE_ROWS[2]!, selection, UNLISTED_NOTICE);
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("035420");
  expect(rankingActiveCode(ranking, null, selection.get())).toBe("035420");
});

test("목록에 없는 종목 줄로 옮기면 알림만 보이고 선택을 유지하며 외부 차트 전환 시 무효화된다", () => {
  const { cell, ranking } = setupLayoutWithRanking("a");
  const queryClient = new QueryClient();
  const selection = createLocalRankingSelectionStore();
  const rows: readonly RankingRow[] = [
    makeRow(1, "005930", "삼성전자", true),
    makeRow(2, "900999", "상장 밖 종목", false),
    makeRow(3, "035420", "NAVER", true),
  ];

  const unlisted = resolveRankingRow(ranking, rows, "down", { previewCode: null, localSelection: selection.get() });
  expect(unlisted?.code).toBe("900999");

  commitRankingRow(queryClient, ranking, unlisted!, selection, UNLISTED_NOTICE);
  expect(chartWindow(useLayoutStore.getState().layout, cell).symbol).toBe("005930");
  expect(useSelectionStore.getState().toast?.text).toBe(UNLISTED_NOTICE);
  expect(rankingActiveCode(ranking, null, selection.get())).toBe("900999");

  const afterUnlisted = resolveRankingRow(ranking, rows, "down", { previewCode: null, localSelection: selection.get() });
  expect(afterUnlisted?.code).toBe("035420");

  useLayoutStore.getState().setSymbol(cell, { code: "035420" });
  expect(rankingActiveCode(ranking, null, selection.get())).toBe("035420");
});
