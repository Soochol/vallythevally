import { type MouseEvent, type PointerEvent, useEffect, useRef } from "react";

export const LONG_PRESS_MS = 450;
export const LONG_PRESS_MOVE_PX = 8;

interface Press {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

export function useLongPress(onPress: (x: number, y: number, pressed: HTMLElement) => void) {
  const held = useRef<Press | null>(null);
  const fired = useRef(false);
  const release = () => {
    if (held.current !== null) clearTimeout(held.current.timer);
    held.current = null;
  };
  useEffect(() => release, []);
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      fired.current = false;
      release();
      if (event.button > 0 || event.pointerType === "mouse") return;
      const { pointerId: id, clientX: x, clientY: y, currentTarget } = event;
      const timer = setTimeout(() => {
        held.current = null;
        fired.current = true;
        onPress(x, y, currentTarget);
      }, LONG_PRESS_MS);
      held.current = { id, x, y, timer };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const press = held.current;
      if (press !== null && press.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > LONG_PRESS_MOVE_PX) release();
    },
    onPointerUp: release,
    onPointerCancel: release,
    onClickCapture: (event: MouseEvent<HTMLElement>) => {
      if (!fired.current) return;
      fired.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
