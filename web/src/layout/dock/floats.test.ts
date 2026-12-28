import { expect, test } from "vitest";
import { toPx, workArea } from "../canvas/geometry";
import { windowId } from "../kinds";
import { defaultDock, type WindowList } from "./fit";
import {
  attachFloat,
  canDetach,
  closeDockWindow,
  detachedRect,
  detachFloatTab,
  detachWindow,
  findFloat,
  floatMinSize,
  floatOfWindow,
  floatRects,
  frontFloat,
  moveFloat,
  putTabInFloat,
  reconcileOrigins,
} from "./floats";
import { groupOfWindow, listGroups, putTab, selectTab } from "./tree";

const a = windowId("a"), b = windowId("b"), c = windowId("c"), d = windowId("d");
const windows: WindowList = [{ id: a, kind: "chart" }, { id: b, kind: "chart" }, { id: c, kind: "screener" }, { id: d, kind: "trades" }];
const rect = { x: .2, y: .1, w: .3, h: .4 };
const all = (dock: ReturnType<typeof defaultDock>) => [...listGroups(dock.root).flatMap((group) => group.tabs), ...dock.floats.flatMap((float) => float.tabs)];

test("탭을 띄우고 마지막 탭의 묶음을 접으며 마지막 도킹 창을 남긴다", () => {
  const dock = defaultDock(windows);
  const first = detachWindow(dock, a, rect);
  expect(groupOfWindow(first.root, a)).toBeNull();
  expect(listGroups(first.root).map((group) => group.id)).not.toContain("g1");
  expect(first.floats).toEqual([{ id: "f1", tabs: [a], active: a, rect }]);
  const next = detachWindow(detachWindow(first, c, rect), b, rect);
  expect(canDetach(next, d)).toBe(false);
  expect(detachWindow(next, d, rect)).toBe(next);
  expect(detachWindow(first, a, rect)).toBe(first);
  expect(all(next).sort()).toEqual([a, b, c, d].sort());
});

test("살아 있는 원래 묶음에 붙이고 없으면 기본 자리로 넣어 창 하나가 한 곳에만 있다", () => {
  const dock = defaultDock(windows);
  const detached = detachWindow(dock, c, rect);
  const origin = groupOfWindow(dock.root, c)!.id;
  const floatId = floatOfWindow(detached, c)!.id;
  const attached = attachFloat(detached, floatId, new Map([[c, origin]]), windows);
  expect(groupOfWindow(attached.root, c)?.id).toBe(origin);
  expect(groupOfWindow(attached.root, c)?.active).toBe(c);
  expect(attached.floats).toEqual([]);
  expect(all(attached).sort()).toEqual([a, b, c, d].sort());
  expect(groupOfWindow(attachFloat(detached, floatId, new Map(), windows).root, c)?.tabs).toEqual([d, c]);
  expect(attachFloat(attached, floatId, new Map([[c, origin]]), windows)).toBe(attached);
});

test("앞뒤와 비율은 floats 차례만 바꾸고 같은 이동은 원래 배치를 돌려준다", () => {
  const dock = detachWindow(detachWindow(defaultDock(windows), c, rect), b, rect);
  const floatC = floatOfWindow(dock, c)!.id;
  const floatB = floatOfWindow(dock, b)!.id;
  const front = frontFloat(dock, floatC);
  expect(front.floats.map((float) => float.id)).toEqual([floatB, floatC]);
  expect(frontFloat(front, floatC)).toBe(front);
  expect(moveFloat(front, floatC, rect)).toBe(front);
  const moved = moveFloat(front, floatC, { ...rect, x: .4 });
  expect(moved.floats.at(-1)?.rect.x).toBe(.4);
  expect(moved.root).toBe(dock.root);
});

test("원래 묶음 기억은 묶음이 사라지면 지우고 같은 id가 다시 생겨도 돌아오지 않는다", () => {
  const dock = defaultDock(windows);
  const detached = detachWindow(dock, c, rect);
  const origins = reconcileOrigins(dock, detached, new Map());
  expect(origins.get(c)).toBe("g3");
  const gone = putTab(detached, d, "g1");
  const forgotten = reconcileOrigins(detached, gone, origins);
  expect(forgotten.has(c)).toBe(false);
  const reused = { ...gone, root: { kind: "group" as const, id: "g3", tabs: [a, b, d], active: a } };
  expect(reconcileOrigins(gone, reused, forgotten).has(c)).toBe(false);
  const floatId = floatOfWindow(detached, c)!.id;
  expect(reconcileOrigins(detached, attachFloat(detached, floatId, origins, windows), origins).size).toBe(0);
});

