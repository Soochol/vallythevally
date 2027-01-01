import {
  LIST_COLUMN_GAP,
  LIST_EDGE,
  LIST_LINE_MIN,
  LIST_LINE_WIDTH,
  LIST_MARK_WIDTH,
  LIST_NAME_MIN,
  LIST_PRICE_WIDTH,
} from "../../layout/listMetrics";
import { scaleWatchWidth, WATCH_BASE_ROW_FONT_PX, watchMinColumnWidth } from "../../layout/windows/watchSizing";
import { WATCH_EXTRA_COLUMNS, type WatchExtraColumn } from "../../lib/watchlist";
import { fitByPriority } from "../list/fitByPriority";

const EXTRA_WIDTH = 64;
const NAME_MIN_BESIDE_LINE = 58;
const LINE_BESIDE_EXTRAS = 126;

export type DayLinePlace = "column" | "none";

export interface WatchFit {
  readonly shown: readonly WatchExtraColumn[];
  readonly line: DayLinePlace;
}

export const columnTemplate = ({ shown, line }: WatchFit, rowFontPx: number) =>
  [
    `${LIST_MARK_WIDTH}px`,
    ...(line === "column" ? [`minmax(${scaleWatchWidth(NAME_MIN_BESIDE_LINE, rowFontPx)}px,1fr)`, `minmax(${LIST_LINE_MIN}px,${LIST_LINE_WIDTH}px)`] : ["minmax(0,1fr)"]),
    ...shown.map(() => `${scaleWatchWidth(EXTRA_WIDTH, rowFontPx)}px`),
    `${scaleWatchWidth(LIST_PRICE_WIDTH, rowFontPx)}px`,
  ].join(" ");

export const WATCH_MIN_COLUMN_WIDTH = watchMinColumnWidth(WATCH_BASE_ROW_FONT_PX);

export const lineFittedWidth = (rowFontPx: number, edgePx = LIST_EDGE) => watchMinColumnWidth(rowFontPx, edgePx) - scaleWatchWidth(LIST_NAME_MIN, rowFontPx) + scaleWatchWidth(NAME_MIN_BESIDE_LINE, rowFontPx) + LIST_COLUMN_GAP + LIST_LINE_MIN;

export const fittedWidth = (shown: readonly WatchExtraColumn[], rowFontPx: number, edgePx = LIST_EDGE) =>
  shown.length === 0
    ? watchMinColumnWidth(rowFontPx, edgePx)
    : watchMinColumnWidth(rowFontPx, edgePx) + LIST_COLUMN_GAP + LINE_BESIDE_EXTRAS + shown.length * (LIST_COLUMN_GAP + scaleWatchWidth(EXTRA_WIDTH, rowFontPx));

export function fitWatchRow(chosen: readonly WatchExtraColumn[], width: number, rowFontPx: number, edgePx = LIST_EDGE): WatchFit {
  const shown = fitByPriority(chosen, { keepOrder: WATCH_EXTRA_COLUMNS, fits: (kept) => fittedWidth(kept, rowFontPx, edgePx) <= width });
  return { shown, line: lineFittedWidth(rowFontPx, edgePx) <= width ? "column" : "none" };
}
