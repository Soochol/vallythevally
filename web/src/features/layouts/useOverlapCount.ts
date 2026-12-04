import { useMemo } from "react";
import { fitCanvas, rectsForArea } from "../../layout/canvas/arrange";
import { countOverlaps } from "../../layout/canvas/geometry";
import { useLayoutStore, windowRefs } from "../../stores/layout";
import { useLadderDensity } from "../../stores/ui";

export function useOverlapCount(): number {
  const density = useLadderDensity();
  const canvasPlacement = useLayoutStore((s) => s.layout.placement.canvas);
  const canvasArea = useLayoutStore((s) => s.canvasArea);
  const windows = useLayoutStore((s) => s.layout.windows);
  return useMemo(() => {
    if (!canvasArea) return 0;
    const refs = windowRefs(windows, density);
    const fitted = fitCanvas(canvasPlacement, refs, canvasArea);
    return countOverlaps(Object.values(rectsForArea(fitted, refs, canvasArea)));
  }, [canvasArea, canvasPlacement, windows, density]);
}
