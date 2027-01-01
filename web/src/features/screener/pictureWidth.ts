import { LIST_LINE_MIN, LIST_LINE_WIDTH } from "../../layout/listMetrics";

const PICTURE_PADDING_PX = 16;
const NAME_MIN_PX = 66;

export function pictureColumnWidth(windowPx: number, otherColumnsPx: number): number | null {
  const spare = windowPx - otherColumnsPx - NAME_MIN_PX - PICTURE_PADDING_PX - LIST_LINE_MIN;
  return spare < 0 ? null : PICTURE_PADDING_PX + Math.min(LIST_LINE_WIDTH, LIST_LINE_MIN + Math.floor(spare / 2));
}
