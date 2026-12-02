import { expect, test } from "vitest";
import { placeNewWindow, rectsForArea } from "./canvas/arrange";
import { minWindowSize, workArea } from "./canvas/geometry";
import { floatRects } from "./dock/floats";
import { contentMinSize, windowId, type WindowKind, type WindowRef } from "./kinds";
import { shiftForLadderRate, type DockMemory, type LadderRateChange } from "./ladderRate";
import type { LayoutMode, PlacementRoom } from "./modes";
import type { CanvasPlacement, DockPlacement, Placement, Rect } from "./placement";

const area = workArea(1440, 900)!;
const room: PlacementRoom = { dock: { area: { w: 1440, h: 948 }, gap: 6 }, canvas: area };
const dockArea = workArea(1440, 948)!;
const ref = (id: string, kind: WindowKind, rateHidden: boolean): WindowRef => ({ id: windowId(id), kind, rateHidden });
const list = (hidden: boolean): [WindowRef, ...WindowRef[]] => [ref("chart", "chart", false), ref("order", "order", hidden), ref("book", "book", hidden)];
const windows = { hidden: list(true), shown: list(false) };
const none: DockMemory = new Map();
const changeTo = (show: boolean, mode: LayoutMode = "canvas"): LadderRateChange => ({ show, windows, mode, room });
const rect = (x: number, w: number): Rect => ({ x, y: 0.1, w, h: 0.7 });
const canvasOf = (rects: Record<string, Rect>): CanvasPlacement => ({ rects, order: Object.keys(rects).map(windowId) });
const placementOf = (dock: DockPlacement | null, canvas: CanvasPlacement | null): Placement => ({ v: 1, dock, canvas });
const run = (placement: Placement, show: boolean, mode?: LayoutMode, memory = none) => shiftForLadderRate(placement, changeTo(show, mode), memory);
const drawn = (canvas: CanvasPlacement, hidden: boolean) => rectsForArea(canvas, hidden ? windows.hidden : windows.shown, area);

test("최소 크기는 등락률 켜짐과 상관없이 호가 간격만 따르고 10호가는 최대 밀집 높이만, 호가주문은 최대 밀집 높이만 낮으며 다른 창은 그대로다", () => {
  for (const density of ["ultra", "compact", "normal", "spacious", "relaxed", "max"] as const) {
    expect(contentMinSize("order", density)).toEqual({ w: 280, h: 360 });
    expect(contentMinSize("book", density)).toEqual({ w: 220, h: 200 });
  }
  expect(contentMinSize("order", "micro")).toEqual({ w: 280, h: 320 });
  expect(contentMinSize("book", "micro")).toEqual({ w: 220, h: 180 });
  expect(contentMinSize("chart", "micro")).toBe(contentMinSize("chart"));
  expect(minWindowSize("order", "micro")).toEqual({ w: 280, h: 354 });
  expect(minWindowSize("book", "micro")).toEqual({ w: 220, h: 214 });
  expect(minWindowSize("book")).toEqual({ w: 220, h: 234 });
});

test("새로 여는 창의 기본 폭은 끈 동안 등락률 경계를 넘는 호가주문만 392px로 줄고 10호가는 320px 그대로다", () => {
  expect(["order", "book", "watchlist"].map((kind) => placeNewWindow(kind as WindowKind, [], area, true).w)).toEqual([392, 320, 320]);
  expect(["order", "book"].map((kind) => placeNewWindow(kind as WindowKind, [], area).w)).toEqual([440, 320]);
});