test("새 창 크기와 비율을 쓰고 작은 작업 영역에서도 머리와 최소 크기를 지킨다", () => {
  const dock = defaultDock(windows);
  const area = workArea(1400, 800)!;
  const space = { area, gap: 6, windows };
  const ratio = detachedRect(dock, c, space, area, { x: 400, y: 100 })!;
  expect(toPx(ratio, area)).toEqual({ x: 320, y: 86, w: 320, h: 400 });
  const floated = detachWindow(dock, c, ratio);
  const floatId = floatOfWindow(floated, c)!.id;
  const small = workArea(300, 200)!;
  const box = floatRects(floated, windows, small)[floatId]!;
  expect(box.w).toBeGreaterThanOrEqual(240);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + 28).toBeLessThanOrEqual(small.h);
});

test("아래 끝까지 내린 떠 있는 창은 머리 전체가 작업 영역 안에 그려진다", () => {
  const low = detachWindow(defaultDock(windows), a, { ...rect, y: .99 });
  const area = workArea(1400, 800)!;

  expect(floatRects(low, windows, area)[low.floats[0]!.id]!.y).toBe(760);
  const tabbed = putTabInFloat(low, c, low.floats[0]!.id);
  expect(floatRects(tabbed, windows, area)[tabbed.floats[0]!.id]!.y).toBe(736);
});

test("마지막 도킹 보조 창을 닫으면 한 창만 붙이고 나머지 떠 있는 창의 자리를 지킨다", () => {
  const first = defaultDock([windows[0], windows[2]!, { id: d, kind: "watchlist" }]);
  const floats = detachWindow(detachWindow(first, a, rect), d, { ...rect, x: .5 });
  const next = closeDockWindow(floats, c, [windows[0], { id: d, kind: "watchlist" }]);
  expect(listGroups(next.root).flatMap((group) => group.tabs)).toEqual([a]);
  expect(next.floats).toEqual([{ id: "f2", tabs: [d], active: d, rect: { ...rect, x: .5 } }]);
});

test("떠 있는 창과 도킹 탭을 다른 떠 있는 창에 탭으로 합치고 순서를 바꾸며 마지막 도킹 창은 막는다", () => {
  const dock = detachWindow(detachWindow(defaultDock(windows), c, rect), b, { ...rect, x: .5 });
  const floatC = floatOfWindow(dock, c)!.id;
  const floatB = floatOfWindow(dock, b)!.id;
  const merged = putTabInFloat(dock, b, floatC, 0);
  expect(merged.floats).toEqual([{ id: floatC, tabs: [b, c], active: b, rect }]);
  expect(findFloat(merged, floatB)).toBeNull();

  const withDocked = putTabInFloat(merged, a, floatC);
  expect(groupOfWindow(withDocked.root, a)).toBeNull();
  expect(withDocked.floats).toEqual([{ id: floatC, tabs: [b, c, a], active: a, rect }]);
  expect(putTabInFloat(withDocked, d, floatC)).toBe(withDocked);

  expect(putTabInFloat(withDocked, a, floatC, 2)).toBe(withDocked);
  const reordered = putTabInFloat(withDocked, a, floatC, 0);
  expect(reordered.floats).toEqual([{ id: floatC, tabs: [a, b, c], active: a, rect }]);
  expect(selectTab(reordered, c).floats[0]?.active).toBe(c);
  expect(selectTab(reordered, a)).toBe(reordered);
});

test("다중 탭 떠 있는 창에서 탭 하나를 떼면 새 떠 있는 창이 생기고 단일 탭은 그대로 둔다", () => {
  const single = detachWindow(defaultDock(windows), c, rect);
  expect(detachFloatTab(single, c, { ...rect, x: .5 })).toBe(single);

  const floatId = floatOfWindow(single, c)!.id;
  const multi = putTabInFloat(single, b, floatId);
  const split = detachFloatTab(multi, b, { ...rect, x: .5 });
  expect(split.floats).toEqual([
    { id: floatId, tabs: [c], active: c, rect },
    { id: "f2", tabs: [b], active: b, rect: { ...rect, x: .5 } },
  ]);

  const area = workArea(1400, 800)!;
  const cascaded = detachedRect(multi, b, { area, gap: 6, windows }, area)!;
  const sourceBox = floatRects(multi, windows, area)[floatId]!;
  expect(toPx(cascaded, area)).toMatchObject({ x: sourceBox.x + 24, y: sourceBox.y + 24 });
});

