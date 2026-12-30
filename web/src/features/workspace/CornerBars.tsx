import { useId, useLayoutEffect, useRef } from "react";
import { ARM, type CornerBar } from "./edgeBars";
import "./edge-bars.css";

export function CornerBars({ bars, held, raised, layer }: { bars: readonly CornerBar[]; held: boolean; raised: boolean; layer: number }) {
  const fade = useId();
  const last = useRef(bars);
  useLayoutEffect(() => {
    if (bars.length > 0) last.current = bars;
  });
  const shown = bars.length > 0;
  return (
    <svg className="corner-bars" data-shown={shown ? "" : undefined} data-held={held ? "" : undefined} data-raised={raised ? "" : undefined} aria-hidden="true" style={{ zIndex: layer }}>
      {(shown ? bars : last.current).map(({ window, path, middle }) => (
        <g key={window}>
          <radialGradient id={`${fade}-${window}`} gradientUnits="userSpaceOnUse" cx={middle.x} cy={middle.y} r={ARM}>
            <stop offset="25%" />
            <stop offset="100%" stopOpacity={0} />
          </radialGradient>
          <path data-corner-bar={window} d={path} stroke={`url(#${fade}-${window})`} />
        </g>
      ))}
    </svg>
  );
}
