import { describe, expect, test } from "vitest";
import type { LinkColor } from "../api/generated/LinkColor";
import { LINK_COLORS } from "../api/linkColors";
import { countOverlaps, toPx, toRatio } from "./canvas/geometry";
import { area, expectRectClose } from "./canvas/testing";
import { listGroups } from "./dock/tree";
import { windowId, type WindowId, type WindowKind } from "./kinds";
import { MAX_DOCK_DEPTH, type CanvasPlacement, type DockNode, type DockPlacement, type Rect } from "./placement";
import { closeSetOnCanvas, copySetInDock, copySetOnCanvas, planSetCopy, setCopyRegions, setRegion, symbolSetOf, type LinkedWindow } from "./symbolSet";

const ROOM = area(2008, 1208);
const id = windowId;
const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const linked = (name: string, kind: WindowKind, link: LinkColor | null = "a"): LinkedWindow => ({ id: id(name), kind, link });
const copies = (...pairs: [string, string][]) => new Map(pairs.map(([from, to]) => [id(from), id(to)]));

function canvasOf(entries: Record<string, Rect>): CanvasPlacement {
  const ids = Object.keys(entries);
  return { rects: Object.fromEntries(ids.map((each) => [each, toRatio(entries[each]!, ROOM)])) as Record<WindowId, Rect>, order: ids.map(id) };
}

const at = (canvas: CanvasPlacement, window: string) => toPx(canvas.rects[id(window)]!, ROOM);
const overlapCount = (canvas: CanvasPlacement) => countOverlaps(Object.values(canvas.rects).map((each) => toPx(each, ROOM)));

const windows = [linked("list", "watchlist"), linked("chart", "chart"), linked("book", "order")];
const sideList = canvasOf({ list: rect(0, 0, 400, 1208), chart: rect(408, 0, 1000, 1208), book: rect(1416, 0, 592, 1208) });
const shown = { windows, tucked: undefined, area: ROOM };

describe("종목 한 벌", () => {
  const mixed = [...windows, linked("news", "news"), linked("other", "chart", "b"), linked("tape", "trades"), linked("free", "trades", null)];

  test("같은 연동 그룹의 종목을 따르는 보이는 창이다", () => {
    expect(symbolSetOf(mixed, id("book"), undefined)).toEqual(["chart", "book", "news", "tape"].map(id));
    expect(symbolSetOf(mixed, id("book"), [{ window: id("tape"), filled: [] }])).toEqual(["chart", "book", "news"].map(id));
  });

  test("색이 없는 창은 혼자이고 종목을 보내는 창은 벌이 없다", () => {
    expect(symbolSetOf(mixed, id("free"), undefined)).toEqual([id("free")]);
    expect(symbolSetOf(mixed, id("list"), undefined)).toEqual([]);
  });

  test("쓰지 않는 첫 연동 그룹을 고른다", () => {
    expect(planSetCopy([...windows, linked("w", "screener", "b")], [id("chart"), id("book")])).toEqual({ kind: "planned", link: "c" });
  });

  test("차트 여덟을 넘기면 거절한다", () => {
    const charts = Array.from({ length: 8 }, (_, index) => linked(`c${index}`, "chart"));
    expect(planSetCopy(charts.slice(0, 7), [id("c0")])).toMatchObject({ kind: "planned" });
    expect(planSetCopy(charts.slice(0, 7), [id("c0"), id("c1")])).toEqual({ kind: "refused", reason: { kind: "kind-full", windowKind: "chart" } });
  });

  test("창 쉰 개를 넘기면 거절한다", () => {
    const many = Array.from({ length: 49 }, (_, index) => linked(`t${index}`, index < 25 ? "trades" : "news"));
    expect(planSetCopy(many, [id("t0")])).toMatchObject({ kind: "planned" });
    expect(planSetCopy(many, [id("t0"), id("t1")])).toEqual({ kind: "refused", reason: { kind: "window-limit" } });
  });

  test("연동 그룹 열 가지를 다 쓰면 거절한다", () => {
    const full = LINK_COLORS.map((color) => linked(color, "screener", color));
    expect(LINK_COLORS).toHaveLength(10);
    expect(planSetCopy(full.slice(0, 9), [id("a")])).toEqual({ kind: "planned", link: "j" });
    expect(planSetCopy(full, [id("a")])).toEqual({ kind: "refused", reason: { kind: "no-free-link" } });
  });
});

