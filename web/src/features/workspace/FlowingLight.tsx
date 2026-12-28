import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import type { Axis } from "../../layout/canvas/geometry";
import type { Rect } from "../../layout/placement";

const THICKNESS = 2;

export type LightLine = { axis: Axis; center: number; start: number; length: number; at: number; full: boolean };
type Leaving = { lines: readonly LightLine[]; how: "spread" | "fade" };

const lineRect = ({ axis, center, start, length }: LightLine): Rect =>
  axis === "x" ? { x: center - THICKNESS / 2, y: start, w: THICKNESS, h: length } : { x: start, y: center - THICKNESS / 2, w: length, h: THICKNESS };

export function FlowingLight({ lines, dragging, layer }: { lines: readonly LightLine[]; dragging: boolean; layer?: number }) {
  const before = useRef({ lines, dragging });
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  useLayoutEffect(() => {
    const last = before.current;
    before.current = { lines, dragging };
    if (last.lines.length === 0) return;
    if (last.dragging && !dragging) setLeaving({ lines: last.lines, how: "spread" });
    else if (!dragging && lines.length === 0) setLeaving({ lines: last.lines, how: "fade" });
  });
  const draw = (line: LightLine, how?: Leaving["how"]) => {
    const { x, y, w, h } = lineRect(line);
    const at = line.at - line.start;
    return (
      <div
        key={`${how ?? "lit"}-${line.axis}`}
        data-flowing-light={line.axis}
        data-full={line.full ? "" : undefined}
        data-leaving={how}
        className="flowing-light"
        aria-hidden="true"
        style={{ left: x, top: y, width: w, height: h, zIndex: layer, "--light-at": line.axis === "x" ? `50% ${at}px` : `${at}px 50%` } as CSSProperties}
        onAnimationEnd={how && (() => setLeaving(null))}
      />
    );
  };
  return (
    <>
      {leaving?.lines.map((line) => draw(line, leaving.how))}
      {lines.map((line) => draw(line))}
    </>
  );
}
