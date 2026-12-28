import { type RefObject, useLayoutEffect, useRef } from "react";

const EDGES = {
  x: { start: "left", end: "right", offset: "offsetLeft", size: "offsetWidth", frame: "clientWidth" },
  y: { start: "top", end: "bottom", offset: "offsetTop", size: "offsetHeight", frame: "clientHeight" },
} as const;

type Axis = keyof typeof EDGES;

const AXES: Record<Axis | "xy", readonly Axis[]> = { x: ["x"], y: ["y"], xy: ["x", "y"] };

export function useSlidingPlate<T extends HTMLElement>(axis: Axis | "xy", chosenIn: (box: T) => HTMLElement | null): {
  readonly box: RefObject<T | null>;
  readonly plate: RefObject<HTMLSpanElement | null>;
} {
  const box = useRef<T>(null);
  const plate = useRef<HTMLSpanElement>(null);
  const find = useRef(chosenIn);
  find.current = chosenIn;
  const replace = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    const frame = box.current;
    const slide = plate.current;
    if (!frame || !slide) return;
    const place = () => {
      const chosen = find.current(frame);
      slide.hidden = chosen === null;
      if (chosen === null) return;
      for (const along of AXES[axis]) {
        const edges = EDGES[along];
        const start = chosen[edges.offset];
        const previous = Number.parseFloat(slide.style[edges.start]);
        if (Number.isFinite(previous) && previous !== start) slide.dataset[axis === "xy" && along === "y" ? "towardY" : "toward"] = start > previous ? edges.end : edges.start;
        slide.style[edges.start] = `${start}px`;
        slide.style[edges.end] = `${frame[edges.frame] - start - chosen[edges.size]}px`;
      }
    };
    replace.current = place;
    place();
    const resized = new ResizeObserver(place);
    resized.observe(frame);
    const changed = new MutationObserver(place);
    changed.observe(frame, { childList: true, subtree: true, characterData: true, attributeFilter: ["aria-pressed", "aria-current", "aria-checked", "aria-selected", "data-shown"] });
    return () => {
      resized.disconnect();
      changed.disconnect();
      replace.current = undefined;
    };
  }, [axis]);
  useLayoutEffect(() => replace.current?.());
  return { box, plate };
}