describe("캔버스에 한 벌 더", () => {
  const input = { ...shown, copies: copies(["chart", "chart2"], ["book", "book2"]) };

  test("왼쪽에 놓으면 새 벌이 종목 영역의 반을 갖고 원래 창은 남은 반에 같은 비율로 모인다", () => {
    const next = copySetOnCanvas(sideList, { ...input, side: "left" });
    expectRectClose(at(next, "list"), rect(0, 0, 400, 1208));
    expectRectClose(at(next, "chart2"), rect(408, 0, 496, 1208));
    expectRectClose(at(next, "book2"), rect(912, 0, 292, 1208));
    expectRectClose(at(next, "chart"), rect(1212, 0, 496, 1208));
    expectRectClose(at(next, "book"), rect(1716, 0, 292, 1208));
    expect(next.order).toEqual(["list", "chart", "book", "chart2", "book2"].map(id));
  });

  test("아래에 놓으면 새 벌이 아래 반을 갖는다", () => {
    const next = copySetOnCanvas(sideList, { ...input, side: "bottom" });
    expectRectClose(at(next, "chart"), rect(408, 0, 1000, 600));
    expectRectClose(at(next, "chart2"), rect(408, 608, 1000, 600));
    expectRectClose(at(next, "book2"), rect(1416, 608, 592, 600));
    expectRectClose(at(next, "list"), rect(0, 0, 400, 1208));
  });

  test("두 벌이 있으면 새 벌은 삼분의 일이다", () => {
    const two = [linked("x", "chart"), linked("y", "chart", "b")];
    expectRectClose(setCopyRegions(rect(0, 0, 1000, 608), two, "left").added, rect(0, 0, 328, 608));
  });

  test("목록 창이 종목 창 사이에 끼면 화면의 모든 창이 함께 모여 겹치지 않는다", () => {
    const between = canvasOf({ chart: rect(0, 0, 800, 1208), list: rect(808, 0, 400, 1208), book: rect(1216, 0, 792, 1208) });
    const next = copySetOnCanvas(between, { ...input, side: "left" });
    expect(overlapCount(next)).toBe(0);
    expect(at(next, "list").x).toBeGreaterThan(1004);
  });

  test("늘 위에 둔 창의 사본도 늘 위에 있다", () => {
    const next = copySetOnCanvas({ ...sideList, order: ["list", "book", "chart"].map(id), alwaysOnTop: [id("chart")] }, { ...input, side: "left" });
    expect(next.alwaysOnTop).toEqual([id("chart"), id("chart2")]);
    expect(next.order.slice(-2)).toEqual([id("chart"), id("chart2")]);
  });

  test("놓을 자리의 둘레는 목록 창을 빼고, 걸쳐 있으면 모두를 담는다", () => {
    const rects = new Map([[id("list"), rect(0, 0, 200, 608)], [id("chart"), rect(208, 0, 500, 608)], [id("book"), rect(716, 0, 292, 608)]]);
    expectRectClose(setRegion(windows, rects)!, rect(208, 0, 800, 608));
    expectRectClose(setRegion(windows, rects.set(id("list"), rect(300, 0, 200, 608)))!, rect(208, 0, 800, 608));
    expectRectClose(setRegion(windows, rects.set(id("list"), rect(100, 0, 200, 608)))!, rect(100, 0, 908, 608));
  });
});

const group = (name: string, ...tabs: string[]): DockNode => ({ kind: "group", id: name, tabs: tabs.map(id), active: id(tabs[0]!) });
const split = (dir: "row" | "column", ratio: number, first: DockNode, second: DockNode): DockNode => ({ kind: "split", dir, ratio, first, second });
const copied = (dock: DockPlacement, input: Parameters<typeof copySetInDock>[1]): DockPlacement => {
  const result = copySetInDock(dock, input);
  if (result.kind !== "copied") throw new Error("거절됨");
  return result.dock;
};

