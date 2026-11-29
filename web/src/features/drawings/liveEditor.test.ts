import { afterEach, expect, test } from "vitest";
import type { ToolContext } from "../../chart/drawings/toolSpec";
import { hlineDefaults } from "../../chart/drawings/tools/hline";
import { positionDefaults } from "../../chart/drawings/tools/position";
import type { DrawingBody } from "../../chart/drawings/types";
import { windowId } from "../../layout/kinds";
import { cellDrawing, useDrawingSession } from "../../stores/drawingSession";
import {
  applyEditorPatch,
  applyEditorPoint,
  createDrawingEditor,
  keepDrawingEditor,
  meaningfulText,
  revertDrawingEditor,
  switchEditorKind,
  type LiveEditorEnv,
} from "./liveEditor";

const CELL = windowId("cell-0");

const baseCtx: ToolContext = {
  toScreen: (p) => (p.t < 0 ? null : { x: p.t / 10, y: 500 - p.price }),
  fromScreen: (s) => ({ t: s.x * 10, price: 500 - s.y }),
  xOf: (t) => (t < 0 ? null : t / 10),
  yOf: (price) => 500 - price,
  timeAt: (x) => x * 10,
  priceAt: (y) => 500 - y,
  shiftBars: (t, n) => t + n * 60,
  barsBetween: () => null,
  barsIn: () => [],
  period: "D",
  fineBarsIn: () => ({ kind: "loading" }),
  paneWidth: 800,
  paneHeight: 500,
  formatPrice: (p) => `${p}`,
  formatTime: (t) => `t${t}`,
  logScale: false,
};

function makeHline(overrides: Partial<DrawingBody> = {}): DrawingBody {
  const defaults = hlineDefaults();
  return {
    id: "d-1",
    symbol: "005930",
    tool: "hline",
    points: [{ t: 1000, price: 100 }],
    text: null,
    style: { ...defaults, line: { ...defaults.line, color: "$draw", width: 2 } },
    locked: false,
    hidden: false,
    periods: ["D"],
    z: 1,
    group: null,
    scope: { kind: "symbol" },
    revision: 1,
    ...overrides,
  };
}

function makeEnv(initial: DrawingBody) {
  let stored: DrawingBody | null = initial;
  const commits: { before: DrawingBody; after: DrawingBody }[] = [];
  const histories: { before: DrawingBody; after: DrawingBody }[] = [];
  const remembered: { tool: DrawingBody["tool"]; style: unknown }[] = [];
  let conflicts = 0;
  let focuses = 0;

  const env: LiveEditorEnv = {
    current: (symbol, id) => (stored && stored.symbol === symbol && stored.id === id ? stored : null),
    commitLive: (_cellId, before, after) => {
      commits.push({ before, after });
      stored = { ...after, revision: after.revision + 1 };
      return true;
    },
    recordHistory: (_cellId, before, after) => {
      histories.push({ before, after });
      return true;
    },
    toolContext: () => baseCtx,
    rememberStyle: (tool, style) => {
      remembered.push({ tool, style });
    },
    showConflict: () => {
      conflicts += 1;
    },
    focus: () => {
      focuses += 1;
    },
  };

  return {
    env,
    stored: () => stored,
    setStored: (next: DrawingBody | null) => {
      stored = next;
    },
    commits,
    histories,
    remembered,
    conflicts: () => conflicts,
    focuses: () => focuses,
  };
}

function openSession(body: DrawingBody, kind: "settings" | "text" = "settings") {
  useDrawingSession.getState().patchCell(CELL, { editor: createDrawingEditor(kind, body) });
}

afterEach(() => {
  useDrawingSession.getState().clearCells();
});

