import { expect, test } from "vitest";
import { defaultDock } from "../../layout/dock/fit";
import { detachWindow, LAST_DOCKED_NOTICE, putTabInFloat } from "../../layout/dock/floats";
import { drawDock, layoutDock, type DockSpace, type Edge } from "../../layout/dock/geometry";
import { listGroups } from "../../layout/dock/tree";
import { windowId, type WindowKind, type WindowRef } from "../../layout/kinds";
import type { DockNode, DockPlacement } from "../../layout/placement";
import { ADD_FLOAT_TAB_LABEL, ADD_GROUP_TAB_LABEL, blockedMessage, evaluateDock, REORDER_TAB_LABEL, type DockCommand } from "./dockCommands";

const chart = windowId("chart");
const screener = windowId("screener");
const watchlist = windowId("watchlist");
const refs = [{ id: chart, kind: "chart" }, { id: watchlist, kind: "watchlist" }, { id: screener, kind: "screener" }] satisfies [WindowRef, ...WindowRef[]];
const dock = defaultDock(refs);
const space: DockSpace = { area: { w: 1256, h: 500 }, gap: 6, windows: refs };

test("나눈 결과의 최소 크기와 빈 묶음 정리를 미리 보기에 반영한다", () => {
  const plan = evaluateDock(dock, { kind: "group-edge", window: screener, group: "g1", edge: "bottom" }, space);
  if (plan.kind !== "change") throw new Error("나눌 수 있는 자리를 거절했습니다");
  expect(plan.rect.h).toBe(247);
  expect(plan.rect).toEqual(layoutDock(plan.dock.root, space.area, space.gap).groups.find(({ group }) => group.tabs.includes(screener))?.rect);
  const merged = evaluateDock(plan.dock, { kind: "tab", window: screener, group: "g2" }, space);
  if (merged.kind !== "change") throw new Error("다른 묶음으로 옮기지 못했습니다");
  expect(layoutDock(merged.dock.root, space.area, space.gap).groups).toHaveLength(2);
});

test("작업 영역 가장자리의 미리 보기는 전체 폭이고 작은 자리는 이유와 함께 거절한다", () => {
  const plan = evaluateDock(dock, { kind: "area-edge", window: screener, edge: "bottom" }, space);
  if (plan.kind !== "change") throw new Error("전체 아래를 나누지 못했습니다");
  expect(plan.rect.w).toBe(space.area.w);
  const small = evaluateDock(dock, { kind: "group-edge", window: screener, group: "g1", edge: "bottom" }, { ...space, area: { w: 1256, h: 240 } });
  expect(small).toMatchObject({
    kind: "blocked",
    label: "높이 6px 부족",
    hint: { shortage: { w: 0, h: 6 }, openEdges: ["left", "right"], sub: "왼쪽·오른쪽 가능 · 가운데는 탭", scope: "group" },
  });
});

test("같은 순서로 넣기와 하나뿐인 탭의 자기 묶음 나누기는 변경이 아니다", () => {
  expect(evaluateDock(dock, { kind: "tab", window: screener, group: "g2", at: 1 }, space)).toEqual({ kind: "unchanged" });
  expect(evaluateDock(dock, { kind: "group-edge", window: chart, group: "g1", edge: "left" }, space)).toEqual({ kind: "unchanged" });
  const reordered = evaluateDock(dock, { kind: "tab", window: screener, group: "g2", at: 0 }, space);
  if (reordered.kind !== "change") throw new Error("탭 순서를 바꾸지 못했습니다");
  expect(reordered.label).toBe(REORDER_TAB_LABEL);
  expect(layoutDock(reordered.dock.root, space.area, space.gap).groups[1]?.group.tabs).toEqual([screener, watchlist]);
});

