import type { LayoutSync } from "../api/generated/LayoutSync";
import { DEFAULT_CHART_SETTINGS, DEFAULT_PANEL_STRETCH, type ChartSettings } from "../chart/settings";
import type { EditableLayout, WindowState } from "../stores/layout";
import { windowId, type WindowId } from "./kinds";
import type { DockNode, Placement, Rect } from "./placement";
import { defaultRanking } from "./ranking";

export type LayoutPresetId = "default" | "scalp" | "swing" | "market";

export interface LayoutPreset {
  readonly id: LayoutPresetId;
  readonly name: string;
  readonly summary: string;
  readonly sync: LayoutSync;
  readonly windows: readonly WindowState[];
  readonly placement: Placement;
}

const DEFAULT_SYNC: LayoutSync = { crosshair: true, scroll: true, crosshairScope: "all" };

const SWING_REVENUE_ID = "01900000-0000-7000-8000-00000000a010";
const SWING_REVENUE_PANEL = "01900000-0000-7000-8000-00000000b010";

const SWING_CHART_SETTINGS: ChartSettings = {
  ...DEFAULT_CHART_SETTINGS,
  indicators: [
    ...DEFAULT_CHART_SETTINGS.indicators,
    {
      id: SWING_REVENUE_ID,
      spec: { kind: "revenue" },
      panel: SWING_REVENUE_PANEL,
      visible: true,
      style: { colors: ["ind-2"], width: 1 },
    },
  ],
  panels: [
    ...DEFAULT_CHART_SETTINGS.panels,
    { id: SWING_REVENUE_PANEL, stretch: DEFAULT_PANEL_STRETCH },
  ],
};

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
const BOOK = windowId("book");
const TRADES = windowId("trades");
const RANKING = windowId("ranking");
const INVESTORS = windowId("investors");
const BROKERS = windowId("brokers");
const INDEX_INTRADAY = windowId("index-intraday");
const THEMES = windowId("themes");