test("다중 탭 떠 있는 창을 다시 붙이면 각 탭이 자기 원래 묶음이나 기본 자리로 돌아가고 고른 탭이 남는다", () => {
  const dock = defaultDock(windows);
  const d1 = detachWindow(dock, a, rect);
  const o1 = reconcileOrigins(dock, d1, new Map());
  const floatId = floatOfWindow(d1, a)!.id;
  const d2 = putTabInFloat(d1, c, floatId);
  const o2 = reconcileOrigins(d1, d2, o1);
  expect(o2.get(a)).toBeUndefined();
  expect(o2.get(c)).toBe("g3");

  const withB = putTabInFloat(d2, b, floatId);
  const o3 = reconcileOrigins(d2, withB, o2);
  const selected = selectTab(withB, c);
  const attached = attachFloat(selected, floatId, o3, windows);
  expect(attached.floats).toEqual([]);
  expect(groupOfWindow(attached.root, c)?.id).toBe("g3");
  expect(groupOfWindow(attached.root, c)?.active).toBe(c);
  expect(all(attached).sort()).toEqual([a, b, c, d].sort());

  const sameGroup = defaultDock([
    { id: a, kind: "chart" },
    { id: b, kind: "watchlist" },
    { id: c, kind: "screener" },
    { id: d, kind: "trades" },
  ]);
  const f1 = detachWindow(sameGroup, b, rect);
  const orig1 = reconcileOrigins(sameGroup, f1, new Map());
  const fid = floatOfWindow(f1, b)!.id;
  const f2 = putTabInFloat(f1, c, fid);
  const orig2 = reconcileOrigins(f1, f2, orig1);
  const back = attachFloat(selectTab(f2, b), fid, orig2, [
    { id: a, kind: "chart" },
    { id: b, kind: "watchlist" },
    { id: c, kind: "screener" },
    { id: d, kind: "trades" },
  ]);
  expect(groupOfWindow(back.root, b)?.id).toBe("g2");
  expect(groupOfWindow(back.root, c)?.id).toBe("g2");
  expect(groupOfWindow(back.root, b)?.active).toBe(b);
});

test("다중 탭 떠 있는 창의 최소 크기는 모든 탭 가운데 가장 큰 최소 폭과 최소 높이로 지킨다", () => {
  const mixed: WindowList = [
    { id: a, kind: "chart" },
    { id: b, kind: "watchlist" },
    { id: c, kind: "order" },
  ];
  const area = workArea(1400, 800)!;
  const dock = putTabInFloat(detachWindow(defaultDock(mixed), b, { x: .1, y: .1, w: .15, h: .15 }), c, "f1");
  const float = dock.floats[0]!;
  expect(floatMinSize(float, mixed, area)).toEqual({ w: 280, h: 600 });
  expect(floatMinSize({ ...float, tabs: [c], active: c }, mixed, area)).toEqual({ w: 280, h: 576 });
  const box = floatRects(dock, mixed, area)[float.id]!;
  expect(box.w).toBe(280);
  expect(box.h).toBe(600);
});

test("다중 탭 떠 있는 창에서 탭 하나를 닫으면 남은 탭을 유지하고 마지막 도킹 창을 닫으면 고른 탭 하나만 승격한다", () => {
  const three: WindowList = [windows[0], windows[2]!, { id: d, kind: "watchlist" }];
  const base = defaultDock(three);
  const multi = putTabInFloat(detachWindow(base, a, rect), d, "f1");
  const closedFloatTab = closeDockWindow(multi, d, [windows[0], windows[2]!]);
  expect(closedFloatTab.floats).toEqual([{ id: "f1", tabs: [a], active: a, rect }]);

  const promoted = closeDockWindow(multi, c, [windows[0], { id: d, kind: "watchlist" }]);
  expect(listGroups(promoted.root).flatMap((group) => group.tabs)).toEqual([d]);
  expect(promoted.floats).toEqual([{ id: "f1", tabs: [a], active: a, rect }]);
});

test("다열 관심종목 떠 있는 창은 지정한 최소 폭을 지키고 영역이 더 좁으면 영역 폭에 맞춘다", () => {
  const watchWindows: WindowList = [
    { id: a, kind: "chart" },
    { id: b, kind: "watchlist", minWidth: 516 },
  ];
  const wide = workArea(1400, 800)!;
  const dock = detachWindow(defaultDock(watchWindows), b, { x: 0.1, y: 0.1, w: 0.2, h: 0.3 });
  const float = dock.floats[0]!;
  expect(floatMinSize(float, watchWindows, wide)).toEqual({ w: 516, h: 208 });
  expect(floatRects(dock, watchWindows, wide)[float.id]!.w).toBe(516);

  const narrow = workArea(400, 800)!;
  expect(floatMinSize(float, watchWindows, narrow)).toEqual({ w: 400, h: 208 });
  expect(floatRects(dock, watchWindows, narrow)[float.id]!.w).toBe(400);

  const detached = detachedRect(defaultDock(watchWindows), b, { area: wide, gap: 6, windows: watchWindows }, wide)!;
  expect(toPx(detached, wide).w).toBe(516);
});