const ref = (id: string, kind: WindowKind): WindowRef => ({ id: windowId(id), kind });
const leaf = (id: string, tabs: string[]): DockNode => ({ kind: "group", id, tabs: tabs.map(windowId), active: windowId(tabs[0] ?? "") });
const levelRefs = [ref("a", "watchlist"), ref("b", "watchlist"), ref("c", "chart"), ref("c2", "watchlist")];
const levelSpace: DockSpace = { area: { w: 1416, h: 748 }, gap: 6, windows: levelRefs };
const levelDock: DockPlacement = { root: { kind: "split", dir: "row", ratio: 0.5, first: { kind: "split", dir: "column", ratio: 0.5, first: leaf("gA", ["a"]), second: leaf("gB", ["b"]) }, second: leaf("gC", ["c", "c2"]) }, floats: [] };

test("단계 순번마다 단계 사각형·단계 목록·문구를 돌려준다", () => {
  const inner = evaluateDock(levelDock, { kind: "group-edge", window: windowId("c2"), group: "gA", edge: "right", level: 0 }, levelSpace);
  const outer = evaluateDock(levelDock, { kind: "group-edge", window: windowId("c2"), group: "gA", edge: "right", level: 1 }, levelSpace);
  if (inner.kind !== "change" || outer.kind !== "change") throw new Error("나눌 수 있는 단계를 거절했습니다");
  expect(inner.label).toBe("오른쪽에 나눠 놓기");
  expect(outer.label).toBe("묶음 2개 전체 오른쪽에 나눠 놓기");
  expect(inner.levels?.steps).toEqual([{ kind: "group", groupCount: 1 }, { kind: "split", groupCount: 2 }]);
  expect([inner.levels?.current, outer.levels?.current]).toEqual([0, 1]);
  expect(inner.levels?.rect.h).toBe(371);
  expect(outer.levels?.rect.h).toBe(748);
  expect(outer.rect.h).toBe(748);
  expect(inner.rect.h).toBe(371);
});

test("단계 순번이 단계 수를 넘으면 가장 바깥 단계로 본다", () => {
  const plan = evaluateDock(levelDock, { kind: "group-edge", window: windowId("c2"), group: "gA", edge: "right", level: 9 }, levelSpace);
  expect(plan).toMatchObject({ kind: "change", label: "묶음 2개 전체 오른쪽에 나눠 놓기" });
});

test("화면 전체 가장자리는 문구에 화면 전체를 붙이고 단계 목록의 마지막이 지금 단계다", () => {
  const plan = evaluateDock(levelDock, { kind: "area-edge", window: windowId("c2"), edge: "bottom", group: "gB" }, levelSpace);
  if (plan.kind !== "change") throw new Error("전체 아래를 나누지 못했습니다");
  expect(plan.label).toBe("화면 전체 아래에 나눠 놓기");
  expect(plan.levels).toMatchObject({ steps: [{ kind: "group" }, { kind: "area" }], current: 1, rect: { x: 0, y: 0, w: 1416, h: 748 } });
  expect(evaluateDock(levelDock, { kind: "area-edge", window: windowId("c2"), edge: "bottom" }, levelSpace)).toMatchObject({ kind: "change", label: "화면 전체 아래에 나눠 놓기" });
});

test("바깥 단계가 들어가지 않으면 그 단계 사각형과 함께 거절한다", () => {
  const plan = evaluateDock(levelDock, { kind: "group-edge", window: windowId("c2"), group: "gA", edge: "right", level: 1 }, { ...levelSpace, area: { w: 300, h: 748 } });
  expect(plan).toMatchObject({
    kind: "blocked",
    label: "폭 432px 부족",
    levels: { current: 1 },
    hint: { shortage: { w: 432, h: 0 }, openEdges: [], sub: "나눌 자리 없음 · 가운데는 탭", scope: "split" },
  });
});

