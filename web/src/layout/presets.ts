import type { LayoutSync } from "../api/generated/LayoutSync";
import type { PeriodSettingsMap } from "../chart/settings";
import type { EditableLayout } from "../stores/layout";
import { type TemplateWindow, withDefaultChartSettings } from "./chartDefaults";
import { windowId, type WindowId, type WindowIdentity } from "./kinds";
import type { DockNode, Placement, Rect } from "./placement";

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

export function layoutFromPreset(preset: LayoutPreset, id: string, name: string, templates: PeriodSettingsMap): EditableLayout {
  return {
    id,
    name,
    sync: structuredClone(preset.sync),
    windows: withDefaultChartSettings(structuredClone(preset.windows), templates),
    placement: structuredClone(preset.placement),
  };
}
