import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import { useLayoutsStore } from "../layouts/controller";
import { CREATABLE_WINDOW_KINDS, windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { registerPhoneSurface } from "../surface/surfacePort";
import { WINDOW_KIND_VIEWS } from "../workspace/windowKindViews";
import type { RunOutcome } from "../screener/screenEditing";
import { DEFAULT_KEYS } from "../../lib/hotkeys";
import { defaultSearchCommands, screenerRunCommand } from "./commands";

const client = new QueryClient();

async function toastAfter(outcome: RunOutcome) {
  useSelectionStore.setState({ toast: null });
  await screenerRunCommand(() => ({ run: async () => outcome })).run({ queryClient: client, cellId: windowId("cell-0"), navigate: () => {} });
  return useSelectionStore.getState().toast?.text ?? null;
}

beforeEach(() => useSelectionStore.setState({ toast: null }));

test("스크리너 실행 명령은 실행 결과마다 알맞은 안내를 띄우고, 실행했거나 실행 중이면 띄우지 않는다", async () => {
  expect(await toastAfter({ kind: "invalid" })).toBe("조건식의 잘못된 값을 고쳐 주세요");
  expect(await toastAfter({ kind: "none" })).toBe("조건식을 먼저 만들어 주세요");
  expect(await toastAfter({ kind: "blocked" })).toBe("자료 상태를 확인한 뒤 스크리너를 실행해 주세요");
  expect(await toastAfter({ kind: "failed", message: "목록 읽기 실패" })).toBe("목록 읽기 실패");
  expect(await toastAfter({ kind: "busy" })).toBeNull();
  expect(await toastAfter({ kind: "ran" })).toBeNull();
});

test("스크리너 실행 명령은 폰 표면에서 PC 레이아웃을 바꾸지 않고 폰 스크리너를 연다", async () => {
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  const beforeWindows = structuredClone(useLayoutStore.getState().layout.windows);
  const openScreener = vi.fn();
  const unregister = registerPhoneSurface({ openStock: vi.fn(), openScreener });
  try {
    await toastAfter({ kind: "ran" });
    expect(openScreener).toHaveBeenCalledTimes(1);
    expect(useLayoutStore.getState().layout.windows).toEqual(beforeWindows);
    expect(defaultSearchCommands(DEFAULT_KEYS).some((command) => command.id === "screener-run")).toBe(false);
  } finally {
    unregister();
  }
});

test("모든 기본 명령에 묶음과 아이콘이 있고 같은 묶음 안에서는 아이콘 모양이 서로 다르다", () => {
  const commands = defaultSearchCommands(DEFAULT_KEYS);
  expect(commands.every((command) => command.group !== undefined && command.icon !== undefined)).toBe(true);
  for (const group of ["chart", "layout", "system"]) {
    const shapes = commands.filter((command) => command.group === group).map((command) => renderToStaticMarkup(createElement(command.icon!)));
    expect(new Set(shapes).size).toBe(shapes.length);
  }
});

test("창 더하기 명령의 아이콘은 창 종류의 아이콘과 모두 일치한다", () => {
  const commands = defaultSearchCommands(DEFAULT_KEYS);
  for (const kind of CREATABLE_WINDOW_KINDS) {
    const command = commands.find((entry) => entry.id === `add-window-${kind}`);
    expect(command?.icon).toBe(WINDOW_KIND_VIEWS[kind].Icon);
  }
});

test("이미 있는 동작이 명령으로 올라 있다", () => {
  const ids = defaultSearchCommands(DEFAULT_KEYS).map((command) => command.id);
  expect(ids).toEqual(expect.arrayContaining(["add-window-order", "add-window-chart", "layout-tidy", "layout-placement-mode", "layout-undo", "layout-redo", "page-market", "page-heatmap", "page-etf", "hotkey-sheet"]));
});

test("배치 되돌리기 명령은 되돌릴 것이 없으면 알리고 단축키 판 명령은 판을 연다", () => {
  const find = (id: string) => defaultSearchCommands(DEFAULT_KEYS).find((command) => command.id === id)!;
  useSelectionStore.setState({ toast: null, dialog: null });
  find("hotkey-sheet").run({ queryClient: client, cellId: windowId("cell-0"), navigate: () => {} });
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "hotkey-sheet" });
  const paths: string[] = [];
  find("page-market").run({ queryClient: client, cellId: windowId("cell-0"), navigate: (path) => paths.push(path) });
  expect(paths).toEqual(["/market"]);
});