test("부족한 축에 따라 높이·폭·둘 다 부족 문구를 명사형으로 만들고 경계 1px로 허용 여부를 가른다", () => {
  const book = windowId("book");
  const order = windowId("order");
  const trades = windowId("trades");
  const bothRefs: WindowRef[] = [
    { id: chart, kind: "chart" },
    { id: trades, kind: "trades" },
    { id: order, kind: "order" },
    { id: book, kind: "book" },
  ];
  const bothDock: DockPlacement = {
    root: {
      kind: "split",
      dir: "row",
      ratio: 0.5,
      first: { kind: "split", dir: "column", ratio: 0.3, first: leaf("gTrades", ["trades"]), second: leaf("gOrder", ["order", "book"]) },
      second: leaf("gChart", ["chart"]),
    },
    floats: [],
  };
  const cases: { layout: DockPlacement; command: DockCommand; base: DockSpace; label: string }[] = [
    { layout: dock, command: { kind: "group-edge", window: screener, group: "g1", edge: "bottom" }, base: { ...space, area: { w: 1256, h: 240 } }, label: "높이 6px 부족" },
    { layout: dock, command: { kind: "group-edge", window: screener, group: "g1", edge: "right" }, base: { ...space, area: { w: 700, h: 500 } }, label: "폭 92px 부족" },
    { layout: bothDock, command: { kind: "group-edge", window: book, group: "gTrades", edge: "right" }, base: { area: { w: 600, h: 808 }, gap: 8, windows: bothRefs }, label: "폭 116px·높이 340px 부족" },
  ];

  for (const { layout, command, base, label } of cases) {
    const plan = evaluateDock(drawDock(layout, base).dock, command, base);
    if (plan.kind !== "blocked") throw new Error("막혀야 하는 자리가 허용되었습니다");
    expect(plan.label).toBe(label);
    const { w: sw, h: sh } = plan.hint!.shortage;
    if (sw > 0) {
      const minusW: DockSpace = { ...base, area: { w: base.area.w + sw - 1, h: base.area.h + sh } };
      expect(evaluateDock(drawDock(layout, minusW).dock, command, minusW)).toMatchObject({ kind: "blocked", hint: { shortage: { w: 1, h: 0 } } });
    }
    if (sh > 0) {
      const minusH: DockSpace = { ...base, area: { w: base.area.w + sw, h: base.area.h + sh - 1 } };
      expect(evaluateDock(drawDock(layout, minusH).dock, command, minusH)).toMatchObject({ kind: "blocked", hint: { shortage: { w: 0, h: 1 } } });
    }
    const fit: DockSpace = { ...base, area: { w: base.area.w + sw, h: base.area.h + sh } };
    expect(evaluateDock(drawDock(layout, fit).dock, command, fit).kind).toBe("change");
  }
});

test("둘째 줄은 열린 방향과 가운데 탭 가능 여부를 정확히 나누고 자기 묶음이면 가운데는 탭을 뺀다", () => {
  const otherOpen = evaluateDock(dock, { kind: "group-edge", window: screener, group: "g1", edge: "bottom" }, { ...space, area: { w: 1256, h: 240 } });
  const otherNone = evaluateDock(dock, { kind: "group-edge", window: screener, group: "g1", edge: "bottom" }, { ...space, area: { w: 700, h: 240 } });
  const ownOpen = evaluateDock(dock, { kind: "group-edge", window: screener, group: "g2", edge: "bottom" }, { ...space, area: { w: 1256, h: 240 } });
  const ownNone = evaluateDock(dock, { kind: "group-edge", window: screener, group: "g2", edge: "bottom" }, { ...space, area: { w: 700, h: 240 } });
  const singleGroupDock: DockPlacement = { root: leaf("g1", ["chart", "screener"]), floats: [] };
  const singleGroupArea = evaluateDock(singleGroupDock, { kind: "area-edge", window: screener, edge: "bottom" }, { ...space, area: { w: 1256, h: 240 } });

  if (otherOpen.kind !== "blocked" || otherNone.kind !== "blocked" || ownOpen.kind !== "blocked" || ownNone.kind !== "blocked" || singleGroupArea.kind !== "blocked") {
    throw new Error("막혀야 하는 자리가 허용되었습니다");
  }
  expect(otherOpen.hint?.sub).toBe("왼쪽·오른쪽 가능 · 가운데는 탭");
  expect(otherNone.hint?.sub).toBe("나눌 자리 없음 · 가운데는 탭");
  expect(ownOpen.hint?.sub).toBe("왼쪽·오른쪽 가능");
  expect(ownNone.hint?.sub).toBe("나눌 자리 없음");
  expect(singleGroupArea.hint?.sub).toBe("왼쪽·오른쪽 가능");
  expect(blockedMessage(otherOpen)).toBe("높이 6px 부족 · 왼쪽·오른쪽 가능 · 가운데는 탭");
  expect(blockedMessage(ownOpen)).toBe("높이 6px 부족 · 왼쪽·오른쪽 가능");
  expect(blockedMessage({ kind: "blocked", rect: { x: 0, y: 0, w: 100, h: 100 }, label: "마지막 도킹 창" })).toBe("마지막 도킹 창");
});

