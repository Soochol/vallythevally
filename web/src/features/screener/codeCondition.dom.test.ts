// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Screen } from "../../api/generated/Screen";
import type { Screens } from "../../api/generated/Screens";
import type { WindowId } from "../../layout/kinds";
import { useCodePanel } from "../../stores/codePanel";
import { useConditionLink, type ConditionLink } from "../../stores/conditionLink";
import { useCustomIndicators, type LibraryEntry } from "../../stores/customIndicators";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { useSelectionStore, visibleToasts } from "../../stores/selection";
import * as script from "../../wasm/script/script.js";
import scriptWasm from "../../wasm/script/script_bg.wasm?url&inline";
import { writeDraft } from "../custom-indicator/panelDrafts";
import { FULL_CONDITIONS, pickCondition } from "../screen-dialog/conditionPick";
import { removeCondition } from "../screen-dialog/screenForm";
import { followCodeConditions } from "./codeCondition";
import { currentCustomContext } from "./customContext";
import { createScreenEditing, type ScreenEditing } from "./screenEditing";

const WINDOW = "code-screener" as WindowId;
const SCREEN = "code-a";
const MINE = "code-mine";
const SIGNALS = "first = close > open\nlast = close < open\nrange = high - low";
const NUMBERS = "range = high - low";

beforeAll(() => {
  vi.resetModules();
  script.initSync({ module: Uint8Array.from(atob(scriptWasm.slice(scriptWasm.indexOf(",") + 1)), (char) => char.charCodeAt(0)) });
});

const entryOf = (source: string, changes: Partial<LibraryEntry> = {}): LibraryEntry => {
  if (source === "") return { id: MINE, name: "새 지표", source, look: { place: null, plots: [] }, revision: 1, definition: null, ...changes };
  const read = script.analyzeIndicator(source);
  if (!read.ok) throw new Error(read.diagnostics[0]!.message);
  return { id: MINE, name: "새 지표", source, look: { place: null, plots: [] }, revision: 1, definition: { name: "새 지표", source, ...read.indicator }, ...changes };
};

const newHigh = { kind: "new_high", period: "D", recentBars: 5, field: "high", n: 200 } as const;
const screenOf = (id: string, count = 1): Screen => ({ id, name: id, markets: [], exclude: [], conditions: Array.from({ length: count }, () => newHigh) });

let stop = () => {};

function opened(count = 1) {
  let stored: Screens = { revision: 1, screens: [screenOf(SCREEN, count), screenOf("code-b")] };
  const puts: Screen[][] = [];
  const ran: Screen[] = [];
  useLayoutStore.setState({ layout: { ...DEFAULT_LAYOUT, windows: [...DEFAULT_LAYOUT.windows, { id: WINDOW, link: null, kind: "screener", screen: SCREEN }] } as never });
  const hub = createScreenEditing({
    screens: {
      watch: (see) => see(stored),
      load: async () => ({ kind: "ok", list: stored }),
      put: async (screens, base) => {
        puts.push(screens);
        stored = { revision: base + 1, screens };
        return { kind: "ok", saved: stored };
      },
    },
    runner: { runs: () => ({}), check: async () => ({ kind: "ready" }), run: async (screen) => void ran.push(screen) },
    indicators: { current: currentCustomContext, subscribe: (listener) => useCustomIndicators.subscribe(listener) },
  });
  const windowed = hub.over({
    get: () => {
      const held = useLayoutStore.getState().layout.windows.find((window) => window.id === WINDOW);
      return held?.kind === "screener" ? held.screen ?? null : null;
    },
    set: (id) => useLayoutStore.getState().setWindowScreen(WINDOW, id),
  });
  stop = followCodeConditions((window): ScreenEditing => (window === null ? hub : windowed));
  return { editing: windowed, puts, ran };
}

const pending: ConditionLink = { window: WINDOW, screen: SCREEN, indicatorId: MINE, line: null, created: true };
const openPending = () => useCodePanel.getState().openCode({ kind: "new", chart: null, beside: WINDOW, indicatorId: MINE }, pending);
const keep = (entry: LibraryEntry) => useCustomIndicators.setState({ status: "ready", entries: [entry] });
const close = async () => {
  useCodePanel.getState().close();
  await Promise.resolve();
};
const lines = (editing: ScreenEditing) => editing.view().chosen!.draft.conditions;
const toasts = () => visibleToasts(useSelectionStore.getState()).map((toast) => toast.text);

