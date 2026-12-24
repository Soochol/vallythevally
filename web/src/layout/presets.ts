import type { LayoutSync } from "../api/generated/LayoutSync";
import type { Venue } from "../api/generated/Venue";
import { type IndicatorColor, initialColorsFor, KINDS } from "../chart/indicators/kinds";
import { addIndicator, type ChartSettings, defaultChartSettings, type PeriodSettingsMap } from "../chart/settings";
import type { EditableLayout } from "../stores/layout";
import { type TemplateWindow, withDefaultChartSettings } from "./chartDefaults";
import { defaultRanking } from "./ranking";
import { contentMinSize, windowId, type WindowId, type WindowIdentity } from "./kinds";
import { minWindowSize, WINDOW_GAP, type Size } from "./canvas/geometry";
import type { DockNode, Placement, Rect } from "./placement";
import { DEFAULT_LAYOUT_ID } from "../stores/layoutModel";

export type LayoutPresetId = "default";

export interface LayoutPreset {
  readonly id: LayoutPresetId;
  readonly name: string;
  readonly summary: string;
  readonly sync: LayoutSync;
  readonly windows: readonly TemplateWindow[];
  readonly placement: Placement;
}

const DEFAULT_SYNC: LayoutSync = { crosshair: true, scroll: true, crosshairScope: "all" };

function group(id: string, tab: WindowId): DockNode {
  return { kind: "group", id, tabs: [tab], active: tab };
}

function split(dir: "row" | "column", ratio: number, first: DockNode, second: DockNode): DockNode {
  return { kind: "split", dir, ratio, first, second };
}

function canvas(entries: readonly (readonly [WindowId, Rect])[]): NonNullable<Placement["canvas"]> {
  return {
    rects: Object.fromEntries(entries) as Record<WindowId, Rect>,
    order: entries.map(([id]) => id),
  };
}

const DEFAULT_CHART = windowId("cell-0");
const WATCHLIST = windowId("watchlist");
const SCREENER = windowId("screener");

export const LAYOUT_PRESETS: readonly LayoutPreset[] = Object.freeze([
  {
    id: "default",
    name: "기본",
    summary: "차트와 관심종목·스크리너를 나란히 봅니다",
    sync: DEFAULT_SYNC,
    windows: [
      { id: DEFAULT_CHART, link: "a", kind: "chart", symbol: "005930", period: "D" },
      { id: WATCHLIST, link: "a", kind: "watchlist" },
      { id: SCREENER, link: "a", kind: "screener" },
    ],
    placement: {
      v: 1,
      dock: {
        root: split("row", 0.72, group("g1", DEFAULT_CHART), split("column", 0.5, group("g2", WATCHLIST), group("g3", SCREENER))),
        floats: [],
      },
      canvas: canvas([
        [DEFAULT_CHART, { x: 0, y: 0, w: 0.72, h: 1 }],
        [SCREENER, { x: 0.728, y: 0.505, w: 0.272, h: 0.495 }],
        [WATCHLIST, { x: 0.728, y: 0, w: 0.272, h: 0.495 }],
      ]),
    },
  },
]);

const PRESETS_BY_ID: Readonly<Record<LayoutPresetId, LayoutPreset>> = Object.freeze({
  default: LAYOUT_PRESETS[0]!,
});

export function presetById(id: LayoutPresetId): LayoutPreset {
  return PRESETS_BY_ID[id];
}

const sameWindows = (preset: readonly TemplateWindow[], windows: readonly WindowIdentity[]): boolean =>
  preset.length === windows.length && preset.every((window) => windows.some((other) => other.id === window.id && other.kind === window.kind));

export function presetPlacementFor(windows: readonly WindowIdentity[]): Placement | null {
  const preset = LAYOUT_PRESETS.find((candidate) => sameWindows(candidate.windows, windows));
  return preset ? structuredClone(preset.placement) : null;
}

const VISITOR_FIRST_SYMBOL = "005930";
const VISITOR_DAILY = windowId("cell-0");
const VISITOR_MINUTE = windowId("cell-1");
const VISITOR_BOOK = windowId("book");
const VISITOR_TRADES = windowId("trades");
const VISITOR_PROGRAM = windowId("program");
const VISITOR_RANKING = windowId("ranking");