test("openEdges는 실제로 evaluateDock이 change를 돌려주는 방향 집합과 언제나 같다", () => {
  const book = windowId("book");
  const order = windowId("order");
  const fullRefs: WindowRef[] = [
    { id: chart, kind: "chart" },
    { id: book, kind: "book" },
    { id: order, kind: "order" },
    { id: screener, kind: "screener" },
  ];
  const wide1440: DockSpace = { area: { w: 1310, h: 808 }, gap: 8, windows: fullRefs };
  const soleTabDock: DockPlacement = {
    root: {
      kind: "split",
      dir: "row",
      ratio: 0.45,
      first: leaf("gChart", ["chart"]),
      second: {
        kind: "split",
        dir: "row",
        ratio: 0.4,
        first: leaf("gBook", ["book"]),
        second: { kind: "split", dir: "column", ratio: 0.78, first: leaf("gOrder", ["order"]), second: leaf("gScr", ["screener"]) },
      },
    },
    floats: [],
  };
  const multiTabDock: DockPlacement = {
    root: { kind: "split", dir: "row", ratio: 0.5, first: leaf("gChart", ["chart", "screener"]), second: leaf("gLadder", ["book", "order"]) },
    floats: [],
  };
  const edges: readonly Edge[] = ["left", "right", "top", "bottom"];

  const checks: { layout: DockPlacement; at: DockSpace; make: (edge: Edge) => DockCommand; blockedEdge: Edge }[] = [
    { layout: soleTabDock, at: wide1440, blockedEdge: "bottom", make: (edge) => ({ kind: "group-edge", window: book, group: "gOrder", edge, level: 0 }) },
    { layout: soleTabDock, at: wide1440, blockedEdge: "bottom", make: (edge) => ({ kind: "area-edge", window: book, edge, group: "gOrder" }) },
    { layout: multiTabDock, at: wide1440, blockedEdge: "bottom", make: (edge) => ({ kind: "group-edge", window: book, group: "gLadder", edge, level: 0 }) },
    { layout: dock, at: { ...space, area: { w: 1256, h: 240 } }, blockedEdge: "bottom", make: (edge) => ({ kind: "group-edge", window: screener, group: "g1", edge, level: 0 }) },
    { layout: dock, at: { ...space, area: { w: 700, h: 240 } }, blockedEdge: "bottom", make: (edge) => ({ kind: "group-edge", window: screener, group: "g1", edge, level: 0 }) },
    { layout: dock, at: { ...space, area: { w: 700, h: 500 } }, blockedEdge: "right", make: (edge) => ({ kind: "area-edge", window: screener, edge, group: "g1" }) },
  ];

  for (const { layout, at, make, blockedEdge } of checks) {
    const blocked = evaluateDock(layout, make(blockedEdge), at);
    if (blocked.kind !== "blocked") throw new Error("막혀야 하는 자리가 허용되었습니다");
    const actualOpen = edges.filter((edge) => evaluateDock(layout, make(edge), at).kind === "change");
    expect(blocked.hint?.openEdges).toEqual(actualOpen);
  }
});

