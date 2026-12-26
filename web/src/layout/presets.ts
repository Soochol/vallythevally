import type { LayoutSync } from "../api/generated/LayoutSync";
import type { Venue } from "../api/generated/Venue";
import { type IndicatorColor, initialColorsFor, KINDS } from "../chart/indicators/kinds";
import { addIndicator, type ChartSettings, defaultChartSettings, type PeriodSettingsMap } from "../chart/settings";
import type { EditableLayout } from "../stores/layout";
import { type TemplateWindow, withDefaultChartSettings } from "./chartDefaults";
import { defaultRanking } from "./ranking";
import { contentMinSize, windowId, type WindowId, type WindowIdentity, type WindowKind } from "./kinds";
import { minWindowSize, WINDOW_GAP, type Size } from "./canvas/geometry";
import type { DockNode, Placement, Rect } from "./placement";
import { blankWindow, DEFAULT_LAYOUT_ID, DEFAULT_ORDER_VENUE } from "../stores/layoutModel";

export type LayoutPresetId = "default";

export interface LayoutPreset {
  readonly id: LayoutPresetId;
  readonly name: string;
  readonly sync: LayoutSync;
  readonly windows: readonly TemplateWindow[];
  readonly placementFor: (screen: Size) => Placement;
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

const THREE_WINDOW_KINDS: ReadonlyMap<WindowId, WindowKind> = new Map([[DEFAULT_CHART, "chart"], [WATCHLIST, "watchlist"], [SCREENER, "screener"]]);

export const THREE_WINDOW_PLACEMENT: Placement = Object.freeze({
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
});

export function placementForUnplaced(windows: readonly WindowIdentity[]): Placement | null {
  const threeWindows = windows.length === THREE_WINDOW_KINDS.size && windows.every((window) => THREE_WINDOW_KINDS.get(window.id) === window.kind);
  return threeWindows ? structuredClone(THREE_WINDOW_PLACEMENT) : null;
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
  const gap = WINDOW_GAP / area.w;
  const tradesMin = contentMinSize("trades").w;
  const programMin = contentMinSize("program").w;
  const middle = Math.max(VISITOR_BOOK_COLUMN, (tradesMin + programMin) / area.w + 2 * gap);
  const ranking = Math.max(VISITOR_RANKING_COLUMN, contentMinSize("ranking").w / area.w);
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

const MEMBER_FIRST_SYMBOL = "005930";
const MEMBER_ORDER = windowId("order");
const MEMBER_TRADES = windowId("trades");
const MEMBER_PROGRAM = windowId("program");
const MEMBER_MIN_AREA: Size = { w: 1164, h: 628 };
const MEMBER_ORDER_COLUMN = 0.28;
const MEMBER_WATCHLIST_COLUMN = 0.18;

type MemberCenter = { readonly width: number; readonly dock: DockNode; readonly rects: (x: number) => readonly (readonly [WindowId, Rect])[] };

function tapeBelowOrder(area: Size, orderHeight: number): MemberCenter {
  const gapX = WINDOW_GAP / area.w;
  const gapY = WINDOW_GAP / area.h;
  const tradesMin = minWindowSize("trades").w;
  const programMin = minWindowSize("program").w;
  const width = Math.max(MEMBER_ORDER_COLUMN, (tradesMin + programMin) / area.w + 2 * gapX);
  const tradesShare = tradesMin / (tradesMin + programMin);
  const trades = (width - 2 * gapX) * tradesShare;
  const tape = { y: orderHeight + gapY, h: 1 - orderHeight - gapY };
  return {
    width,
    dock: split("column", orderHeight, group("g2", MEMBER_ORDER), split("row", tradesShare, group("g3", MEMBER_TRADES), group("g4", MEMBER_PROGRAM))),
    rects: (x) => [
      [MEMBER_ORDER, { x, y: 0, w: width - gapX, h: orderHeight }],
      [MEMBER_TRADES, { x, w: trades, ...tape }],
      [MEMBER_PROGRAM, { x: x + trades + gapX, w: width - 2 * gapX - trades, ...tape }],
    ],
  };
}

function tapeBesideOrder(area: Size): MemberCenter {
  const gapX = WINDOW_GAP / area.w;
  const gapY = WINDOW_GAP / area.h;
  const order = minWindowSize("order").w / area.w;
  const tape = Math.max(minWindowSize("trades").w, minWindowSize("program").w) / area.w;
  const width = order + tape + 2 * gapX;
  const height = (1 - gapY) / 2;
  return {
    width,
    dock: split("row", order / (order + tape), group("g2", MEMBER_ORDER), split("column", 0.5, group("g3", MEMBER_TRADES), group("g4", MEMBER_PROGRAM))),
    rects: (x) => [
      [MEMBER_ORDER, { x, y: 0, w: order, h: 1 }],
      [MEMBER_TRADES, { x: x + order + gapX, y: 0, w: tape, h: height }],
      [MEMBER_PROGRAM, { x: x + order + gapX, y: height + gapY, w: tape, h: height }],
    ],
  };
}

function memberPlacement(screen: Size): Placement {
  const area = { w: Math.max(screen.w, MEMBER_MIN_AREA.w), h: Math.max(screen.h, MEMBER_MIN_AREA.h) };
  const orderMin = minWindowSize("order").h;
  const tapeMin = Math.max(minWindowSize("trades").h, minWindowSize("program").h);
  const tallEnough = area.h >= orderMin + WINDOW_GAP + tapeMin;
  const center = tallEnough ? tapeBelowOrder(area, orderMin / area.h) : tapeBesideOrder(area);
  const watchlist = Math.max(MEMBER_WATCHLIST_COLUMN, minWindowSize("watchlist").w / area.w);
  const chart = 1 - center.width - watchlist;
  return {
    v: 1,
    dock: {
      root: split("row", chart, group("g1", DEFAULT_CHART), split("row", center.width / (center.width + watchlist), center.dock, group("g5", WATCHLIST))),
      floats: [],
    },
    canvas: canvas([
      [DEFAULT_CHART, { x: 0, y: 0, w: chart - WINDOW_GAP / area.w, h: 1 }],
      ...center.rects(chart),
      [WATCHLIST, { x: chart + center.width, y: 0, w: watchlist, h: 1 }],
    ]),
  };
}

export const LAYOUT_PRESETS: readonly LayoutPreset[] = Object.freeze([
  {
    id: "default",
    name: "기본",
    sync: DEFAULT_SYNC,
    windows: [
      { id: DEFAULT_CHART, link: "a", kind: "chart", symbol: MEMBER_FIRST_SYMBOL, period: "D" },
      blankWindow(MEMBER_ORDER, "order", DEFAULT_ORDER_VENUE, "a"),
      { id: MEMBER_TRADES, link: "a", kind: "trades" },
      { id: MEMBER_PROGRAM, link: "a", kind: "program" },
      { id: WATCHLIST, link: "a", kind: "watchlist" },
    ],
    placementFor: memberPlacement,
  },
]);

const PRESETS_BY_ID: Readonly<Record<LayoutPresetId, LayoutPreset>> = Object.freeze({
  default: LAYOUT_PRESETS[0]!,
});

export function presetById(id: LayoutPresetId): LayoutPreset {
  return PRESETS_BY_ID[id];
}

export function layoutFromPreset(preset: LayoutPreset, id: string, name: string, templates: PeriodSettingsMap, screen: Size): EditableLayout {
  return {
    id,
    name,
    sync: structuredClone(preset.sync),
    windows: withDefaultChartSettings(structuredClone(preset.windows), templates),
    placement: preset.placementFor(screen),
  };
}

export function memberLayout(screen: Size, templates: PeriodSettingsMap): EditableLayout {
  const preset = presetById("default");
  return layoutFromPreset(preset, DEFAULT_LAYOUT_ID, preset.name, templates, screen);
}
