import { expect, test } from "vitest";
import { windowId, type WindowId } from "../../layout/kinds";
import { dropAt, evaluateStrip, STRIP_SCROLL_EDGE, stripAt, type StripGrab, type StripView } from "./tabStrip";

const id = (name: string): WindowId => windowId(name);
const GAP = 6;

function strip(widths: readonly number[], options: Partial<Pick<StripView, "scrollLeft" | "viewWidth">> = {}): StripView {
  let left = 8;
  const tabs = widths.map((width, index) => {
    const tab = { window: id(`t${index}`), left, width };
    left += width + GAP;
    return tab;
  });
  return { tabs, gap: GAP, scrollLeft: options.scrollLeft ?? 0, viewWidth: options.viewWidth ?? left };
}

const holding = (view: StripView, index: number, grip: number, shiftBy: number): StripGrab => {
  const tab = view.tabs[index]!;
  return { window: tab.window, width: tab.width, pointer: tab.left + grip + shiftBy, grip };
};

const foreign = (pointer: number, width = 80): StripGrab => ({ window: id("other"), width, pointer, grip: 10 });

test("자기 줄에서 움직이지 않으면 순번과 자리가 그대로이고 비키는 탭이 없다", () => {
  const view = strip([80, 100, 90]);
  const drop = evaluateStrip(view, holding(view, 1, 30, 0));
  expect(drop.at).toBe(1);
  expect(drop.slot).toEqual({ left: view.tabs[1]!.left, width: 100 });
  expect([...drop.shifts.values()]).toEqual([0, 0]);
  expect(drop.lift).toBe(0);
});

test("끄는 탭의 오른쪽 변이 뒤 탭 가운데를 넘어야 그 탭을 넘는다", () => {
  const view = strip([80, 100, 90, 70]);
  const tab = view.tabs[0]!;
  const next = view.tabs[1]!;
  const reach = next.left + next.width / 2 - (tab.left + tab.width);
  expect(stripAt(view, holding(view, 0, 20, reach - 1))).toBe(0);
  expect(stripAt(view, holding(view, 0, 20, reach + 1))).toBe(1);
});

test("끄는 탭의 왼쪽 변이 앞 탭 가운데보다 왼쪽이어야 그 탭을 넘는다", () => {
  const view = strip([80, 100, 90, 70]);
  const tab = view.tabs[3]!;
  const previous = view.tabs[2]!;
  const reach = previous.left + previous.width / 2 - tab.left;
  expect(stripAt(view, holding(view, 3, 20, reach + 1))).toBe(3);
  expect(stripAt(view, holding(view, 3, 20, reach - 1))).toBe(2);
});

test("오른쪽으로 두 탭을 넘으면 넘은 탭이 끄는 탭 폭과 간격만큼 왼쪽으로 비키고 빈자리는 넘은 마지막 탭 자리다", () => {
  const view = strip([80, 100, 90, 70]);
  const grab = holding(view, 0, 20, 400);
  const drop = evaluateStrip(view, grab);
  expect(drop.at).toBe(3);
  expect(Object.fromEntries(drop.shifts)).toEqual({ t1: -(80 + GAP), t2: -(80 + GAP), t3: -(80 + GAP) });
  expect(drop.slot).toEqual({ left: view.tabs[3]!.left + view.tabs[3]!.width - 80, width: 80 });
});

test("왼쪽으로 넘으면 넘은 탭이 오른쪽으로 비키고 빈자리는 넘은 첫 탭 자리다", () => {
  const view = strip([80, 100, 90, 70]);
  const drop = evaluateStrip(view, holding(view, 3, 20, -200));
  expect(drop.at).toBe(1);
  expect(Object.fromEntries(drop.shifts)).toEqual({ t0: 0, t1: 70 + GAP, t2: 70 + GAP });
  expect(drop.slot).toEqual({ left: view.tabs[1]!.left, width: 70 });
});

test("비키는 거리로 새 순서를 펴 놓으면 빈자리와 탭이 겹치지 않고 빈틈 없이 이어진다", () => {
  const view = strip([80, 100, 90, 70, 60]);
  for (const shiftBy of [-400, -150, -60, 0, 70, 160, 400]) {
    const grab = holding(view, 2, 25, shiftBy);
    const drop = evaluateStrip(view, grab);
    const placed = [...view.tabs.filter((tab) => tab.window !== grab.window).map((tab) => ({ left: tab.left + drop.shifts.get(tab.window)!, width: tab.width })), drop.slot].sort((a, b) => a.left - b.left);
    placed.slice(1).forEach((tab, index) => expect(tab.left).toBe(placed[index]!.left + placed[index]!.width + GAP));
    expect(placed[0]!.left).toBe(view.tabs[0]!.left);
  }
});

