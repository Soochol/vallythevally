import { useSyncExternalStore } from "react";
import type { TextWidth } from "../../lib/heat/tileFit";

const MEASURED_AT_PX = 100;
const HANGUL = /[가-힣]/;

const estimatedWidth: TextWidth = (text) => [...text].reduce((sum, char) => sum + (HANGUL.test(char) ? 0.92 : 0.64), 0);

function createTextWidth(): TextWidth {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return estimatedWidth;
  const family = getComputedStyle(document.documentElement).getPropertyValue("--font-sans") || "sans-serif";
  context.font = `500 ${MEASURED_AT_PX}px ${family}`;
  const known = new Map<string, number>();
  return (text) => {
    const found = known.get(text);
    if (found !== undefined) return found;
    const width = context.measureText(text).width / MEASURED_AT_PX;
    known.set(text, width);
    return width;
  };
}

let current: TextWidth | null = null;

function subscribe(listener: () => void) {
  const fonts = document.fonts as FontFaceSet | undefined;
  const remeasure = () => {
    current = null;
    listener();
  };
  fonts?.addEventListener?.("loadingdone", remeasure);
  return () => fonts?.removeEventListener?.("loadingdone", remeasure);
}

function snapshot(): TextWidth {
  current ??= createTextWidth();
  return current;
}

export function useTileTextWidth(): TextWidth {
  return useSyncExternalStore(subscribe, snapshot);
}