test("배치 다시 하기 명령은 되돌린 배치를 다시 하고 없으면 알리며 가지런히 놓기는 배치를 바꾼다", () => {
  const run = (id: string) => defaultSearchCommands(DEFAULT_KEYS).find((command) => command.id === id)!.run({ queryClient: client, cellId: windowId("cell-0"), navigate: () => {} });
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("document", { activeElement: null });
  useLayoutStore.getState().load(structuredClone(DEFAULT_LAYOUT));
  run("layout-redo");
  expect(useSelectionStore.getState().toast?.text).toBe("다시 할 배치 변경이 없습니다");
  const before = useLayoutStore.getState().layout.placement;
  run("layout-tidy");
  const tidied = useLayoutStore.getState().layout.placement;
  expect(tidied).not.toEqual(before);
  run("layout-undo");
  expect(useLayoutStore.getState().layout.placement).toEqual(before);
  expect(useSelectionStore.getState().toast?.text).toBe("배치를 되돌렸습니다");
  run("layout-redo");
  expect(useLayoutStore.getState().layout.placement).toEqual(tidied);
  expect(useSelectionStore.getState().toast?.text).toBe("배치를 다시 했습니다");
  vi.unstubAllGlobals();
});

test("창 배치 방식 명령은 지금 방식이 아닌 쪽 이름으로 오르고 실행하면 그 방식으로 바꾼다", () => {
  const find = (id: string) => defaultSearchCommands(DEFAULT_KEYS).find((command) => command.id === id)!;
  const run = (id: string) => find(id).run({ queryClient: client, cellId: windowId("cell-0"), navigate: () => {} });
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("document", { activeElement: null });
  useLayoutsStore.setState({ phase: "ready" });
  useUiStore.getState().setPlacementMode("canvas");
  expect(find("layout-placement-mode").label).toBe("도킹 배치로 바꾸기");
  expect(find("layout-tidy").label).toBe("가지런히 놓기");
  run("layout-placement-mode");
  expect(useUiStore.getState().prefs.placementMode).toBe("dock");
  expect(find("layout-placement-mode").label).toBe("캔버스 배치로 바꾸기");
  expect(find("layout-tidy").label).toBe("기본 배치로");
  useLayoutsStore.setState({ phase: "busy" });
  run("layout-placement-mode");
  expect(useUiStore.getState().prefs.placementMode).toBe("dock");
  useLayoutsStore.setState({ phase: "ready" });
  run("layout-placement-mode");
  expect(useUiStore.getState().prefs.placementMode).toBe("canvas");
  vi.unstubAllGlobals();
});

test("F24: 폰 surface 활성 중에는 데스크톱 전용 명령과 단축키 판이 노출되지 않는다", () => {
  const unregister = registerPhoneSurface({ openStock: vi.fn(), openScreener: vi.fn() });
  try {
    const commands = defaultSearchCommands(DEFAULT_KEYS);
    const ids = commands.map((command) => command.id);
    expect(ids.some((id) => id.startsWith("add-window-"))).toBe(false);
    expect(ids).not.toContain("layout-tidy");
    expect(ids).not.toContain("layout-placement-mode");
    expect(ids).not.toContain("layout-undo");
    expect(ids).not.toContain("layout-redo");
    expect(ids).not.toContain("watch-panel");
    expect(ids).not.toContain("hotkey-sheet");
    expect(ids).not.toContain("snapshot-copy");
    expect(ids).not.toContain("snapshot-download");
    expect(ids).not.toContain("log");
    expect(ids).not.toContain("screener-run");
    expect(commands.every((command) => command.shortcut === undefined)).toBe(true);
    expect(ids).toContain("page-market");
  } finally {
    unregister();
  }
});

test("desktop이 거짓이면 폰 surface 등록 전에도 PC 전용 명령과 단축키 판을 뺀다", () => {
  const phoneCommands = defaultSearchCommands(DEFAULT_KEYS, { desktop: false });
  const phoneIds = phoneCommands.map((command) => command.id);
  expect(phoneIds).not.toContain("hotkey-sheet");
  expect(phoneIds).not.toContain("snapshot-copy");
  expect(phoneIds).not.toContain("snapshot-download");
  expect(phoneIds).not.toContain("log");
  expect(phoneIds).not.toContain("screener-run");
  expect(phoneIds.some((id) => id.startsWith("add-window-"))).toBe(false);
  expect(phoneCommands.every((command) => command.shortcut === undefined)).toBe(true);

  const desktopIds = defaultSearchCommands(DEFAULT_KEYS, { desktop: true }).map((command) => command.id);
  expect(desktopIds).toEqual(expect.arrayContaining(["hotkey-sheet", "snapshot-copy", "snapshot-download", "log", "screener-run", "add-window-chart"]));
});