test("즉시 반영은 히스토리를 쌓지 않고 닫을 때 한 번의 undo 항목과 스타일 기억을 남긴다", () => {
  const initial = makeHline();
  const harness = makeEnv(initial);
  openSession(initial);

  const styled = { ...hlineDefaults(), line: { ...hlineDefaults().line, color: "#224466", width: 4 } };
  expect(applyEditorPatch(CELL, { style: styled }, harness.env)).toBe(true);
  expect(applyEditorPoint(CELL, 0, { price: 150 }, harness.env)).toBe(true);
  expect(applyEditorPatch(CELL, { periods: null }, harness.env)).toBe(true);
  expect(applyEditorPatch(CELL, { text: "지지선" }, harness.env)).toBe(true);

  expect(harness.commits).toHaveLength(4);
  expect(harness.histories).toHaveLength(0);
  expect(harness.remembered).toHaveLength(0);
  expect(harness.stored()).toMatchObject({
    style: styled,
    points: [{ t: 1000, price: 150 }],
    periods: null,
    text: "지지선",
  });

  keepDrawingEditor(CELL, true, harness.env);
  expect(cellDrawing(useDrawingSession.getState(), CELL).editor).toBeNull();
  expect(harness.histories).toHaveLength(1);
  expect(harness.histories[0]!.before).toEqual(initial);
  expect(harness.histories[0]!.after).toMatchObject({
    style: styled,
    points: [{ t: 1000, price: 150 }],
    periods: null,
    text: "지지선",
  });
  expect(harness.remembered).toEqual([{ tool: "hline", style: styled }]);
  expect(harness.focuses()).toBe(1);

  keepDrawingEditor(CELL, true, harness.env);
  expect(harness.histories).toHaveLength(1);
});

test("변경 없이 닫거나 원래 값으로 되돌린 뒤 닫으면 히스토리와 스타일 기억을 남기지 않는다", () => {
  const initial = makeHline();
  const harness = makeEnv(initial);
  openSession(initial);
  keepDrawingEditor(CELL, true, harness.env);
  expect(harness.commits).toHaveLength(0);
  expect(harness.histories).toHaveLength(0);
  expect(harness.remembered).toHaveLength(0);

  openSession(initial);
  applyEditorPatch(CELL, { text: "임시" }, harness.env);
  applyEditorPatch(CELL, { text: null }, harness.env);
  keepDrawingEditor(CELL, true, harness.env);
  expect(harness.commits).toHaveLength(2);
  expect(harness.histories).toHaveLength(0);
  expect(harness.remembered).toHaveLength(0);
});

test("스타일이 바뀌지 않은 편집은 닫을 때 히스토리만 남기고 마지막 스타일을 덮어쓰지 않는다", () => {
  const initial = makeHline();
  const harness = makeEnv(initial);
  openSession(initial);
  applyEditorPatch(CELL, { text: "메모" }, harness.env);
  keepDrawingEditor(CELL, true, harness.env);
  expect(harness.histories).toHaveLength(1);
  expect(harness.remembered).toHaveLength(0);
});

test("Esc 되돌리기는 원래 값으로 즉시 복구하고 히스토리와 스타일 기억을 남기지 않는다", () => {
  const initial = makeHline();
  const harness = makeEnv(initial);
  openSession(initial);

  const styled = { ...hlineDefaults(), line: { ...hlineDefaults().line, color: "#ff0000", width: 5 } };
  applyEditorPatch(CELL, { style: styled }, harness.env);
  applyEditorPatch(CELL, { text: "취소될 메모" }, harness.env);
  expect(harness.commits).toHaveLength(2);

  revertDrawingEditor(CELL, harness.env);
  expect(cellDrawing(useDrawingSession.getState(), CELL).editor).toBeNull();
  expect(harness.commits).toHaveLength(3);
  expect(harness.stored()).toMatchObject({ style: initial.style, text: null });
  expect(harness.histories).toHaveLength(0);
  expect(harness.remembered).toHaveLength(0);
  expect(harness.focuses()).toBe(1);
});

test("공백뿐인 글자는 draft에 유지하면서 저장 본문에는 null로 반영한다", () => {
  expect(meaningfulText("   ")).toBeNull();
  expect(meaningfulText("  메모  ")).toBe("  메모  ");

  const initial = makeHline({ text: "기존" });
  const harness = makeEnv(initial);
  openSession(initial, "text");

  expect(applyEditorPatch(CELL, { text: "   " }, harness.env)).toBe(true);
  const editor = cellDrawing(useDrawingSession.getState(), CELL).editor;
  expect(editor?.draft.text).toBe("   ");
  expect(editor?.committed.text).toBeNull();
  expect(harness.stored()?.text).toBeNull();
  expect(harness.commits).toHaveLength(1);

  expect(applyEditorPatch(CELL, { text: "    " }, harness.env)).toBe(true);
  expect(harness.commits).toHaveLength(1);
  expect(cellDrawing(useDrawingSession.getState(), CELL).editor?.draft.text).toBe("    ");
});

