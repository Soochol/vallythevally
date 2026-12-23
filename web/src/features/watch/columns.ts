import {
  LIST_COLUMN_GAP,
  LIST_EDGE,
  LIST_NAME_COMFORT,
  LIST_NAME_MIN,
  LIST_PRICE_WIDTH,
  LIST_QUOTE_WIDTH,
  WATCH_MARK_WIDTH,
} from "../../layout/listMetrics";
import { scaleWatchWidth, WATCH_BASE_ROW_FONT_PX, watchMinColumnWidth } from "../../layout/windows/watchSizing";
import { WATCH_EXTRA_COLUMNS, type WatchExtraColumn } from "../../lib/watchlist";
import { fitByPriority } from "../list/fitByPriority";

const EXTRA_WIDTH = 64;

const quoteWidth = (withChange: boolean, rowFontPx: number) => scaleWatchWidth(withChange ? LIST_QUOTE_WIDTH : LIST_PRICE_WIDTH, rowFontPx);

export interface WatchFit {
  readonly shown: readonly WatchExtraColumn[];
  readonly withChange: boolean;
}

export const columnTemplate = ({ shown, withChange }: WatchFit, rowFontPx: number) =>
  [`${WATCH_MARK_WIDTH}px`, "minmax(0,1fr)", ...shown.map(() => `${scaleWatchWidth(EXTRA_WIDTH, rowFontPx)}px`), `${quoteWidth(withChange, rowFontPx)}px`].join(" ");

const widthWithName = (nameWidth: number, { shown, withChange }: WatchFit, rowFontPx: number, edgePx: number) =>
  edgePx * 2
  + WATCH_MARK_WIDTH
  + LIST_COLUMN_GAP + nameWidth
  + shown.length * (LIST_COLUMN_GAP + scaleWatchWidth(EXTRA_WIDTH, rowFontPx))
  + LIST_COLUMN_GAP + quoteWidth(withChange, rowFontPx);

export const fittedWidth = (shown: readonly WatchExtraColumn[], rowFontPx: number, edgePx = LIST_EDGE) =>
  widthWithName(scaleWatchWidth(LIST_NAME_MIN, rowFontPx), { shown, withChange: false }, rowFontPx, edgePx);

export const changeFittedWidth = (shown: readonly WatchExtraColumn[], rowFontPx: number, edgePx = LIST_EDGE) =>
  widthWithName(LIST_NAME_COMFORT, { shown, withChange: true }, rowFontPx, edgePx);

export const WATCH_MIN_COLUMN_WIDTH = watchMinColumnWidth(WATCH_BASE_ROW_FONT_PX);

export function fitWatchRow(chosen: readonly WatchExtraColumn[], width: number, rowFontPx: number, edgePx = LIST_EDGE): WatchFit {
  const shown = fitByPriority(chosen, { keepOrder: WATCH_EXTRA_COLUMNS, fits: (kept) => fittedWidth(kept, rowFontPx, edgePx) <= width });
  return { shown, withChange: changeFittedWidth(shown, rowFontPx, edgePx) <= width };
}
