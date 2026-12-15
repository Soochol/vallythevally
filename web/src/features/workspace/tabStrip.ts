import type { WindowId } from "../../layout/kinds";

export type StripTab = { window: WindowId; left: number; width: number };
export type StripView = { tabs: readonly StripTab[]; gap: number; scrollLeft: number; viewWidth: number };
export type StripGrab = { window: WindowId; width: number; pointer: number; grip: number };
export type StripScroll = -1 | 0 | 1;
export type StripDrop = { at: number; slot: { left: number; width: number }; shifts: ReadonlyMap<WindowId, number>; lift: number | null; scroll: StripScroll };

export const STRIP_SCROLL_EDGE = 24;

const centerOf = (tab: StripTab) => tab.left + tab.width / 2;
const rightOf = (tab: StripTab) => tab.left + tab.width;

export function stripAt(view: StripView, grab: StripGrab): number {
  const from = view.tabs.findIndex((tab) => tab.window === grab.window);
  if (from < 0) return view.tabs.filter((tab) => centerOf(tab) < grab.pointer).length;
  const left = grab.pointer - grab.grip;
  const right = left + grab.width;
  return view.tabs.reduce((at, tab, index) => {
    if (index < from && left < centerOf(tab)) return at - 1;
    if (index > from && right > centerOf(tab)) return at + 1;
    return at;
  }, from);
}

function scrollOf(view: StripView, grab: StripGrab, own: boolean): StripScroll {
  const first = view.tabs[0];
  const last = view.tabs[view.tabs.length - 1];
  if (!first || !last) return 0;
  const viewEnd = view.scrollLeft + view.viewWidth;
  if (own) {
    const left = grab.pointer - grab.grip;
    if (left <= view.scrollLeft && view.scrollLeft > first.left) return -1;
    if (left + grab.width >= viewEnd && viewEnd < rightOf(last)) return 1;
    return 0;
  }
  if (grab.pointer - view.scrollLeft <= STRIP_SCROLL_EDGE && view.scrollLeft > 0) return -1;
  if (viewEnd - grab.pointer <= STRIP_SCROLL_EDGE && viewEnd < rightOf(last) + view.gap + grab.width) return 1;
  return 0;
}

function liftOf(view: StripView, grab: StripGrab, from: StripTab): number {
  const first = view.tabs[0]!;
  const last = view.tabs[view.tabs.length - 1]!;
  const min = Math.max(first.left, view.scrollLeft);
  const max = Math.min(rightOf(last), view.scrollLeft + view.viewWidth) - grab.width;
  return Math.max(min, Math.min(max, grab.pointer - grab.grip)) - from.left;
}

export function dropAt(view: StripView, grab: StripGrab, at: number): StripDrop {
  const from = view.tabs.findIndex((tab) => tab.window === grab.window);
  const own = from >= 0;
  const step = grab.width + view.gap;
  const shifts = new Map<WindowId, number>();
  let slotLeft: number;
  if (own) {
    const source = view.tabs[from]!;
    view.tabs.forEach((tab, index) => {
      if (index === from) return;
      shifts.set(tab.window, at > from && index > from && index <= at ? -step : at < from && index >= at && index < from ? step : 0);
    });
    slotLeft = at > from ? view.tabs[at]!.left + view.tabs[at]!.width - grab.width : at < from ? view.tabs[at]!.left : source.left;
  } else {
    view.tabs.forEach((tab, index) => shifts.set(tab.window, index >= at ? step : 0));
    const last = view.tabs[view.tabs.length - 1];
    slotLeft = view.tabs[at]?.left ?? (last ? rightOf(last) + view.gap : 0);
  }
  return { at, slot: { left: slotLeft, width: grab.width }, shifts, lift: own ? liftOf(view, grab, view.tabs[from]!) : null, scroll: scrollOf(view, grab, own) };
}

export const evaluateStrip = (view: StripView, grab: StripGrab): StripDrop => dropAt(view, grab, stripAt(view, grab));
