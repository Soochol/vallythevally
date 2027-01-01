import { LIST_LINE_WIDTH } from "../../layout/listMetrics";

const PICTURE_PADDING_PX = 16;
const PICTURE_MIN_PX = 48;
const NAME_MIN_PX = 78;
const NAME_MAX_PX = 150;
const NAME_SHARE = 0.27;
const HIDE_BELOW_PX = 290;

export function pictureColumnWidth(windowPx: number, otherColumnsPx: number): number | null {
  if (windowPx < HIDE_BELOW_PX) return null;
  const name = Math.round(Math.min(NAME_MAX_PX, Math.max(NAME_MIN_PX, windowPx * NAME_SHARE)));
  const room = windowPx - otherColumnsPx - name;
  return room >= PICTURE_MIN_PX ? Math.min(room, PICTURE_PADDING_PX + LIST_LINE_WIDTH) : null;
}
