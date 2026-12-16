import { type PointerEvent as ReactPointerEvent, useLayoutEffect, useRef, useState } from "react";
import { type FillDot, dotHitWidths } from "./replayFillDots";
import { ratioAtSec, type SecondRange } from "./replayTimeline";

export function ReplayFillDots({
  dots,
  range,
  onPick,
  onGrab,
}: {
  readonly dots: readonly FillDot[];
  readonly range: SecondRange;
  readonly onPick: (second: number) => void;
  readonly onGrab: (event: ReactPointerEvent<HTMLButtonElement>, second: number) => void;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (layer === null) return;
    const measure = () => setWidth(layer.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(layer);
    return () => observer.disconnect();
  }, []);

  const ratios = dots.map((dot) => ratioAtSec(dot.second, range));
  const hits = width > 0 ? dotHitWidths(ratios.map((ratio) => ratio * width)) : null;

  return (
    <div ref={layerRef} className="chart-replay-fills">
      {dots.map((dot, index) => (
        <button
          key={dot.second}
          type="button"
          className="chart-replay-fill-dot"
          data-testid="replay-fill-dot"
          data-second={dot.second}
          data-sides={dot.sides}
          title={dot.label}
          aria-label={dot.label}
          style={{ left: `${(ratios[index]! * 100).toFixed(3)}%`, width: hits === null ? undefined : hits[index] }}
          onPointerDown={(event) => onGrab(event, dot.second)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(dot.second)}
        >
          <span className="chart-replay-fill-mark" />
        </button>
      ))}
    </div>
  );
}