test("하나뿐인 탭을 다른 묶음에 끌다 막히면 미리보기 사각형은 지금 화면의 대상 묶음 자리다", () => {
  const book = windowId("book");
  const order = windowId("order");
  const refs3: WindowRef[] = [{ id: chart, kind: "chart" }, { id: book, kind: "book" }, { id: order, kind: "order" }];
  const at: DockSpace = { area: { w: 1310, h: 808 }, gap: 8, windows: refs3 };
  const layout: DockPlacement = {
    root: {
      kind: "split",
      dir: "row",
      ratio: 0.45,
      first: leaf("gChart", ["chart"]),
      second: { kind: "split", dir: "row", ratio: 0.5, first: leaf("gBook", ["book"]), second: leaf("gOrder", ["order"]) },
    },
    floats: [],
  };
  const onScreenOrder = layoutDock(layout.root, at.area, at.gap).groups.find(({ group }) => group.id === "gOrder")!.rect;
  const plan = evaluateDock(layout, { kind: "group-edge", window: book, group: "gOrder", edge: "bottom", level: 0 }, at);
  if (plan.kind !== "blocked") throw new Error("10호가를 호가주문 아래에 놓는 자리가 막히지 않았습니다");
  expect(plan.label).toBe("높이 340px 부족");
  expect(plan.hint).toEqual({
    shortage: { w: 0, h: 340 },
    openEdges: ["left", "right"],
    sub: "왼쪽·오른쪽 가능 · 가운데는 탭",
    scope: "group",
  });
  expect(plan.rect).toEqual(onScreenOrder);
  expect(plan.levels?.rect).toEqual(onScreenOrder);

  const soleSplitDock: DockPlacement = {
    root: {
      kind: "split",
      dir: "row",
      ratio: 0.4,
      first: { kind: "split", dir: "column", ratio: 0.5, first: leaf("gA", ["a"]), second: leaf("gB", ["b"]) },
      second: { kind: "split", dir: "row", ratio: 0.5, first: leaf("gC", ["c"]), second: leaf("gS", ["c2"]) },
    },
    floats: [],
  };
  const splitBlocked = evaluateDock(soleSplitDock, { kind: "group-edge", window: windowId("c2"), group: "gA", edge: "right", level: 1 }, { ...levelSpace, area: { w: 700, h: 400 } });
  if (splitBlocked.kind !== "blocked") throw new Error("바깥 split 단계가 막히지 않았습니다");
  const boxes = layoutDock(soleSplitDock.root, { w: 700, h: 400 }, levelSpace.gap).groups;
  const gA = boxes.find(({ group }) => group.id === "gA")!.rect;
  const gB = boxes.find(({ group }) => group.id === "gB")!.rect;
  const onScreenSplit = { x: gA.x, y: gA.y, w: gA.w, h: gB.y + gB.h - gA.y };
  expect(splitBlocked.hint).toEqual({
    shortage: { w: 32, h: 0 },
    openEdges: [],
    sub: "나눌 자리 없음 · 가운데는 탭",
    scope: "split",
  });
  expect(splitBlocked.rect).toEqual(onScreenSplit);
  expect(splitBlocked.levels?.rect).toEqual(onScreenSplit);
});

test("여러 묶음 split 단계가 막히면 같은 단계로 놓을 수 없는 직교 방향을 열린 변으로 거짓 표시하지 않는다", () => {
  const cA = windowId("cA");
  const cB = windowId("cB");
  const book = windowId("book");
  const splitRefs: WindowRef[] = [
    { id: cA, kind: "chart" },
    { id: cB, kind: "chart" },
    { id: book, kind: "book" },
    { id: screener, kind: "screener" },
  ];
  const splitSpace: DockSpace = { area: { w: 700, h: 650 }, gap: 8, windows: splitRefs };
  const splitDock: DockPlacement = {
    root: {
      kind: "split",
      dir: "row",
      ratio: 0.5,
      first: { kind: "split", dir: "column", ratio: 0.5, first: leaf("gA", ["cA"]), second: leaf("gB", ["cB"]) },
      second: leaf("gC", ["book", "screener"]),
    },
    floats: [],
  };
  const blocked = evaluateDock(splitDock, { kind: "group-edge", window: screener, group: "gA", edge: "right", level: 1 }, splitSpace);
  if (blocked.kind !== "blocked") throw new Error("바깥 split 단계가 막히지 않았습니다");
  expect(blocked.label).toBe("폭 76px 부족");
  expect(blocked.hint).toEqual({
    shortage: { w: 76, h: 0 },
    openEdges: [],
    sub: "나눌 자리 없음 · 가운데는 탭",
    scope: "split",
  });
  expect(evaluateDock(splitDock, { kind: "group-edge", window: screener, group: "gA", edge: "top", level: 1 }, splitSpace).kind).toBe("blocked");
});