test("applyEditorPoint는 잘못된 숫자를 무시하고 유효한 좌표에는 도구의 setPoint 제약을 즉시 적용한다", () => {
  const initial = makeHline({
    tool: "long",
    style: positionDefaults(),
    points: [
      { t: 1000, price: 200 },
      { t: 1600, price: 260 },
      { t: 1600, price: 150 },
    ],
  });
  const harness = makeEnv(initial);
  openSession(initial);

  expect(applyEditorPoint(CELL, 1, { price: Number.NaN }, harness.env)).toBe(false);
  expect(applyEditorPoint(CELL, 1, { price: Number.POSITIVE_INFINITY }, harness.env)).toBe(false);
  expect(applyEditorPoint(CELL, 1, { t: Number.MAX_SAFE_INTEGER + 1 }, harness.env)).toBe(false);
  expect(harness.commits).toHaveLength(0);

  expect(applyEditorPoint(CELL, 1, { price: 120 }, harness.env)).toBe(true);
  expect(harness.stored()?.points[1]).toEqual({ t: 1600, price: 200 });

  expect(applyEditorPoint(CELL, 1, { t: 900 }, harness.env)).toBe(true);
  expect(harness.stored()?.points[1]!.t).toBeGreaterThan(1000);
});

test("글자 편집에서 세부 설정으로 전환해도 세션 원본과 누적 커밋이 유지된다", () => {
  const initial = makeHline({ text: null });
  const harness = makeEnv(initial);
  openSession(initial, "text");

  applyEditorPatch(CELL, { text: "배당" }, harness.env);
  switchEditorKind(CELL, "settings");
  const switched = cellDrawing(useDrawingSession.getState(), CELL).editor;
  expect(switched?.kind).toBe("settings");
  expect(switched?.original).toEqual(initial);
  expect(switched?.committed.text).toBe("배당");

  const styled = { ...hlineDefaults(), line: { ...hlineDefaults().line, width: 5 } };
  applyEditorPatch(CELL, { style: styled }, harness.env);

  revertDrawingEditor(CELL, harness.env);
  expect(harness.stored()).toMatchObject({ text: null, style: initial.style });
  expect(harness.histories).toHaveLength(0);

  const second = harness.stored()!;
  openSession(second, "text");
  applyEditorPatch(CELL, { text: "배당" }, harness.env);
  switchEditorKind(CELL, "settings");
  applyEditorPatch(CELL, { style: styled }, harness.env);
  keepDrawingEditor(CELL, true, harness.env);
  expect(harness.histories).toHaveLength(1);
  expect(harness.histories[0]!.before).toEqual(second);
  expect(harness.histories[0]!.after).toMatchObject({ text: "배당", style: styled });
});

test("다른 탭에서 바뀐 드로잉은 충돌 토스트를 띄우고 덮어쓰지 않은 채 닫는다", () => {
  const initial = makeHline();
  const harness = makeEnv(initial);
  openSession(initial);

  const remote = { ...initial, text: "다른 탭 수정", revision: 99 };
  harness.setStored(remote);

  expect(applyEditorPatch(CELL, { text: "내 수정" }, harness.env)).toBe(false);
  expect(harness.conflicts()).toBe(1);
  expect(harness.commits).toHaveLength(0);
  expect(harness.stored()).toEqual(remote);
  expect(cellDrawing(useDrawingSession.getState(), CELL).editor).toBeNull();
  expect(harness.focuses()).toBe(1);

  openSession(remote);
  applyEditorPatch(CELL, { text: "로컬 변경" }, harness.env);
  const newerRemote = { ...remote, text: "더 최신 원격", revision: 200 };
  harness.setStored(newerRemote);
  revertDrawingEditor(CELL, harness.env);
  expect(harness.conflicts()).toBe(2);
  expect(harness.stored()).toEqual(newerRemote);
  expect(cellDrawing(useDrawingSession.getState(), CELL).editor).toBeNull();
});
