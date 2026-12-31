import { type RefObject, useLayoutEffect, useRef } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { reducesMotion } from "../../lib/motion";

const GLIDE_MS = 360;

export function useRowGlide(table: RefObject<HTMLTableElement | null>, rows: readonly RankingRow[]): void {
  const places = useRef<ReadonlyMap<SymbolCode, number>>(new Map());
  useLayoutEffect(() => {
    const before = places.current;
    places.current = new Map(rows.map((row, at) => [row.code, at]));
    const lines = table.current?.tBodies[0]?.rows;
    const height = lines?.[0]?.offsetHeight ?? 0;
    if (lines === undefined || before.size === 0 || height === 0 || reducesMotion()) return;
    rows.forEach((row, at) => {
      const from = before.get(row.code);
      if (from === at || (from === undefined && at >= before.size)) return;
      const start = from === undefined ? { opacity: 0 } : { transform: `translateY(${(from - at) * height}px)` };
      const end = from === undefined ? { opacity: 1 } : { transform: "none" };
      lines[at]?.animate([start, end], { duration: GLIDE_MS, easing: "cubic-bezier(.2,.8,.2,1)" });
    });
  }, [table, rows]);
}