test("자유 배치는 그려진 폭에서 48px을 빼고 왼쪽·높이·다른 창은 그대로다", () => {
  const canvas = canvasOf({ chart: rect(0, 0.2), order: rect(0.5, 0.35), book: rect(0.22, 0.25) });
  const off = run(placementOf(null, canvas), false).placement.canvas!;
  expect(off.rects[windowId("chart")]).toBe(canvas.rects[windowId("chart")]);
  for (const id of ["order", "book"].map(windowId)) {
    expect(drawn(off, true)[id]!.w).toBeCloseTo(drawn(canvas, false)[id]!.w - 48, 6);
    expect(drawn(off, true)[id]!.x).toBeCloseTo(drawn(canvas, false)[id]!.x, 6);
    expect(off.rects[id]).toMatchObject({ y: 0.1, h: 0.7 });
  }
  expect(off.order).toBe(canvas.order);
});

test("최소 폭으로 늘어나 그려지던 창은 호가주문 280, 10호가 220 그대로 열 번 왕복해도 같다", () => {
  let canvas = canvasOf({ chart: rect(0, 0.2), order: rect(0.5, 0.1), book: rect(0.22, 0.05) });
  for (let round = 0; round < 10; round += 1) {
    canvas = run(placementOf(null, canvas), false).placement.canvas!;
    expect([drawn(canvas, true)[windowId("order")]!.w, drawn(canvas, true)[windowId("book")]!.w]).toEqual([expect.closeTo(280, 6), expect.closeTo(220, 6)]);
    canvas = run(placementOf(null, canvas), true).placement.canvas!;
    expect([drawn(canvas, false)[windowId("order")]!.w, drawn(canvas, false)[windowId("book")]!.w]).toEqual([expect.closeTo(280, 6), expect.closeTo(220, 6)]);
  }
});

test("10호가는 등락률 칸이 보이는 본문 320px(창 테두리 포함 322px) 폭을 넘나들 때만 48px을 옮긴다", () => {
  const bookWidth = (canvas: CanvasPlacement, hidden: boolean) => drawn(canvas, hidden)[windowId("book")]!.w;
  for (const [start, off, back] of [[370, 322, 370], [322, 274, 322], [321, 321, 369], [300, 300, 348], [273, 273, 273], [220, 220, 220]] as const) {
    const canvas = canvasOf({ chart: rect(0, 0.2), order: rect(0.5, 0.3), book: rect(0.22, start / area.w) });
    const hidden = run(placementOf(null, canvas), false).placement.canvas!;
    expect(bookWidth(hidden, true), `${start} 끄기`).toBeCloseTo(off, 6);
    const shown = run(placementOf(null, hidden), true).placement.canvas!;
    expect(bookWidth(shown, false), `${start} 켜기`).toBeCloseTo(back, 6);
  }
});

test("호가주문은 등락률 칸이 보이는 본문 360px(창 테두리 포함 362px) 폭을 넘나들 때만 48px을 옮겨 좁은 창은 끄고 켜도 그대로이고 켜서 보이게 할 때만 넓힌다", () => {
  const orderWidth = (canvas: CanvasPlacement, hidden: boolean) => drawn(canvas, hidden)[windowId("order")]!.w;
  for (const [start, off, back] of [[410, 362, 410], [362, 314, 362], [361, 361, 409], [340, 340, 388], [313, 313, 313], [280, 280, 280]] as const) {
    const canvas = canvasOf({ chart: rect(0, 0.2), order: rect(0.5, start / area.w), book: rect(0.22, 0.25) });
    const hidden = run(placementOf(null, canvas), false).placement.canvas!;
    expect(orderWidth(hidden, true), `${start} 끄기`).toBeCloseTo(off, 6);
    const shown = run(placementOf(null, hidden), true).placement.canvas!;
    expect(orderWidth(shown, false), `${start} 켜기`).toBeCloseTo(back, 6);
  }
});

test("떠 있는 호가주문 창도 280px 최소 폭에서 등락률을 끄고 켜도 넓어지지 않는다", () => {
  const floating: DockPlacement = { root: { kind: "group", id: "g1", tabs: [windowId("chart"), windowId("book")], active: windowId("chart") }, floats: [{ window: windowId("order"), rect: rect(0.1, 280 / 1440) }] };
  const off = run(placementOf(floating, null), false, "dock").placement.dock!;
  const on = run(placementOf(off, null), true, "dock").placement.dock!;
  expect(floatRects(on, windows.shown, dockArea)[windowId("order")]!.w).toBeCloseTo(floatRects(floating, windows.shown, dockArea)[windowId("order")]!.w, 6);
});

