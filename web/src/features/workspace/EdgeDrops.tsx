import { useLayoutEffect, useRef } from "react";
import type { Axis } from "../../layout/canvas/geometry";
import { createEdgeDrops, type EdgeGrips } from "./edgeDropMotion";

export function EdgeDrops({ axis, grips, dragging, layer }: { axis: Axis; grips: EdgeGrips | null; dragging: boolean; layer: number }) {
  const host = useRef<HTMLDivElement>(null);
  const drops = useRef<ReturnType<typeof createEdgeDrops> | null>(null);
  const shown = grips?.axis === axis ? grips : null;
  useLayoutEffect(() => {
    const created = createEdgeDrops(host.current!, axis);
    drops.current = created;
    return () => created.stop();
  }, [axis]);
  useLayoutEffect(() => drops.current?.follow(shown, dragging));
  return (
    <>
      <svg className="edge-drops-merge" aria-hidden="true">
        <filter id={`edge-drops-${axis}`} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feGaussianBlur stdDeviation="2.2" />
          <feColorMatrix values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 16 -6" />
        </filter>
      </svg>
      <div ref={host} hidden data-edge-drops={axis} className="edge-drops" aria-hidden="true" style={{ zIndex: layer, filter: `url(#edge-drops-${axis})` }} />
    </>
  );
}
