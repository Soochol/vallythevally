import { type CSSProperties, useLayoutEffect, useRef } from "react";
import { type EdgeGrip, layBars } from "./edgeBars";
import type { LightLine } from "./FlowingLight";
import "./edge-bars.css";

export function EdgeBars({ grip, held, raised, joined, layer }: { grip: EdgeGrip | null; held: boolean; raised: boolean; joined: LightLine | null; layer: number }) {
  const last = useRef<EdgeGrip | null>(null);
  useLayoutEffect(() => {
    if (grip) last.current = grip;
  });
  const drawn = grip ?? last.current;
  const bars = drawn && layBars(drawn);
  return (
    <>
      {joined && (
        <div
          className="edge-join"
          data-edge-join={joined.axis}
          aria-hidden="true"
          style={{ zIndex: layer, ...(joined.axis === "x" ? { left: joined.center, top: joined.start, height: joined.length } : { left: joined.start, top: joined.center, width: joined.length }) }}
        />
      )}
      <div
        className="edge-bars"
        data-edge-bars={grip ? (grip.shared ? "shared" : "window") : undefined}
        data-held={held ? "" : undefined}
        data-raised={raised ? "" : undefined}
        data-axis={drawn?.axis}
        aria-hidden="true"
        style={{ zIndex: layer, ...(bars && { left: drawn.axis === "x" ? bars.across : bars.along, top: drawn.axis === "x" ? bars.along : bars.across, "--bar-length": `${bars.length}px`, "--bars-apart": `${bars.apart}px` }) } as CSSProperties}
      >
        <i />
        <i />
      </div>
    </>
  );
}