export const LAYOUT_PRESETS: readonly LayoutPreset[] = Object.freeze([
  {
    id: "default",
    name: "기본",
    summary: "차트와 관심종목·스크리너를 나란히 봅니다",
    sync: DEFAULT_SYNC,
    windows: [
      { id: DEFAULT_CHART, link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: DEFAULT_CHART_SETTINGS },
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
        [WATCHLIST, { x: 0.728, y: 0, w: 0.272, h: 0.495 }],
        [SCREENER, { x: 0.728, y: 0.505, w: 0.272, h: 0.495 }],
      ]),
    },
  },
  {
    id: "scalp",
    name: "단타",
    summary: "5분봉과 10호가·체결·순위를 한 화면에 둡니다",
    sync: DEFAULT_SYNC,
    windows: [
      { id: DEFAULT_CHART, link: "a", kind: "chart", symbol: "005930", period: "5m", chartSettings: DEFAULT_CHART_SETTINGS },
      { id: BOOK, link: "a", kind: "book" },
      { id: TRADES, link: "a", kind: "trades" },
      { id: WATCHLIST, link: "a", kind: "watchlist" },
      { id: RANKING, link: "a", kind: "ranking", ranking: defaultRanking("combined") },
    ],
    placement: {
      v: 1,
      dock: {
        root: split(
          "row",
          0.8,
          split(
            "column",
            0.62,
            split("row", 0.56, group("g1", DEFAULT_CHART), split("row", 0.5, group("g2", BOOK), group("g3", TRADES))),
            group("g4", RANKING),
          ),
          group("g5", WATCHLIST),
        ),
        floats: [],
      },
      canvas: canvas([
        [DEFAULT_CHART, { x: 0, y: 0, w: 0.44, h: 0.61 }],
        [BOOK, { x: 0.448, y: 0, w: 0.18, h: 0.61 }],
        [TRADES, { x: 0.636, y: 0, w: 0.175, h: 0.61 }],
        [WATCHLIST, { x: 0.819, y: 0, w: 0.181, h: 1 }],
        [RANKING, { x: 0, y: 0.62, w: 0.811, h: 0.38 }],
      ]),
    },
  },
  {
    id: "swing",
    name: "스윙·분석",
    summary: "일봉과 재무 지표, 투자자·거래원 수급을 함께 봅니다",
    sync: DEFAULT_SYNC,
    windows: [
      { id: DEFAULT_CHART, link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: SWING_CHART_SETTINGS },
      { id: INVESTORS, link: "a", kind: "investors" },
      { id: BROKERS, link: "a", kind: "brokers" },
      { id: WATCHLIST, link: "a", kind: "watchlist" },
      { id: SCREENER, link: "a", kind: "screener" },
    ],
    placement: {
      v: 1,
      dock: {
        root: split(
          "row",
          0.58,
          split("column", 0.62, group("g1", DEFAULT_CHART), group("g2", INVESTORS)),
          split("column", 0.52, group("g3", BROKERS), split("row", 0.5, group("g4", WATCHLIST), group("g5", SCREENER))),
        ),
        floats: [],
      },
      canvas: canvas([
        [DEFAULT_CHART, { x: 0, y: 0, w: 0.57, h: 0.61 }],
        [INVESTORS, { x: 0, y: 0.62, w: 0.57, h: 0.38 }],
        [BROKERS, { x: 0.578, y: 0, w: 0.422, h: 0.51 }],
        [WATCHLIST, { x: 0.578, y: 0.52, w: 0.195, h: 0.48 }],
        [SCREENER, { x: 0.781, y: 0.52, w: 0.219, h: 0.48 }],
      ]),
    },
  },
  {
    id: "market",
    name: "시황·관찰",
    summary: "지수 당일·테마·순위에서 종목을 골라 차트로 봅니다",
    sync: DEFAULT_SYNC,
    windows: [
      { id: INDEX_INTRADAY, link: "a", kind: "index_intraday" },
      { id: THEMES, link: "a", kind: "themes" },
      { id: RANKING, link: "a", kind: "ranking", ranking: defaultRanking("combined") },
      { id: DEFAULT_CHART, link: "a", kind: "chart", symbol: "005930", period: "D", chartSettings: DEFAULT_CHART_SETTINGS },
      { id: WATCHLIST, link: "a", kind: "watchlist" },
    ],
    placement: {
      v: 1,
      dock: {
        root: split(
          "row",
          0.6,
          split("row", 0.5, split("column", 0.4, group("g1", INDEX_INTRADAY), group("g2", THEMES)), group("g3", RANKING)),
          split("column", 0.56, group("g4", DEFAULT_CHART), group("g5", WATCHLIST)),
        ),
        floats: [],
      },
      canvas: canvas([
        [INDEX_INTRADAY, { x: 0, y: 0, w: 0.295, h: 0.39 }],
        [THEMES, { x: 0, y: 0.4, w: 0.295, h: 0.6 }],
        [RANKING, { x: 0.303, y: 0, w: 0.29, h: 1 }],
        [DEFAULT_CHART, { x: 0.601, y: 0, w: 0.399, h: 0.55 }],
        [WATCHLIST, { x: 0.601, y: 0.56, w: 0.399, h: 0.44 }],
      ]),
    },
  },
]);

const PRESETS_BY_ID: Readonly<Record<LayoutPresetId, LayoutPreset>> = Object.freeze({
  default: LAYOUT_PRESETS[0]!,
  scalp: LAYOUT_PRESETS[1]!,
  swing: LAYOUT_PRESETS[2]!,
  market: LAYOUT_PRESETS[3]!,
});

export function presetById(id: LayoutPresetId): LayoutPreset {
  return PRESETS_BY_ID[id];
}

export function layoutFromPreset(preset: LayoutPreset, id: string, name: string): EditableLayout {
  return {
    id,
    name,
    sync: structuredClone(preset.sync),
    windows: structuredClone(preset.windows) as WindowState[],
    placement: structuredClone(preset.placement),
  };
}