describe("도킹에 한 벌 더", () => {
  const stocks = split("row", 0.7, group("g2", "chart"), group("g3", "book"));
  const dock: DockPlacement = { root: split("row", 0.2, group("g1", "list"), stocks), floats: [] };
  const input = { ...shown, copies: copies(["chart", "chart2"], ["book", "book2"]) };
  const clone = split("row", 0.7, group("g4", "chart2"), group("g5", "book2"));

  test("목록 묶음을 빼고 종목 가지를 감싸 왼쪽에 사본을 붙인다", () => {
    expect(copied(dock, { ...input, side: "left" }).root).toEqual(split("row", 0.2, group("g1", "list"), split("row", 0.5, clone, stocks)));
  });

  test("아래에는 원래 가지 밑에 붙인다", () => {
    expect(copied(dock, { ...input, side: "bottom" }).root).toEqual(split("row", 0.2, group("g1", "list"), split("column", 0.5, stocks, clone)));
  });

  test("목록 창이 가운데 끼면 그 가지 전체를 감싸되 목록은 복사하지 않는다", () => {
    const between: DockPlacement = { root: split("row", 0.3, group("g1", "chart"), split("row", 0.5, group("g2", "list"), group("g3", "book"))), floats: [] };
    const next = copied(between, { ...input, side: "left" });
    expect(listGroups(next.root).map((each) => each.tabs)).toEqual([["chart2"], ["book2"], ["chart"], ["list"], ["book"]]);
  });

  test("목록과 탭으로 묶인 종목 창은 종목 창만 복사한다", () => {
    const tabbed: DockPlacement = { root: split("row", 0.5, group("g1", "list", "chart"), group("g2", "book")), floats: [] };
    const next = copied(tabbed, { ...input, side: "left" });
    expect(listGroups(next.root).map((each) => [each.tabs, each.active])).toEqual([
      [["chart2"], "chart2"],
      [["book2"], "book2"],
      [["list", "chart"], "list"],
      [["book"], "book"],
    ]);
  });

  test("떠 있는 창의 사본은 비켜 띄운다", () => {
    const floating: DockPlacement = { root: split("row", 0.2, group("g1", "list"), group("g2", "chart")), floats: [{ id: "f1", tabs: [id("book")], active: id("book"), rect: rect(0.1, 0.2, 0.3, 0.4) }] };
    const next = copied(floating, { ...input, side: "left" });
    expect(next.floats.map((float) => float.tabs)).toEqual([["book"], ["book2"]]);
    expect(next.floats[1]!.id).not.toBe("f1");
    expectRectClose(next.floats[1]!.rect, rect(0.1 + 24 / 2008, 0.2 + 24 / 1208, 0.3, 0.4));
  });

  test("나눔 깊이 한도를 넘기면 하지 않는다", () => {
    let chain: DockNode = group("g0", "chart");
    for (let depth = 1; depth <= MAX_DOCK_DEPTH; depth++) chain = split("row", 0.5, chain, group(`g${depth}`, depth === 1 ? "book" : `n${depth}`));
    const many = [...windows, ...Array.from({ length: MAX_DOCK_DEPTH }, (_, index) => linked(`n${index + 1}`, "screener", "b"))];
    const result = copySetInDock({ root: chain, floats: [] }, { ...input, windows: many, side: "left" });
    expect(result).toEqual({ kind: "refused", reason: "too-deep" });
  });
});

describe("캔버스에서 한 벌 닫기", () => {
  const both = [...windows, linked("chart2", "chart", "b"), linked("book2", "order", "b")];
  const two = canvasOf({ list: rect(0, 0, 400, 1208), chart2: rect(408, 0, 496, 1208), book2: rect(912, 0, 292, 1208), chart: rect(1212, 0, 496, 1208), book: rect(1716, 0, 292, 1208) });
  const close = (canvas: CanvasPlacement, ...closed: string[]) => closeSetOnCanvas(canvas, { windows: both, tucked: undefined, area: ROOM, closed: new Set(closed.map(id)) });

  test("남은 종목 창이 닫기 전 영역을 채우고 목록은 그대로다", () => {
    const next = close(two, "chart2", "book2");
    expectRectClose(at(next, "list"), rect(0, 0, 400, 1208));
    expectRectClose(at(next, "chart"), rect(408, 0, 1000, 1208));
    expectRectClose(at(next, "book"), rect(1416, 0, 592, 1208));
    expect(Object.keys(next.rects).sort()).toEqual(["book", "chart", "list"]);
    expect(next.order).toEqual(["list", "chart", "book"].map(id));
  });

  test("가운데 남은 구멍은 옆 창이 메운다", () => {
    const sandwich = canvasOf({ chart: rect(0, 0, 600, 1208), chart2: rect(608, 0, 792, 1208), book: rect(1408, 0, 600, 1208) });
    const next = close(sandwich, "chart2");
    expectRectClose(at(next, "chart"), rect(0, 0, 600, 1208));
    expectRectClose(at(next, "book"), rect(608, 0, 1400, 1208));
  });

  test("목록 창이 가운데 끼어도 겹치지 않는다", () => {
    const between = canvasOf({ chart2: rect(0, 0, 600, 1208), list: rect(608, 0, 600, 1208), chart: rect(1216, 0, 792, 1208) });
    const next = close(between, "chart2");
    expect(overlapCount(next)).toBe(0);
    expectRectClose(at(next, "list"), { x: 0, y: 0, h: 1208 });
    expect(at(next, "chart").x + at(next, "chart").w).toBeCloseTo(2008, 6);
  });
});