test("떠 있는 창은 도킹 묶음 탭과 다른 떠 있는 창 탭으로 옮길 수 있고 가장자리 나누기는 하지 않는다", () => {
  const rect1 = { x: 0.1, y: 0.1, w: 0.3, h: 0.4 };
  const rect2 = { x: 0.5, y: 0.1, w: 0.3, h: 0.4 };
  const oneFloat = detachWindow(dock, screener, rect1);

  const toDocked = evaluateDock(oneFloat, { kind: "tab", window: screener, group: "g1", at: 0 }, space);
  if (toDocked.kind !== "change") throw new Error("떠 있는 창을 도킹 묶음 탭으로 넣지 못했습니다");
  expect(toDocked.label).toBe(ADD_GROUP_TAB_LABEL);
  expect(toDocked.dock.floats).toEqual([]);
  expect(listGroups(toDocked.dock.root).find((group) => group.id === "g1")).toMatchObject({ tabs: [screener, chart], active: screener });

  expect(evaluateDock(oneFloat, { kind: "group-edge", window: screener, group: "g1", edge: "right" }, space)).toEqual({ kind: "unchanged" });
  expect(evaluateDock(oneFloat, { kind: "area-edge", window: screener, edge: "bottom" }, space)).toEqual({ kind: "unchanged" });

  const twoFloats = detachWindow(oneFloat, watchlist, rect2);
  const floatToFloat = evaluateDock(twoFloats, { kind: "float-tab", window: watchlist, floatId: "f1", at: 0 }, space);
  if (floatToFloat.kind !== "change") throw new Error("떠 있는 창을 다른 떠 있는 창 탭으로 넣지 못했습니다");
  expect(floatToFloat.label).toBe(ADD_FLOAT_TAB_LABEL);
  expect(floatToFloat.dock.floats).toEqual([{ id: "f1", tabs: [watchlist, screener], active: watchlist, rect: rect1 }]);

  const blockedLast = evaluateDock(twoFloats, { kind: "float-tab", window: chart, floatId: "f1" }, space);
  expect(blockedLast).toMatchObject({ kind: "blocked", label: LAST_DOCKED_NOTICE });

  const dockedToFloat = evaluateDock(oneFloat, { kind: "float-tab", window: watchlist, floatId: "f1" }, space);
  if (dockedToFloat.kind !== "change") throw new Error("도킹 창을 떠 있는 창 탭으로 넣지 못했습니다");
  expect(dockedToFloat.dock.floats[0]?.tabs).toEqual([screener, watchlist]);

  const multi = putTabInFloat(oneFloat, watchlist, "f1");
  expect(evaluateDock(multi, { kind: "float-tab", window: watchlist, floatId: "f1", at: 1 }, space)).toEqual({ kind: "unchanged" });
  const reordered = evaluateDock(multi, { kind: "float-tab", window: watchlist, floatId: "f1", at: 0 }, space);
  if (reordered.kind !== "change") throw new Error("떠 있는 창 탭 순서를 바꾸지 못했습니다");
  expect(reordered.label).toBe(REORDER_TAB_LABEL);
  expect(reordered.dock.floats[0]?.tabs).toEqual([watchlist, screener]);
});
