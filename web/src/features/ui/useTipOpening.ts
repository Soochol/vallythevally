import { type FocusEvent, type PointerEvent, type RefObject, useEffect, useRef, useState } from "react";

const HOVER_DELAY_MS = 200;

type Opened = "hover" | "focus" | "pinned";

interface TipOpening {
  readonly open: boolean;
  readonly close: () => void;
  readonly triggerProps: {
    onPointerEnter(event: PointerEvent<HTMLButtonElement>): void;
    onPointerLeave(): void;
    onFocus(event: FocusEvent<HTMLButtonElement>): void;
    onBlur(): void;
    onClick(): void;
  };
}

export function useTipOpening(button: RefObject<HTMLButtonElement | null>): TipOpening {
  const [opened, setOpened] = useState<Opened | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const open = opened !== null;
  const close = () => {
    clearTimeout(hoverTimer.current);
    setOpened(null);
  };
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  useEffect(() => {
    const node = button.current;
    if (!open || !node) return;
    const at = node.getBoundingClientRect();
    const closeWhenMoved = () => {
      const now = node.getBoundingClientRect();
      if (now.top !== at.top || now.left !== at.left) setOpened(null);
    };
    window.addEventListener("scroll", closeWhenMoved, true);
    return () => window.removeEventListener("scroll", closeWhenMoved, true);
  }, [button, open]);
  return {
    open,
    close,
    triggerProps: {
      onPointerEnter(event) {
        if (event.pointerType === "touch") return;
        clearTimeout(hoverTimer.current);
        hoverTimer.current = setTimeout(() => setOpened((now) => now ?? "hover"), HOVER_DELAY_MS);
      },
      onPointerLeave() {
        clearTimeout(hoverTimer.current);
        setOpened((now) => (now === "hover" ? null : now));
      },
      onFocus(event) {
        if (event.currentTarget.matches(":focus-visible")) setOpened((now) => now ?? "focus");
      },
      onBlur: close,
      onClick() {
        clearTimeout(hoverTimer.current);
        setOpened((now) => (now === "pinned" ? null : "pinned"));
      },
    },
  };
}