const VISITOR_BOOK_COLUMN = 0.2;
const VISITOR_RANKING_COLUMN = 0.21;
const VISITOR_DAILY_HEIGHT = 0.45;
const VISITOR_ROW_GAP = 0.008;

function visitorPlacement(area: Size): Placement {
  const areaWidth = area.w;
  const gap = WINDOW_GAP / areaWidth;
  const tradesMin = contentMinSize("trades").w;
  const programMin = contentMinSize("program").w;
  const middle = Math.max(VISITOR_BOOK_COLUMN, (tradesMin + programMin) / areaWidth + 2 * gap);
  const ranking = Math.max(VISITOR_RANKING_COLUMN, contentMinSize("ranking").w / areaWidth);
  const charts = 1 - middle - ranking;
  const tradesShare = tradesMin / (tradesMin + programMin);
  const trades = (middle - 2 * gap) * tradesShare;
  const bookHeight = Math.max(VISITOR_DAILY_HEIGHT, minWindowSize("book").h / area.h);
  const column = (height: number) => ({ upper: { y: 0, h: height }, bottom: { y: height + VISITOR_ROW_GAP, h: 1 - height - VISITOR_ROW_GAP } });
  const chart = column(VISITOR_DAILY_HEIGHT);
  const tape = column(bookHeight);
  return {
    v: 1,
    dock: {
      root: split(
        "row",
        charts,
        split("column", VISITOR_DAILY_HEIGHT, group("g1", VISITOR_DAILY), group("g2", VISITOR_MINUTE)),
        split("row", middle / (middle + ranking), split("column", bookHeight, group("g3", VISITOR_BOOK), split("row", tradesShare, group("g4", VISITOR_TRADES), group("g5", VISITOR_PROGRAM))), group("g6", VISITOR_RANKING)),
      ),
      floats: [],
    },
    canvas: canvas([
      [VISITOR_DAILY, { x: 0, w: charts - gap, ...chart.upper }],
      [VISITOR_MINUTE, { x: 0, w: charts - gap, ...chart.bottom }],
      [VISITOR_BOOK, { x: charts, w: middle - gap, ...tape.upper }],
      [VISITOR_TRADES, { x: charts, w: trades, ...tape.bottom }],
      [VISITOR_PROGRAM, { x: charts + trades + gap, w: middle - 2 * gap - trades, ...tape.bottom }],
      [VISITOR_RANKING, { x: charts + middle, y: 0, w: ranking, h: 1 }],
    ]),
  };
}

function withPanelIndicator(settings: ChartSettings, kind: "quoteTotals" | "programFlow", color: IndicatorColor): ChartSettings {
  const spec = KINDS[kind].defaults;
  const ids = [`visitor-${kind}`, `visitor-${kind}-panel`];
  return addIndicator(settings, spec, { colors: initialColorsFor(spec, color), width: 1 }, () => ids.shift()!, "panel").settings;
}

export function visitorLayout(venue: Venue, area: Size): EditableLayout {
  const minute = withPanelIndicator(withPanelIndicator(defaultChartSettings("15m"), "quoteTotals", "ind-2"), "programFlow", "ind-3");
  return {
    id: DEFAULT_LAYOUT_ID,
    name: "기본",
    sync: structuredClone(DEFAULT_SYNC),
    windows: [
      { id: VISITOR_DAILY, link: "a", kind: "chart", symbol: VISITOR_FIRST_SYMBOL, period: "D", chartSettings: defaultChartSettings("D") },
      { id: VISITOR_MINUTE, link: "a", kind: "chart", symbol: VISITOR_FIRST_SYMBOL, period: "15m", chartSettings: minute },
      { id: VISITOR_BOOK, link: "a", kind: "book" },
      { id: VISITOR_TRADES, link: "a", kind: "trades" },
      { id: VISITOR_PROGRAM, link: "a", kind: "program" },
      { id: VISITOR_RANKING, link: "a", kind: "ranking", ranking: defaultRanking(venue) },
    ],
    placement: visitorPlacement(area),
  };
}

export function layoutFromPreset(preset: LayoutPreset, id: string, name: string, templates: PeriodSettingsMap): EditableLayout {
  return {
    id,
    name,
    sync: structuredClone(preset.sync),
    windows: withDefaultChartSettings(structuredClone(preset.windows), templates),
    placement: structuredClone(preset.placement),
  };
}
