import { type MouseEvent, type PointerEvent, useEffect, useRef } from "react";
import type { WatchRowRef } from "../../lib/watchlist";
import { LONG_PRESS_MOVE_PX, LONG_PRESS_MS } from "./useLongPress";

export interface PressedRow {
  readonly row: WatchRowRef;
  readonly name: string;
  readonly main: HTMLElement;
}

interface RowPressOptions {
  readonly enabled: boolean;
  readonly onHold: (pressed: PressedRow, pointerId: number, x: number, y: number) => void;
  readonly onMenu: (pressed: PressedRow, x: number, y: number) => void;
}

interface Hold {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

const rowElementOf = (target: EventTarget): HTMLElement | null =>
  target instanceof Element ? target.closest<HTMLElement>("tr[data-code]") : null;

function pressedRowOf(element: HTMLElement): PressedRow | null {
  const main = element.querySelector<HTMLElement>("[data-main]");
  const { code, groupId } = element.dataset;
  if (main === null || code === undefined || groupId === undefined) return null;
  return { row: { code, groupId }, name: main.dataset.name ?? code, main };
}

export function useRowPress({ enabled, onHold, onMenu }: RowPressOptions) {
  const held = useRef<Hold | null>(null);
  const fired = useRef(false);
  const release = () => {
    if (held.current !== null) clearTimeout(held.current.timer);
    held.current = null;
  };
  useEffect(() => release, []);
  useEffect(() => {
    if (!enabled) release();
  }, [enabled]);

  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      fired.current = false;
      release();
      if (!enabled || event.button > 0) return;
      const element = rowElementOf(event.target);
      if (element === null) return;
      const { pointerId: id, clientX: x, clientY: y } = event;
      const timer = setTimeout(() => {
        held.current = null;
        const pressed = pressedRowOf(element);
        if (pressed === null) return;
        fired.current = true;
        onHold(pressed, id, x, y);
      }, LONG_PRESS_MS);
      held.current = { id, x, y, timer };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const hold = held.current;
      if (hold !== null && hold.id === event.pointerId && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > LONG_PRESS_MOVE_PX) release();
    },
    onPointerUp: release,
    onPointerCancel: release,
    onClickCapture: (event: MouseEvent<HTMLElement>) => {
      if (!fired.current) return;
      fired.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
    onClick: (event: MouseEvent<HTMLElement>) => {
      if (event.target instanceof Element && event.target.closest("button, a, input, textarea")) return;
      const element = rowElementOf(event.target);
      element?.querySelector<HTMLElement>("[data-main]")?.click();
    },
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      const element = rowElementOf(event.target);
      const pressed = element === null ? null : pressedRowOf(element);
      if (pressed === null) return;
      event.preventDefault();
      event.stopPropagation();
      if ((event.nativeEvent as globalThis.PointerEvent).pointerType !== "touch") onMenu(pressed, event.clientX, event.clientY);
    },
  };
}
