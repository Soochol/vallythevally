import { type RefObject, useLayoutEffect, useState } from "react";

const SHORT_BELOW_PX = 300;

export function useShortPanel(inside: RefObject<HTMLElement | null>): boolean {
  const [short, setShort] = useState(false);
  useLayoutEffect(() => {
    const panel = inside.current?.closest("aside");
    if (!panel || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const { height } = panel.getBoundingClientRect();
      setShort(height > 0 && height < SHORT_BELOW_PX);
    };
    const sizes = new ResizeObserver(measure);
    sizes.observe(panel);
    measure();
    return () => sizes.disconnect();
  }, [inside]);
  return short;
}