beforeEach(() => {
  localStorage.clear();
  useCodePanel.setState({ target: null, resume: false });
  useConditionLink.setState({ link: null, shelved: null, owedSearch: null });
  useCustomIndicators.setState({ status: "ready", entries: [] });
  useSelectionStore.getState().clearToasts();
});

afterEach(() => {
  stop();
  useCodePanel.getState().close();
});

describe("새 조건이 조건이 되는 때", () => {
  it("저장이 끝나면 마지막 맞다·아니다 변수로 한 줄이 되고 그 줄에 잇는다", () => {
    const { editing } = opened();
    openPending();
    keep(entryOf(SIGNALS, { unsaved: "saving" }));
    expect(lines(editing)).toHaveLength(1);
    keep(entryOf(SIGNALS));
    expect(lines(editing)).toHaveLength(2);
    expect(lines(editing)[1]).toMatchObject({ kind: "custom_indicator", indicatorId: MINE, output: { from: "variable", name: "last" } });
    expect(useConditionLink.getState().link).toEqual({ ...pending, line: lines(editing)[1]!.key });
    expect(useConditionLink.getState().owedSearch).toMatchObject({ window: WINDOW, screen: SCREEN });
  });

  it("종류를 바꾸던 줄이 있으면 그 줄을 대신한다", () => {
    const { editing } = opened(2);
    const replaces = lines(editing)[0]!;
    useCodePanel.getState().openCode({ kind: "new", chart: null, beside: WINDOW, indicatorId: MINE }, { ...pending, created: false, replaces });
    keep(entryOf(SIGNALS));
    expect(lines(editing).map((line) => line.kind)).toEqual(["custom_indicator", "new_high"]);
  });

  it("대신할 줄이 그 사이 다른 조건이 됐으면 건드리지 않는다", () => {
    const { editing } = opened();
    const replaces = lines(editing)[0]!;
    editing.edit((draft) => ({ ...draft, conditions: draft.conditions.map((line) => ({ ...line, period: "W" }) as typeof line) }));
    useCodePanel.getState().openCode({ kind: "new", chart: null, beside: WINDOW, indicatorId: MINE }, { ...pending, created: false, replaces });
    keep(entryOf(SIGNALS));
    expect(lines(editing).map((line) => line.kind)).toEqual(["new_high", "custom_indicator"]);
  });

  it("대신할 줄을 지웠으면 새 줄로 넣는다", () => {
    const { editing } = opened(2);
    const replaces = lines(editing)[0]!;
    editing.edit((draft) => removeCondition(draft, replaces.key));
    useCodePanel.getState().openCode({ kind: "new", chart: null, beside: WINDOW, indicatorId: MINE }, { ...pending, created: false, replaces });
    keep(entryOf(SIGNALS));
    expect(lines(editing).map((line) => line.kind)).toEqual(["new_high", "custom_indicator"]);
  });

  it.each([
    ["숫자 변수만 있는 코드", () => entryOf(NUMBERS)],
    ["찾기에 쓸 수 없는 코드", () => entryOf(SIGNALS, { definition: { ...entryOf(SIGNALS).definition!, unscreenable: "이 코드로는 찾을 수 없습니다" } })],
  ])("%s는 조건이 되지 않고, 닫으면 다시 열 수 있게 둔다", async (_, entry) => {
    const { editing } = opened();
    openPending();
    keep(entry());
    expect(lines(editing)).toHaveLength(1);
    await close();
    expect(lines(editing)).toHaveLength(1);
    expect(useConditionLink.getState().shelved).toEqual(pending);
  });

  it("저장을 기다리는 사이에 닫아도 조건이 된다", async () => {
    const { editing } = opened();
    openPending();
    keep(entryOf(SIGNALS, { unsaved: "saving" }));
    await close();
    expect(lines(editing)).toHaveLength(2);
    expect(useConditionLink.getState().shelved).toBeNull();
  });

  it("아무것도 쓰지 않고 닫으면 남는 것이 없다", async () => {
    const { editing } = opened();
    openPending();
    await close();
    expect(lines(editing)).toHaveLength(1);
    expect(useConditionLink.getState()).toMatchObject({ link: null, shelved: null });
  });

  it("맞은 적이 없는 쓰다 만 코드는 닫으면 다시 열 수 있게 둔다", async () => {
    opened();
    openPending();
    writeDraft(MINE, { source: "signal = close >", over: "" });
    keep(entryOf(""));
    await close();
    expect(useConditionLink.getState().shelved).toEqual(pending);
  });

  it("조건이 열 개면 넣지 않고 알린다", () => {
    const { editing } = opened(10);
    openPending();
    keep(entryOf(SIGNALS));
    expect(lines(editing)).toHaveLength(10);
    expect(useConditionLink.getState().link).toBeNull();
    expect(toasts()).toContain(FULL_CONDITIONS);
  });

  it("조건식을 바꾸면 잇기를 끊고 다른 조건식에는 넣지 않는다", async () => {
    const { editing } = opened();
    openPending();
    editing.choose("code-b");
    await Promise.resolve();
    expect(useConditionLink.getState().link).toBeNull();
    keep(entryOf(SIGNALS));
    expect(lines(editing)).toHaveLength(1);
    editing.choose(SCREEN);
    expect(lines(editing)).toHaveLength(1);
  });

  it("조건이 되기 전의 줄은 찾기와 저장에 들어가지 않는다", async () => {
    const { editing, puts, ran } = opened();
    openPending();
    keep(entryOf(NUMBERS));
    expect(editing.view().chosen!.dirty).toBe(false);
    await editing.run();
    expect(ran[0]!.conditions).toEqual([newHigh]);
    editing.edit((draft) => ({ ...draft, name: "바꾼 이름" }));
    await editing.save();
    expect(puts[0]![0]!.conditions).toEqual([newHigh]);
  });

  it("조건이 된 뒤 코드를 모두 지우고 닫으면 그 줄도 뺀다", async () => {
    const { editing } = opened();
    openPending();
    keep(entryOf(SIGNALS));
    keep(entryOf(""));
    await close();
    expect(lines(editing)).toHaveLength(1);
  });

  it("코드가 남은 지표는 닫아도 지워도 조건 줄을 그대로 둔다", async () => {
    const { editing } = opened();
    openPending();
    keep(entryOf(SIGNALS));
    useCustomIndicators.setState({ entries: [] });
    await close();
    expect(lines(editing)).toHaveLength(2);
  });
});