test("같은 포인터는 비킨 뒤에도 같은 순번을 준다", () => {
  const view = strip([80, 100, 90]);
  const grab = holding(view, 0, 20, 150);
  expect(evaluateStrip(view, grab)).toEqual(evaluateStrip(view, grab));
  expect(evaluateStrip(view, grab).at).toBe(stripAt(view, grab));
});

test("끄는 탭은 보이는 줄과 첫 탭 왼쪽에서 마지막 탭 오른쪽 안으로 자른다", () => {
  const view = strip([80, 100, 90]);
  const last = view.tabs[2]!;
  const farRight = evaluateStrip(view, holding(view, 0, 20, 2000));
  expect(view.tabs[0]!.left + farRight.lift!).toBe(last.left + last.width - 80);
  const farLeft = evaluateStrip(view, holding(view, 2, 20, -2000));
  expect(view.tabs[2]!.left + farLeft.lift!).toBe(view.tabs[0]!.left);
  const scrolled = strip([80, 100, 90, 70, 60], { scrollLeft: 100, viewWidth: 200 });
  const clamped = evaluateStrip(scrolled, holding(scrolled, 1, 20, -500));
  expect(scrolled.tabs[1]!.left + clamped.lift!).toBe(100);
});

test("자기 줄은 끄는 탭의 변이 보이는 줄 끝에 닿고 그쪽에 가려진 탭이 있을 때만 스크롤한다", () => {
  const view = strip([80, 100, 90, 70, 60], { scrollLeft: 0, viewWidth: 200 });
  expect(evaluateStrip(view, holding(view, 0, 20, 150)).scroll).toBe(1);
  expect(evaluateStrip(view, holding(view, 0, 20, 0)).scroll).toBe(0);
  expect(evaluateStrip(view, holding(view, 1, 20, -300)).scroll).toBe(0);
  const scrolled = strip([80, 100, 90, 70, 60], { scrollLeft: 120, viewWidth: 200 });
  expect(evaluateStrip(scrolled, holding(scrolled, 3, 20, -300)).scroll).toBe(-1);
  const fitting = strip([80, 100], { viewWidth: 300 });
  expect(evaluateStrip(fitting, holding(fitting, 0, 20, 500)).scroll).toBe(0);
});

test("다른 줄은 가운데가 포인터보다 왼쪽인 탭 수가 순번이고 그 뒤 탭이 끄는 탭 폭과 간격만큼 비킨다", () => {
  const view = strip([80, 100, 90]);
  const drop = evaluateStrip(view, foreign(view.tabs[1]!.left + 30, 70));
  expect(drop.at).toBe(1);
  expect(Object.fromEntries(drop.shifts)).toEqual({ t0: 0, t1: 70 + GAP, t2: 70 + GAP });
  expect(drop.slot).toEqual({ left: view.tabs[1]!.left, width: 70 });
  expect(drop.lift).toBeNull();
});

test("다른 줄의 끝에 놓으면 빈자리는 마지막 탭 뒤이고 아무 탭도 비키지 않는다", () => {
  const view = strip([80, 100, 90]);
  const last = view.tabs[2]!;
  const drop = evaluateStrip(view, foreign(last.left + last.width + 50, 70));
  expect(drop.at).toBe(3);
  expect(drop.slot).toEqual({ left: last.left + last.width + GAP, width: 70 });
  expect([...drop.shifts.values()]).toEqual([0, 0, 0]);
});

test("다른 줄은 포인터가 끝 24px 안이고 그쪽에 가려진 것이 있을 때만 스크롤하며 열린 빈자리 몫의 끝까지 간다", () => {
  const view = strip([80, 100, 90, 70], { scrollLeft: 0, viewWidth: 200 });
  expect(evaluateStrip(view, foreign(200 - STRIP_SCROLL_EDGE + 1)).scroll).toBe(1);
  expect(evaluateStrip(view, foreign(200 - STRIP_SCROLL_EDGE - 1)).scroll).toBe(0);
  const end = view.tabs[3]!.left + view.tabs[3]!.width + GAP + 80;
  const atEnd = strip([80, 100, 90, 70], { scrollLeft: end - 200, viewWidth: 200 });
  expect(evaluateStrip(atEnd, foreign(end - 5)).scroll).toBe(0);
  const scrolled = strip([80, 100, 90, 70], { scrollLeft: 60, viewWidth: 200 });
  expect(evaluateStrip(scrolled, foreign(60 + STRIP_SCROLL_EDGE - 1)).scroll).toBe(-1);
  expect(evaluateStrip(view, foreign(STRIP_SCROLL_EDGE - 1)).scroll).toBe(0);
});

test("놓을 순번을 지정하면 그 순번의 빈자리와 비킴을 준다", () => {
  const view = strip([80, 100, 90]);
  const grab = holding(view, 1, 20, 300);
  const held = dropAt(view, grab, 1);
  expect(held.slot.left).toBe(view.tabs[1]!.left);
  expect([...held.shifts.values()]).toEqual([0, 0]);
  expect(held.lift).not.toBeNull();
});
