import { type PointerEvent, type RefObject, useMemo, useRef } from "react";

interface HoverPlate {
  readonly plate: RefObject<HTMLSpanElement | null>;
  readonly track: {
    onPointerOver(event: PointerEvent<HTMLElement>): void;
    onPointerLeave(): void;
    onDragStart(): void;
  };
}

export function useHoverPlate(rowSelector: string): HoverPlate {
  const plate = useRef<HTMLSpanElement>(null);
  const track = useMemo(() => {
    const hide = () => {
      if (plate.current) delete plate.current.dataset.shown;
    };
    return {
      onPointerOver(event: PointerEvent<HTMLElement>) {
        const slide = plate.current;
        const row = (event.target as Element).closest<HTMLElement>(rowSelector);
        if (!slide || event.pointerType === "touch") return;
        if (!row || row.getAttribute("aria-current") === "true") {
          hide();
          return;
        }
        const box = row.getBoundingClientRect();
        const appearing = slide.dataset.shown === undefined;
        if (appearing) slide.style.transition = "none";
        const frame = event.currentTarget.getBoundingClientRect();
        slide.style.height = `${box.height}px`;
        slide.style.left = `${box.left - frame.left}px`;
        slide.style.right = `${frame.right - box.right}px`;
        slide.style.transform = `translateY(${box.top - frame.top}px)`;
        if (appearing) {
          slide.getBoundingClientRect();
          slide.style.transition = "";
        }
        slide.dataset.shown = "";
      },
      onPointerLeave: hide,
      onDragStart: hide,
    };
  }, [rowSelector]);
  return { plate, track };
}
