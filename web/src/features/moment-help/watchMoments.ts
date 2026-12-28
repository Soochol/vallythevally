import { controllerFor } from "../grid/controllers";
import { pendingWrites } from "../order/pendingWrites";
import { findAction } from "../../lib/hotkeys";
import { isMinutePeriod } from "../../lib/symbol";
import { isTypingTarget } from "../../lib/typingTarget";
import type { WindowId } from "../../layout/kinds";
import { useDrawingSession } from "../../stores/drawingSession";
import { useJumpBadgeStore } from "../../stores/jumpBadge";
import { chartWindow, chartWindows, type EditableLayout, useLayoutStore } from "../../stores/layout";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { currentActionKeys, useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import type { Box } from "./placeTip";
import { TIP_ACTIONS, type TipId } from "./tips";

export interface MomentListener {
  readonly noticed: (tip: TipId, near: Element | Box) => void;
  readonly learned: (tip: TipId) => void;
}

const SOON_MS = 60_000;
const HUNT_MS = 20_000;
const HUNT_DRAGS = 4;
const DRAG_PX = 4;
const PAN_PX = 60;
const SETTLE_MS = 700;
const DAY_S = 86_400;
const FAR_MINUTE_S = 3 * DAY_S;
const FAR_DAILY_S = 200 * DAY_S;
const FAR_LONG_S = 1_500 * DAY_S;

const MOUSE_BUTTONS: readonly { readonly tip: TipId; readonly button: string }[] = [
  { tip: "minute-keys", button: ".chart-period-minute[aria-pressed=true]" },
  { tip: "search-key", button: ".shell-search" },
  { tip: "search-past", button: "[data-slot=period] button[aria-keyshortcuts='Control+Enter']" },
  { tip: "next-trade", button: "[data-testid=journal-next-trade]" },
];
const TIMES = 3;
const EDGES = ".dock-divider, .dock-junction, .canvas-junction, [data-resize-handle]";

const boxAt = (x: number, y: number): Box => ({ left: x, top: y, right: x, bottom: y });
const windowElement = (id: WindowId) => document.querySelector(`[data-canvas-window="${id}"], [data-dock-window="${id}"], [data-dock-float="${id}"]`);
const headOf = (id: WindowId) => document.querySelector(`[data-window-header="${id}"]`) ?? windowElement(id);
const numbersHidden = (value: unknown) => JSON.stringify(value).replace(/-?\d+(\.\d+)?/g, "#");

export const onlyNumbersChanged = (before: unknown, after: unknown): boolean =>
  JSON.stringify(before) !== JSON.stringify(after) && numbersHidden(before) === numbersHidden(after);

export function isAlternating(symbols: readonly string[]): boolean {
  const [a, b, c, d] = symbols.slice(-4);
  return d !== undefined && a === c && b === d && a !== b;
}

export function swappedPair(before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): boolean {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const changed = Object.keys(after).filter((id) => id in before && !same(before[id], after[id]));
  return changed.length === 2 && same(before[changed[0]!], after[changed[1]!]) && same(before[changed[1]!], after[changed[0]!]);
}

export function watchMoments({ noticed, learned }: MomentListener): () => void {
  const stops: (() => void)[] = [];
  const timers = new Set<number>();
  const tally = new Map<string, number>();
  let press: { readonly target: Element; readonly x: number; readonly y: number; readonly layout: EditableLayout } | null = null;
  let pointer = { x: 0, y: 0, at: 0 };

  const listen = <K extends keyof WindowEventMap>(type: K, handler: (event: WindowEventMap[K]) => void) => {
    window.addEventListener(type, handler, true);
    stops.push(() => window.removeEventListener(type, handler, true));
  };
  const later = (run: () => void, ms: number) => {
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };
  const nth = (key: string, times: number): boolean => {
    const count = (tally.get(key) ?? 0) + 1;
    tally.set(key, count >= times ? 0 : count);
    return count >= times;
  };

  listen("click", (event) => {
    if (event.detail === 0 || !(event.target instanceof Element)) return;
    if (event.target.closest("[data-testid=chart-replay-toggle]")) learned("book-replay");
    for (const { tip, button } of MOUSE_BUTTONS) {
      const pressed = event.target.closest(button);
      if (pressed && nth(tip, TIMES)) noticed(tip, pressed);
    }
  });

  listen("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.code === "Enter") {
      if (document.querySelector("[data-testid=journal-next-trade]")) learned("next-trade");
      if (document.querySelector("[data-slot=period]")) learned("search-past");
    }
    if (isTypingTarget(event.target)) return;
    if ((event.ctrlKey || event.metaKey) && event.code === "KeyZ") learned("undo-close");
    const action = findAction(event, currentActionKeys(), "desktop");
    if (action === null) return;
    const tip = action.effect.kind === "period" && isMinutePeriod(action.effect.period) ? "minute-keys" : TIP_ACTIONS.get(action.id);
    if (tip !== undefined) learned(tip);
  });

  let pans: number[] = [];
  const afterPan = (cell: WindowId) => {
    const chart = chartWindow(useLayoutStore.getState().layout, cell);
    const element = windowElement(cell);
    const edge = controllerFor(cell)?.rightEdgeT() ?? null;
    if (!chart || !element || edge === null) return;
    const age = Date.now() / 1000 - edge;
    const far = isMinutePeriod(chart.period) ? FAR_MINUTE_S : chart.period === "D" ? FAR_DAILY_S : FAR_LONG_S;
    const box = element.getBoundingClientRect();
    const near = boxAt(box.left + box.width / 2, box.top + 72);
    if (pans.length >= HUNT_DRAGS) {
      pans = [];
      noticed("pick-date", near);
    } else if (age > far) noticed("back-to-live", near);
  };

  let lastMoved: { readonly window: WindowId; readonly at: number } | null = null;
  const afterDrag = (from: NonNullable<typeof press>, event: PointerEvent) => {
    const at = boxAt(event.clientX, event.clientY);
    const { target } = from;
    if (target.closest("[data-value-scrub]")) return learned("legend-drag");
    if (useDrawingSession.getState().tool === "trendline" && event.shiftKey) return learned("straight-line");
    if (target.closest(EDGES)) {
      if (event.altKey) return learned("resize-alone");
      later(() => {
        const before = from.layout.placement.canvas?.rects ?? {};
        const after = useLayoutStore.getState().layout.placement.canvas?.rects ?? {};
        const moved = Object.keys(after).filter((id) => JSON.stringify(before[id as WindowId]) !== JSON.stringify(after[id as WindowId]));
        if (target.closest("[data-resize-handle]") && moved.length < 2) return;
        noticed("resize-alone", at);
      }, 0);
      return;
    }
    const head = target.closest<HTMLElement>("[data-window-header]");
    if (head) {
      const window = head.dataset.windowHeader as WindowId;
      later(() => {
        const layout = useLayoutStore.getState().layout;
        if (layout.placement === from.layout.placement) return;
        const before = from.layout.placement.canvas?.rects;
        const after = layout.placement.canvas?.rects;
        if (before && after && swappedPair(before, after)) return learned("swap-windows");
        const second = lastMoved !== null && lastMoved.window !== window && Date.now() - lastMoved.at < SOON_MS;
        lastMoved = { window, at: Date.now() };
        if (second) noticed("swap-windows", headOf(window) ?? at);
      }, 0);
      return;
    }
    const { tool, mode } = useDrawingSession.getState();
    const drawing = tool !== null || mode !== null;
    const chart = target.closest<HTMLElement>("section[aria-label^='칸 ']");
    if (drawing || !chart || target.closest("[data-chart-control]") || event.clientX - from.x < PAN_PX) return;
    const cell = useSelectionStore.getState().activeCell;
    const now = Date.now();
    pans = [...pans.filter((time) => now - time < HUNT_MS), now];
    later(() => afterPan(cell), SETTLE_MS);
  };

  listen("pointerdown", (event) => {
    press = event.button === 0 && event.target instanceof Element ? { target: event.target, x: event.clientX, y: event.clientY, layout: useLayoutStore.getState().layout } : null;
    pointer = { x: event.clientX, y: event.clientY, at: Date.now() };
  });
  listen("pointerup", (event) => {
    const from = press;
    press = null;
    pointer = { x: event.clientX, y: event.clientY, at: Date.now() };
    if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) >= DRAG_PX) afterDrag(from, event);
  });
  listen("pointercancel", () => { press = null; });

  let closed: { readonly id: WindowId; readonly kind: string; readonly at: number } | null = null;
  let symbolStep: { readonly symbol: string; readonly windows: ReadonlySet<string>; readonly at: number } | null = null;
  const visited = new Map<WindowId, string[]>();
  stops.push(useLayoutStore.subscribe((state, previous) => {
    const { layout } = state;
    const before = previous.layout;
    if (layout === before) return;
    if (layout.id !== before.id) {
      closed = null;
      symbolStep = null;
      visited.clear();
      if (nth("layout", TIMES)) {
        const trigger = document.querySelector("[data-layout-trigger]");
        if (trigger) noticed("open-overview", trigger);
      }
      return;
    }
    if (state.session !== previous.session) return;
    const undone = state.steps.length < previous.steps.length;
    if ((layout.placement.tucked?.length ?? 0) > (before.placement.tucked?.length ?? 0)) learned("tuck-window");
    const old = new Map(before.windows.map((window) => [window.id, window]));
    const kept = new Set(layout.windows.map((window) => window.id));
    const gone = before.windows.filter((window) => !kept.has(window.id));
    const added = layout.windows.filter((window) => !old.has(window.id));
    if (added.length > 1) learned("symbol-set");
    const returned = closed !== null && added.some((window) => window.id === closed?.id);
    if (returned) {
      closed = null;
      learned("undo-close");
      return;
    }
    if (!undone && gone.length === 1 && added.length === 0) {
      closed = { id: gone[0]!.id, kind: gone[0]!.kind, at: Date.now() };
      noticed("undo-close", boxAt(pointer.x, pointer.y));
    } else if (!undone && added.length === 1 && closed?.kind === added[0]!.kind && Date.now() - closed.at < SOON_MS) {
      const { id } = added[0]!;
      closed = null;
      later(() => {
        const head = headOf(id);
        if (head) noticed("tuck-window", head);
      }, 0);
    }
    if (undone) return;

    const changed = new Map<string, string>();
    for (const window of layout.windows) {
      const was = old.get(window.id);
      if (!was || was === window) continue;
      if (was.link !== window.link && window.link !== null) learned("link-windows");
      if ("symbol" in window && "symbol" in was && typeof window.symbol === "string" && window.symbol !== was.symbol) changed.set(window.id, window.symbol);
    }
    const symbols = new Set(changed.values());
    if (symbols.size !== 1) return;
    const [symbol] = symbols;
    const windows = new Set(changed.keys());
    const separately = symbolStep !== null && symbolStep.symbol === symbol && Date.now() - symbolStep.at < SOON_MS && ![...windows].some((id) => symbolStep!.windows.has(id));
    symbolStep = { symbol: symbol!, windows, at: Date.now() };
    const [first] = windows;
    if (separately) {
      const head = headOf(first as WindowId);
      if (head) noticed("link-windows", head);
      return;
    }
    const cell = chartWindows(layout).find((chart) => windows.has(chart.id));
    if (!cell) return;
    const was = chartWindow(before, cell.id);
    const trail = [...(visited.get(cell.id) ?? (was ? [was.symbol as string] : [])), symbol!].slice(-4);
    visited.set(cell.id, trail);
    if (!isAlternating(trail)) return;
    visited.delete(cell.id);
    const head = headOf(cell.id);
    if (head) noticed("symbol-set", head);
  }));

  stops.push(useLayoutStore.subscribe((state, previous) => {
    const cell = useSelectionStore.getState().activeCell;
    const now = chartWindow(state.layout, cell);
    const was = chartWindow(previous.layout, cell);
    if (!now || !was || now.period === was.period || !isMinutePeriod(now.period) || isMinutePeriod(was.period)) return;
    later(() => {
      const toggle = windowElement(cell)?.querySelector("[data-testid=chart-replay-toggle]:not([aria-disabled=true])");
      if (toggle) noticed("book-replay", toggle);
    }, SETTLE_MS);
  }));

  let edited: { readonly cell: WindowId; readonly indicators: unknown } | null = null;
  stops.push(useSelectionStore.subscribe((state, previous) => {
    if (state.chartPop === previous.chartPop) return;
    const indicatorsOf = (cell: WindowId) => chartWindow(useLayoutStore.getState().layout, cell)?.chartSettings.indicators;
    if (state.chartPop) {
      edited ??= { cell: state.chartPop.cellId, indicators: indicatorsOf(state.chartPop.cellId) };
      return;
    }
    const from = edited;
    edited = null;
    if (!from || !onlyNumbersChanged(from.indicators, indicatorsOf(from.cell))) return;
    const value = windowElement(from.cell)?.querySelector("[data-value-scrub]");
    if (value) noticed("legend-drag", value);
  }));

  let picks: { readonly tool: string; readonly count: number } = { tool: "", count: 0 };
  stops.push(useDrawingSession.subscribe((state, previous) => {
    if (state.tool === previous.tool) return;
    const near = () => boxAt(pointer.x, pointer.y);
    if (state.tool === null) {
      const cell = useSelectionStore.getState().activeCell;
      const drawn = (state.cells[cell]?.selected.length ?? 0) > 0;
      if (previous.tool === "trendline" && drawn) noticed("straight-line", near());
      return;
    }
    if (useUiStore.getState().prefs.drawing.keepDrawing) return;
    picks = picks.tool === state.tool ? { tool: state.tool, count: picks.count + 1 } : { tool: state.tool, count: 1 };
    if (picks.count < TIMES) return;
    picks = { tool: state.tool, count: 0 };
    noticed("keep-drawing", near());
  }));
  stops.push(useUiStore.subscribe((state, previous) => {
    if (state.prefs.drawing.keepDrawing && !previous.prefs.drawing.keepDrawing) learned("keep-drawing");
  }));
  stops.push(useJumpBadgeStore.subscribe((state, previous) => {
    if (state.calendarCellId !== null && previous.calendarCellId === null) learned("pick-date");
  }));

  stops.push(useWatchlistStore.subscribe((state, previous) => {
    if (state.lists === previous.lists || Date.now() - pointer.at > SETTLE_MS) return;
    const raised = state.lists.some((list) => {
      const was = previous.lists.find((candidate) => candidate.id === list.id);
      return was !== undefined && [list, ...list.groups].some((now) => {
        const old = [was, ...was.groups].find((candidate) => candidate.id === now.id);
        return old !== undefined && old.symbols.length === now.symbols.length && old.symbols[0] !== now.symbols[0] && old.symbols.includes(now.symbols[0]!);
      });
    });
    if (raised && nth("watch-top", TIMES)) noticed("watch-top", boxAt(pointer.x, pointer.y));
  }));

  stops.push(useScreenerStore.subscribe((state, previous) => {
    if (state.runs === previous.runs) return;
    for (const [id, run] of Object.entries(state.runs)) {
      if (run === previous.runs[id] || run?.kind !== "done") continue;
      if ((run.screen.orWithPrevious?.length ?? 0) > 0) learned("screener-or");
      else if (run.result.rows.length === 0 && run.screen.conditions.length > 1) {
        later(() => {
          const join = document.querySelector("button.sentence-join-button") ?? document.querySelector("[data-kind=screener]");
          if (join) noticed("screener-or", join);
        }, SETTLE_MS);
      }
    }
  }));

  let canceled: { readonly code: string; readonly at: number } | null = null;
  let known = new Set(pendingWrites.snapshot());
  stops.push(pendingWrites.subscribe(() => {
    const writes = pendingWrites.snapshot();
    for (const write of writes) {
      if (known.has(write)) continue;
      if (write.kind === "modifying") learned("amend-order");
      else if (write.kind === "canceling" || write.kind === "canceling-price") canceled = { code: write.code, at: Date.now() };
      else if (write.kind === "sending" && canceled?.code === write.code && Date.now() - canceled.at < SOON_MS) {
        canceled = null;
        const orders = document.querySelector("[data-kind=order]");
        if (orders) noticed("amend-order", orders);
      }
    }
    known = new Set(writes);
  }));

  return () => {
    for (const timer of timers) window.clearTimeout(timer);
    for (const stop of stops) stop();
  };
}
