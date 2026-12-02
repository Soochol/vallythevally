import { type RefObject, useEffect, useState } from "react";

export function usePlotWidth(ref: RefObject<HTMLDivElement | null>, minWidth = 660): number {
  const [width, setWidth] = useState(minWidth);

  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const sync = () => {
      const next = Math.max(minWidth, Math.floor(el.clientWidth));
      setWidth((prev) => (prev === next ? prev : next));
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, minWidth]);

  return width;
}