describe("이어 쓰기", () => {
  const addMine = (editing: ScreenEditing) => editing.edit((draft) => {
    const picked = pickCondition(draft, { add: "D" }, { entry: useCustomIndicators.getState().entries[0]! });
    return picked.ok ? picked.draft : draft;
  });

  it("새 조건 줄이 있는 동안 그 지표를 손으로 넣으면 한 줄만 두고 그 줄에 잇는다", () => {
    const { editing } = opened();
    openPending();
    keep(entryOf(NUMBERS));
    addMine(editing);
    keep(entryOf(SIGNALS));
    expect(lines(editing)).toHaveLength(2);
    expect(useConditionLink.getState().link?.line).toBe(editing.view().chosen!.draft.conditions[1]!.key);
  });

  it("그 지표를 손으로 조건에 넣으면 남긴 것을 버리고, 그 줄을 지워도 되살리지 않는다", async () => {
    const { editing } = opened();
    openPending();
    keep(entryOf(NUMBERS));
    await close();
    expect(useConditionLink.getState().shelved).toEqual(pending);
    keep(entryOf(SIGNALS));
    addMine(editing);
    expect(lines(editing)).toHaveLength(2);
    expect(useConditionLink.getState().shelved).toBeNull();
    editing.edit((draft) => removeCondition(draft, draft.conditions[1]!.key));
    expect(useConditionLink.getState().shelved).toBeNull();
  });

});
