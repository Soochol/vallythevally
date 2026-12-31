import { type RefObject, useLayoutEffect, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { reducesMotion } from "../../lib/motion";

const GLIDE_MS = 360;

interface Shown {
  readonly view: string;
  readonly start: number;
  readonly places: ReadonlyMap<SymbolCode, number>;
}

export function useRowGlide(table: RefObject<HTMLTableElement | null>, codes: readonly SymbolCode[], start = 0, view = ""): void {
  const shown = useRef<Shown | null>(null);
  const key = codes.join(",");
  useLayoutEffect(() => {
    const before = shown.current;
    const now = key === "" ? [] : key.split(",");
    shown.current = { view, start, places: new Map(now.map((code, at) => [code, start + at])) };
    const lines = [...(table.current?.tBodies[0]?.rows ?? [])].filter((line) => line.ariaHidden !== "true");
    const height = lines[0]?.offsetHeight ?? 0;
    if (before === null || before.view !== view || before.places.size === 0 || height === 0 || reducesMotion()) return;
    const end = before.start + before.places.size;
    now.forEach((code, index) => {
      const at = start + index;
      const from = before.places.get(code);
      if (from === at || (from === undefined && (at < before.start || at >= end))) return;
      const first = from === undefined ? { opacity: 0 } : { transform: `translateY(${(from - at) * height}px)` };
      const last = from === undefined ? { opacity: 1 } : { transform: "none" };
      lines[index]?.animate([first, last], { duration: GLIDE_MS, easing: "cubic-bezier(.2,.8,.2,1)" });
    });
  }, [table, key, start, view]);
}