const split = (ratio: number): DockPlacement => ({ root: { kind: "split", dir: "row", ratio, first: { kind: "group", id: "g1", tabs: [windowId("chart")], active: windowId("chart") }, second: { kind: "group", id: "g2", tabs: [windowId("order")], active: windowId("order") } }, floats: [{ window: windowId("book"), rect: rect(0.1, 0.3) }] });

test("도킹에서 등락률 칸이 안 보이는 300px 남짓 호가주문 묶음은 등락률을 끄고 켜도 나눔 비율이 그대로다", () => {
  const narrowOrder = split(0.79);
  const off = run(placementOf(narrowOrder, null), false, "dock").placement.dock!;
  expect(off.root).toMatchObject({ ratio: 0.79 });
  const on = run(placementOf(off, null), true, "dock").placement.dock!;
  expect(on.root).toMatchObject({ ratio: 0.79 });
});

test("도킹 나눔·떠 있는 창·자유 배치 저장값을 함께 고친다", () => {
  const canvas = canvasOf({ chart: rect(0, 0.2), order: rect(0.5, 0.35), book: rect(0.22, 0.25) });
  const { placement } = run(placementOf(split(0.6), canvas), false);
  const floated = floatRects(placement.dock!, windows.hidden, dockArea)[windowId("book")]!;
  expect(floated.w).toBeCloseTo(0.3 * 1440 - 48, 6);
  expect(floated.x).toBeCloseTo(0.1 * 1440, 6);
  expect(placement.dock!.root).not.toBe(split(0.6).root);
  expect(placement.dock!.root).toMatchObject({ ratio: expect.closeTo((Math.round(0.6 * 1446) + 48) / 1446, 9) });
  expect(placement.canvas).not.toBe(canvas);
});

test("저장된 도킹이 없으면 도킹 방식일 때만 그려진 기본 배치를 좁혀 저장한다", () => {
  expect(run(placementOf(null, null), false, "dock").placement.dock).not.toBeNull();
  const canvas = canvasOf({ chart: rect(0, 0.2), order: rect(0.5, 0.35), book: rect(0.22, 0.25) });
  expect(run(placementOf(null, canvas), false, "canvas").placement.dock).toBeNull();
});

test("최소 폭에 걸려 덜 옮긴 나눔도 기억으로 처음 비율에 돌아가고, 그 사이 고른 탭은 지킨다", () => {
  const start = split(0.74);
  const tabs = { ...start, root: { ...start.root, second: { kind: "group", id: "g2", tabs: [windowId("order"), windowId("book")], active: windowId("order") } } as DockPlacement["root"], floats: [] };
  const off = run(placementOf(tabs, null), false, "dock");
  const memory: DockMemory = new Map([off.remembered!]);
  const dock = off.placement.dock!;
  const picked = { ...dock, root: { ...dock.root, second: { kind: "group", id: "g2", tabs: [windowId("order"), windowId("book")], active: windowId("book") } } as DockPlacement["root"] };
  const on = run(placementOf(picked, null), true, "dock", memory).placement.dock!;
  expect(on.root).toMatchObject({ ratio: 0.74, second: { active: "book" } });
});

test("호가주문·10호가가 없는 배치는 바꾸지 않는다", () => {
  const charts: [WindowRef, ...WindowRef[]] = [ref("chart", "chart", false)];
  const placement = placementOf(null, canvasOf({ chart: rect(0, 0.2) }));
  expect(shiftForLadderRate(placement, { ...changeTo(false, "dock"), windows: { hidden: charts, shown: charts } }, none)).toEqual({ placement, remembered: null });
});
