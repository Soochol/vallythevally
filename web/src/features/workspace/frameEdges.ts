import { countOverlaps } from "../../layout/canvas/geometry";
import type { WindowId } from "../../layout/kinds";
import type { Rect } from "../../layout/placement";

const TOUCHING_SLACK = 1;

const grown = ({ x, y, w, h }: Rect): Rect => ({ x: x - TOUCHING_SLACK, y: y - TOUCHING_SLACK, w: w + TOUCHING_SLACK * 2, h: h + TOUCHING_SLACK * 2 });

const covers = (above: Rect, below: Rect): boolean =>
  above.x <= below.x + TOUCHING_SLACK && above.y <= below.y + TOUCHING_SLACK
  && above.x + above.w >= below.x + below.w - TOUCHING_SLACK && above.y + above.h >= below.y + below.h - TOUCHING_SLACK;

export function framesWithoutGap(boxes: ReadonlyMap<WindowId, Rect>, layers: ReadonlyMap<WindowId, number>): ReadonlySet<WindowId> {
  const bottomUp = [...boxes].sort(([a], [b]) => (layers.get(a) ?? 0) - (layers.get(b) ?? 0));
  return new Set(bottomUp.filter(([, box], index) => bottomUp.slice(0, index).some(([, below]) => !covers(box, below) && countOverlaps([grown(box), below]) > 0)).map(([id]) => id));
}
