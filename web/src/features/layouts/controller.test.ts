import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Layout } from "../../api/generated/Layout";
import type { LayoutInput } from "../../api/generated/LayoutInput";
import { ApiRequestError } from "../../api/http";
import * as userData from "../../api/userData";
import { type Autosave, startAutosave } from "../../persist/autosave";
import { brokerBoardScopesKey, readBrokerBoardScopes } from "../../persist/brokerBoardScopes";
import { groupSymbolsKey, readGroupSymbols } from "../../persist/groupSymbols";
import { toWireWindow } from "../../persist/windowStates";
import { restoreLayout } from "../../persist/restore";
import { clearLayoutDraft, readLayoutDraft, writeLayoutDraft } from "../../persist/unsaved";
import { chartWindows, DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { createLayoutCommands, layoutCommands, layoutNameProblem, nextPresetLayoutName, useLayoutsStore } from "./controller";
import { createLayoutReceipt } from "../../persist/layoutReceipt";

const CELL = chartWindows(DEFAULT_LAYOUT)[0]!.id;
const stored = (id: string, overrides: Partial<Layout> = {}): Layout => ({
  ...DEFAULT_LAYOUT,
  windows: DEFAULT_LAYOUT.windows.map(toWireWindow),
  id,
  name: id,
  revision: 10,
  updatedAt: 100,
  ...overrides,
});
const summary = (id: string) => ({ id, name: id, updatedAt: 100 });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
let autosave: Autosave;
let sent: LayoutInput[];
let put: (value: LayoutInput) => Promise<unknown>;
let serverLayouts: Map<string, Layout>;
let install = vi.fn<Parameters<typeof createLayoutCommands>[0]["install"]>();
function setup(overrides: Partial<Parameters<typeof createLayoutCommands>[0]> = {}) {
  return createLayoutCommands({
    list: async () => [summary(DEFAULT_LAYOUT.id), summary("next")],
    get: async (id) => serverLayouts.get(id) ?? stored(id),
    put: async (value) => ({ ...value, updatedAt: 200 }),
    delete: async () => {},
    restore: (value, options) => restoreLayout(value, { unsaved: () => null }, [], options),
    install,
    uuid: () => "copy",
    workspaceSize: () => ({ w: 1804, h: 1004 }),
    ...overrides,
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  usePersistStore.setState({ phase: { kind: "ready" }, saves: { layout: { kind: "idle" }, ui: { kind: "idle" }, watchlist: { kind: "idle" } } });
  useLayoutsStore.setState({ phase: "ready", layouts: [summary(DEFAULT_LAYOUT.id), summary("next")] });
  useLayoutStore.getState().load(DEFAULT_LAYOUT);
  sent = [];
  put = async () => {};
  serverLayouts = new Map([[DEFAULT_LAYOUT.id, stored(DEFAULT_LAYOUT.id, { name: "기본" })], ["next", stored("next")]]);
  autosave = startAutosave({
    put: async (_path, json) => {
      const value: LayoutInput = JSON.parse(json);
      sent.push(value);
      await put(value);
      return { ...value, updatedAt: 200 };
    },
    getLayout: async (id) => serverLayouts.get(id) ?? stored(id),
    toast: () => {},
    revisions: { layout: 10, ui: 0, watchlist: 0 },
    layoutMeta: { baseRevision: 10, serverRevision: 10, savedAt: 100_000, serverCharts: [CELL] },
    unsaved: () => undefined,
    receipt: createLayoutReceipt(),
  });
  install = vi.fn<Parameters<typeof createLayoutCommands>[0]["install"]>();
});
afterEach(() => { autosave.stop(); vi.useRealTimers(); });

test.each(["", "   ", "가".repeat(21), "😀".repeat(21)])("레이아웃 이름 길이를 거절한다: %s", (value) => {
  expect(layoutNameProblem(value, [])).not.toBeNull();
});
test("이름은 공백을 빼고 유니코드 코드 포인트를 세며 자기 이름만 중복에서 뺀다", () => {
  expect(layoutNameProblem(`  ${"😀".repeat(20)}  `, [])).toBeNull();
  expect(layoutNameProblem(" 기본 ", [{ id: "a", name: "기본", updatedAt: 0 }])).not.toBeNull();
  expect(layoutNameProblem(" 기본 ", [{ id: "a", name: "기본", updatedAt: 0 }], "a")).toBeNull();
});

test("save()는 초안을 서버에 한 번 PUT하고 dirty를 끄며, 서버가 더 새로우면 conflict를 돌려준다", async () => {
  const commands = setup();
  useLayoutStore.getState().setStyle(CELL, "line");
  const saved = await commands.save();
  expect(saved.kind).toBe("saved");
  expect(sent).toHaveLength(1);
  expect(useLayoutStore.getState().dirty).toBe(false);

  const serverNewer = stored(DEFAULT_LAYOUT.id, { name: "다른 기기", revision: Date.now() + 50_000 });
  serverLayouts.set(DEFAULT_LAYOUT.id, serverNewer);
  useLayoutStore.getState().setStyle(CELL, "bar");
  const conflict = await commands.save();
  expect(conflict).toEqual({ kind: "conflict", server: serverNewer });
  expect(sent).toHaveLength(1);

  const forced = await commands.save({ force: true });
  expect(forced.kind).toBe("saved");
  expect(sent).toHaveLength(2);
  expect(sent[1]!.revision).toBeGreaterThan(serverNewer.revision);
});

test("loadServerVersion은 로컬 초안을 버리고 서버 판을 깨끗하게 연다", async () => {
  const serverNewer = stored(DEFAULT_LAYOUT.id, { name: "서버 판", revision: 99 });
  const commands = setup({
    install: (next) => {
      useLayoutStore.getState().load(next.layout, { savedLayout: next.savedLayout, dirty: next.dirty, hasDraft: next.hasDraft });
      autosave.replaceLayout(next.layout, { baseRevision: next.baseRevision, serverRevision: next.serverRevision, savedAt: next.savedAt, serverCharts: next.serverCharts });
    },
  });
  useLayoutStore.getState().setStyle(CELL, "line");
  await commands.loadServerVersion(serverNewer);
  expect(useLayoutStore.getState().layout.name).toBe("서버 판");
  expect(useLayoutStore.getState().dirty).toBe(false);
  expect(chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.style).toBe("candle");
});

test("revert는 마지막 저장 판으로 되돌리고 서버 PUT을 보내지 않으며 receipt에 알린다", () => {
  const receipt = createLayoutReceipt();
  autosave.stop();
  autosave = startAutosave({
    put: async (_path, json) => { sent.push(JSON.parse(json)); },
    toast: () => {},
    revisions: { layout: 10, ui: 0, watchlist: 0 },
    layoutMeta: { baseRevision: 10, serverRevision: 10, savedAt: 100_000, serverCharts: [CELL] },
    unsaved: () => undefined,
    receipt,
  });
  const changes: string[] = [];
  receipt.subscribe((c) => changes.push(c));
  const added = useLayoutStore.getState().addChart(CELL, null)!;
  expect(useLayoutStore.getState().dirty).toBe(true);
  expect(receipt.current()?.charts.has(added)).toBe(true);

  setup().revert();
  expect(useLayoutStore.getState().dirty).toBe(false);
  expect(chartWindows(useLayoutStore.getState().layout).map((w) => w.id)).toEqual([CELL]);
  expect(receipt.current()?.charts.has(added)).toBe(false);
  expect(changes.at(-1)).toBe("saved");
  expect(sent).toHaveLength(0);
});

test("open은 현재 레이아웃을 자동 저장하지 않고, discardDraft 옵션이면 현재 초안을 비운다", async () => {
  const memory = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  });
  try {
    autosave.stop();
    autosave = startAutosave({
      put: async (_path, json) => { sent.push(JSON.parse(json)); },
      toast: () => {},
      revisions: { layout: 10, ui: 0, watchlist: 0 },
      layoutMeta: { baseRevision: 10, serverRevision: 10, savedAt: 100_000, serverCharts: [CELL] },
      layoutDraft: { write: writeLayoutDraft, clear: clearLayoutDraft },
      receipt: createLayoutReceipt(),
    });
    useLayoutStore.getState().setStyle(CELL, "line");
    expect(readLayoutDraft(DEFAULT_LAYOUT.id)).not.toBeNull();

    await setup().open("next", { discardDraft: true });
    expect(sent).toHaveLength(0);
    expect(readLayoutDraft(DEFAULT_LAYOUT.id)).toBeNull();
    expect(install).toHaveBeenCalledOnce();
    expect(install.mock.calls[0]![0].layout.id).toBe("next");
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([false, true])("지우기 결과를 확인할 수 없으면 다음 명령에서 실제 존재 여부를 확인한다: %s", async (deleted) => {
  const deletion = deferred<void>();
  let available = false;
  const commands = setup({
    get: async (id) => {
      if (id === "next") return stored(id);
      if (!available) throw new ApiRequestError("network", "확인 연결 끊김");
      if (deleted) throw new ApiRequestError("not_found", "레이아웃이 없습니다");
      return stored(id);
    },
    delete: () => deletion.promise,
  });
  const deleting = commands.delete();
  const rejected = expect(deleting).rejects.toThrow("지우기 결과를 확인하지 못했습니다");
  await vi.advanceTimersByTimeAsync(0);
  useLayoutStore.getState().setStyle(CELL, "line");
  deletion.reject(new ApiRequestError("network", "응답 끊김"));
  await rejected;
  expect(sent).toHaveLength(0);
  available = true;
  await commands.refresh();
  await vi.advanceTimersByTimeAsync(0);
  if (deleted) {
    expect(install).toHaveBeenCalledOnce();
    expect(install.mock.calls[0]![0].layout.id).toBe("next");
    expect(sent).toHaveLength(0);
  } else {
    expect(install).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  }
});

test("이름 바꾸기는 서버 판의 이름만 즉시 바꾸고 로컬 초안과 변경됨 상태를 유지한다", async () => {
  const puts: LayoutInput[] = [];
  const commands = setup({
    put: async (value) => {
      puts.push(value);
      return { ...value, updatedAt: 200 };
    },
  });
  useLayoutStore.getState().setStyle(CELL, "line");
  expect(useLayoutStore.getState().dirty).toBe(true);
  await commands.rename(" 새 이름 ");

  expect(puts).toHaveLength(1);
  expect(puts[0]!.name).toBe("새 이름");
  expect(puts[0]!.windows[0]).toMatchObject({ chartSettings: { style: "candle" } });
  expect(useLayoutStore.getState().layout.name).toBe("새 이름");
  expect(useLayoutStore.getState().savedLayout.name).toBe("새 이름");
  expect(useLayoutStore.getState().dirty).toBe(true);
  expect(chartWindows(useLayoutStore.getState().layout)[0]!.chartSettings.style).toBe("line");
  expect(sent).toHaveLength(0);
});

test("이름 바꾸기 거절은 이름과 배치 기록·초안을 유지한다", async () => {
  const proposal = deferred<Layout>();
  const commands = setup({ put: () => proposal.promise });
  useLayoutStore.getState().closeWindow(DEFAULT_LAYOUT.windows[2]!.id);
  const renaming = commands.rename("새 이름");
  const rejection = expect(renaming).rejects.toThrow("중복");
  await vi.advanceTimersByTimeAsync(0);
  proposal.reject(new Error("중복"));
  await rejection;
  expect(useLayoutStore.getState().layout.name).toBe("기본");
  expect(useLayoutStore.getState().steps).toHaveLength(1);
  expect(useLayoutStore.getState().dirty).toBe(true);
  expect(sent).toHaveLength(0);
});

test("열지 않은 레이아웃의 이름을 바꾸면 지금 레이아웃은 그대로고 그 레이아웃의 초안 이름과 기준 판도 따라간다", async () => {
  const memory = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
    removeItem: (key: string) => { memory.delete(key); },
  });
  try {
    writeLayoutDraft({ layoutId: "next", baseRevision: 10, body: JSON.stringify({ id: "next", name: "next", placement: {} }), dirty: true, updatedAt: 20 });
    const puts: LayoutInput[] = [];
    await setup({ put: async (value) => { puts.push(value); return { ...value, updatedAt: 200 }; } }).rename("단타", "next");
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({ id: "next", name: "단타" });
    expect(useLayoutStore.getState().layout.name).toBe("기본");
    expect(autosave.savers.layout.baseRevision()).toBe(10);
    const draft = readLayoutDraft("next")!;
    expect(JSON.parse(draft.body)).toMatchObject({ name: "단타", placement: {} });
    expect(draft).toMatchObject({ dirty: true, baseRevision: puts[0]!.revision });
    expect(install).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("열지 않은 레이아웃의 사본은 저장된 배치로 만들고 지금 레이아웃을 바꾸지 않는다", async () => {
  const puts: LayoutInput[] = [];
  useLayoutStore.getState().setStyle(CELL, "line");
  await setup({ put: async (value) => { puts.push(value); return { ...value, updatedAt: 200 }; } }).copy("next", " next 사본 ");
  expect(puts).toHaveLength(1);
  expect(puts[0]).toMatchObject({ id: "copy", name: "next 사본", windows: stored("next").windows });
  expect(install).not.toHaveBeenCalled();
  expect(useLayoutStore.getState().dirty).toBe(true);
});

test("열지 않은 레이아웃을 지우면 그 레이아웃만 지우고 화면은 바꾸지 않는다", async () => {
  const removed: string[] = [];
  await setup({ delete: async (id) => { removed.push(id); } }).delete("next");
  expect(removed).toEqual(["next"]);
  expect(install).not.toHaveBeenCalled();
  expect(useLayoutStore.getState().layout.id).toBe(DEFAULT_LAYOUT.id);
});

test("다른 이름으로 저장은 원본을 서버에 저장하지 않고 현재 초안으로 새 레이아웃을 만들고 원본 초안을 비운다", async () => {
  let copy: LayoutInput | undefined;
  const commands = setup({
    put: async (value) => {
      copy = value;
      return { ...value, updatedAt: 200 };
    },
  });
  useLayoutStore.getState().setPeriod(CELL, "W");
  useLayoutStore.getState().setStyle(CELL, "line");
  await commands.saveAs(" 복기 ");
  expect(sent).toHaveLength(0);
  expect(copy).toMatchObject({ id: "copy", name: "복기", sync: DEFAULT_LAYOUT.sync, placement: DEFAULT_LAYOUT.placement });
  expect(copy?.windows[0]).toMatchObject({ period: "W", chartSettings: { style: "line" } });
  expect(install.mock.calls[0]?.[0].layout.id).toBe("copy");
  expect(install.mock.calls[0]?.[0].dirty).toBe(false);
});

test("기본 배치는 창 목록과 캔버스 배치를 지키고 배치 되돌리기로 돌아온다", () => {
  const previous = { ...DEFAULT_LAYOUT.placement, dock: { root: { kind: "group", id: "all", tabs: DEFAULT_LAYOUT.windows.map((window) => window.id), active: CELL }, floats: [] } } satisfies typeof DEFAULT_LAYOUT.placement;
  useLayoutStore.getState().load({ ...DEFAULT_LAYOUT, placement: previous });
  setup().resetPlacement();
  const changed = useLayoutStore.getState();
  expect(changed.layout.windows).toBe(DEFAULT_LAYOUT.windows);
  expect(changed.layout.placement.canvas).toBe(previous.canvas);
  expect(changed.layout.placement.dock?.root.kind).toBe("split");
  expect(changed.steps).toHaveLength(1);
  changed.undoArrangement();
  expect(useLayoutStore.getState().layout.placement).toBe(previous);
});

test("다른 이름으로 저장은 차트 없는 연동 종목을 새 레이아웃 ID로 이어 쓰고 삭제는 지운 레이아웃의 저장 키를 정리한다", async () => {
  const memory = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
    removeItem: (key: string) => { memory.delete(key); },
  });
  try {
    useLayoutStore.getState().openWindow("program", undefined, { link: "c" });
    useLayoutStore.getState().sendSymbolToLink("c", CELL, { code: "005930" });
    const originalSaved: Layout = {
      ...useLayoutStore.getState().layout,
      windows: useLayoutStore.getState().layout.windows.map(toWireWindow),
      revision: 11,
      updatedAt: 0,
    };
    expect(memory.has(groupSymbolsKey(DEFAULT_LAYOUT.id))).toBe(true);

    const commands = setup({
      get: async (id) => (id === DEFAULT_LAYOUT.id ? originalSaved : stored(id)),
      install: (next) => {
        useLayoutStore.getState().load(next.layout, { savedLayout: next.savedLayout, dirty: next.dirty, hasDraft: next.hasDraft });
        autosave.replaceLayout(next.layout, { baseRevision: next.baseRevision, serverRevision: next.serverRevision, savedAt: next.savedAt, serverCharts: next.serverCharts });
      },
    });
    await commands.saveAs("사본");
    expect(useLayoutStore.getState().layout.id).toBe("copy");
    expect(readGroupSymbols(useLayoutStore.getState().layout)).toEqual({ c: "005930" });
    expect(useLayoutStore.getState().groupSymbols.c).toBe("005930");
    expect(memory.has(groupSymbolsKey("copy"))).toBe(true);

    await commands.delete();
    expect(memory.has(groupSymbolsKey("copy"))).toBe(false);
    expect(memory.has(groupSymbolsKey(DEFAULT_LAYOUT.id))).toBe(true);
    expect(useLayoutStore.getState().groupSymbols.c).toBe("005930");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("다른 이름으로 저장 중 원본 레이아웃이 바뀌어도 저장 시점의 차트 없는 연동 종목 스냅샷을 사본에 유지한다", async () => {
  const memory = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
    removeItem: (key: string) => { memory.delete(key); },
  });
  try {
    const programId = useLayoutStore.getState().openWindow("program", undefined, { link: "c" })!;
    useLayoutStore.getState().sendSymbolToLink("c", CELL, { code: "005930" });
    const putDeferred = deferred<Layout>();
    let capturedBody: LayoutInput | null = null;
    const commands = setup({
      put: (body) => {
        capturedBody = body;
        return putDeferred.promise;
      },
      install: (next) => {
        useLayoutStore.getState().load(next.layout, { savedLayout: next.savedLayout, dirty: next.dirty, hasDraft: next.hasDraft });
        autosave.replaceLayout(next.layout, { baseRevision: next.baseRevision, serverRevision: next.serverRevision, savedAt: next.savedAt, serverCharts: next.serverCharts });
      },
    });
    const saving = commands.saveAs("사본");
    await vi.advanceTimersByTimeAsync(0);
    expect(useLayoutStore.getState().closeWindow(programId)).toBe(true);
    expect(useLayoutStore.getState().groupSymbols.c).toBeUndefined();
    putDeferred.resolve({ ...capturedBody!, updatedAt: 0 });
    await saving;
    expect(useLayoutStore.getState().layout.id).toBe("copy");
    expect(useLayoutStore.getState().groupSymbols.c).toBe("005930");
    expect(readGroupSymbols(useLayoutStore.getState().layout)).toEqual({ c: "005930" });
  } finally {
    vi.unstubAllGlobals();
  }
});

test("다른 이름으로 저장은 거래원 전체 보기 범위를 새 레이아웃 ID로 이어 쓰고 삭제는 지운 레이아웃의 저장 키를 정리한다", async () => {
  const memory = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
    removeItem: (key: string) => { memory.delete(key); },
  });
  try {
    const brokersId = useLayoutStore.getState().openWindow("brokers")!;
    useLayoutStore.getState().setBrokersBoardScope(brokersId, "all");
    expect(memory.has(brokerBoardScopesKey(DEFAULT_LAYOUT.id))).toBe(true);

    const stripBoardScope = (layout: Layout): Layout => ({
      ...layout,
      windows: layout.windows.map((w) => (
        w.kind === "brokers"
          ? {
              id: w.id,
              link: w.link,
              kind: w.kind,
              ...(w.symbol !== undefined ? { symbol: w.symbol } : {}),
              ...(w.view !== undefined ? { view: w.view } : {}),
              ...(w.cards !== undefined ? { cards: w.cards } : {}),
            }
          : w
      )),
    });
    const originalSaved = stripBoardScope({
      ...useLayoutStore.getState().layout,
      windows: useLayoutStore.getState().layout.windows.map(toWireWindow),
      revision: 11,
      updatedAt: 0,
    });

    const putDeferred = deferred<Layout>();
    let capturedBody: LayoutInput | null = null;
    const commands = setup({
      get: async (id) => (id === DEFAULT_LAYOUT.id ? originalSaved : stored(id)),
      put: (body) => {
        capturedBody = body;
        return putDeferred.promise;
      },
      install: (next) => {
        useLayoutStore.getState().load(next.layout, { savedLayout: next.savedLayout, dirty: next.dirty, hasDraft: next.hasDraft });
        autosave.replaceLayout(next.layout, { baseRevision: next.baseRevision, serverRevision: next.serverRevision, savedAt: next.savedAt, serverCharts: next.serverCharts });
      },
    });

    const saving = commands.saveAs("사본");
    await vi.advanceTimersByTimeAsync(0);
    useLayoutStore.getState().setBrokersBoardScope(brokersId, "top");
    putDeferred.resolve(stripBoardScope({ ...capturedBody!, updatedAt: 0 }));
    await saving;

    const copied = useLayoutStore.getState().layout;
    expect(copied.id).toBe("copy");
    expect(readBrokerBoardScopes(copied).get(brokersId)).toBe("all");
    expect(copied.windows.find((w) => w.id === brokersId)).toMatchObject({ kind: "brokers", boardScope: "all" });
    expect(memory.has(brokerBoardScopesKey("copy"))).toBe(true);

    await commands.delete();
    expect(memory.has(brokerBoardScopesKey("copy"))).toBe(false);
    expect(useLayoutStore.getState().layout.id).toBe(DEFAULT_LAYOUT.id);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("nextPresetLayoutName은 이름이 겹치면 숫자를 붙인다", () => {
  expect(nextPresetLayoutName("분석", [{ id: "1", name: "기본", updatedAt: 0 }])).toBe("분석");
  expect(nextPresetLayoutName("기본", [{ id: "1", name: "기본", updatedAt: 0 }])).toBe("기본 2");
  expect(
    nextPresetLayoutName("기본", [
      { id: "1", name: "기본", updatedAt: 0 },
      { id: "2", name: "기본 2", updatedAt: 0 },
    ]),
  ).toBe("기본 3");
});

test("createFromPreset은 현재 초안을 저장하지 않고 새 id로 틀을 저장한다", async () => {
  const created: LayoutInput[] = [];
  useLayoutsStore.setState({ phase: "ready", layouts: [{ id: DEFAULT_LAYOUT.id, name: "기본", updatedAt: 0 }] });
  const commands = setup({
    uuid: () => "preset-default-copy",
    put: async (value) => {
      created.push(value);
      return { ...value, updatedAt: 100 };
    },
    list: async () => [
      { id: DEFAULT_LAYOUT.id, name: "기본", updatedAt: 0 },
      ...(created.length > 0 ? [{ id: "preset-default-copy", name: "기본 2", updatedAt: 100 }] : []),
    ],
  });
  useLayoutStore.getState().setStyle(CELL, "line");

  await commands.createFromPreset("default");

  expect(created).toHaveLength(1);
  expect(created[0]?.id).toBe("preset-default-copy");
  expect(created[0]?.name).toBe("기본 2");
  expect(created[0]?.windows.map((window) => window.kind)).toEqual(["chart", "order", "trades", "program", "watchlist"]);
  expect(install).toHaveBeenCalledOnce();
  expect(install.mock.calls[0]![0].layout.id).toBe("preset-default-copy");
  expect(sent).toHaveLength(0);
  expect(useLayoutsStore.getState().layouts.map((layout) => layout.name)).toEqual(["기본", "기본 2"]);
});

test("layoutCommands의 list와 get은 429 retryAt 뒤 재시도해 성공하고 3연속이면 실패한다", async () => {
  const limited = () => new ApiRequestError("rate_limited", "한도 초과", { reason: "rate_limited", retryAt: Math.ceil(Date.now() / 1000) + 1 });
  try {
    let listCalls = 0;
    vi.spyOn(userData, "fetchLayouts").mockImplementation(async () => {
      listCalls += 1;
      if (listCalls === 1) throw limited();
      return [summary(DEFAULT_LAYOUT.id), summary("retried")];
    });
    const refreshDone = layoutCommands.refresh();
    await vi.advanceTimersByTimeAsync(3_500);
    await refreshDone;
    expect(listCalls).toBe(2);
    expect(useLayoutsStore.getState().layouts.map((l) => l.id)).toEqual([DEFAULT_LAYOUT.id, "retried"]);

    let getCalls = 0;
    vi.spyOn(userData, "fetchLayout").mockImplementation(async () => {
      getCalls += 1;
      throw limited();
    });
    const openErr = layoutCommands.open("retried").catch((e: unknown) => e);
    for (let i = 0; i < 3; i += 1) await vi.advanceTimersByTimeAsync(3_500);
    expect(getCalls).toBe(3);
    expect(await openErr).toBeInstanceOf(ApiRequestError);
  } finally {
    vi.restoreAllMocks();
  }
});
