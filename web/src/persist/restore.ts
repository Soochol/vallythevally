import type { Layout } from "../api/generated/Layout";
import type { LayoutWindow } from "../api/generated/LayoutWindow";
import { LINK_COLORS } from "../api/linkColors";
import type { LayoutSummary } from "../api/generated/LayoutSummary";
import type { Watchlist } from "../api/generated/Watchlist";
import type { Watchlists } from "../api/generated/Watchlists";
import { ApiRequestError } from "../api/http";
import { withDefaultChartSettings } from "../layout/chartDefaults";
import { MAX_WINDOWS, WINDOW_KINDS, type WindowKind } from "../layout/kinds";
import { parsePlacement } from "../layout/placement";
import type { WatchGrid } from "../layout/windows/watchGrid";
import { alignLinks, DEFAULT_LAYOUT, type EditableLayout } from "../stores/layout";
import { layoutPath, UI_STATE_PATH, WATCHLISTS_PATH } from "../api/userData";
import {
  normalizeWatchlists,
  parseWatchlists,
  WATCHLISTS_VERSION,
  type WatchlistNormalizationNotice,
} from "../lib/watchlist";
import { type LegacyWatchWindow, migrateWatchlistToCellLists } from "./watchMigration";
import { isPublicMode } from "../api/serverMode";
import type { SaveTarget } from "../stores/persist";
import type { Unsaved } from "./saver";
import { DEFAULT_CROSSHAIR_SYNC, parseUiState, withCoachState, type UiExtra, type UiPrefs } from "./uiState";
import { unsavedValue } from "./unsaved";
import { acceptsDraftState, restoreWindowState } from "./windowStates";

export interface RestoreSources {
  uiState(): Promise<unknown>;
  layouts(): Promise<LayoutSummary[]>;
  layout(id: string): Promise<Layout>;
  watchlists(): Promise<Watchlists>;
  unsaved(target: SaveTarget): Unsaved | null;
  publicMode?: boolean;
}

export interface Restored {
  layout: EditableLayout;
  layoutDirty: boolean;
  serverCharts: readonly string[];
  ui: { prefs: UiPrefs; extra: UiExtra };
  uiDirty: boolean;
  watchlists: readonly Watchlist[];
  watchlistDirty: boolean;
  watchlistNotices: readonly WatchlistNormalizationNotice[];
  serverRevisions: Record<SaveTarget, number>;
  revisions: Record<SaveTarget, number>;
}

const revisionOf = (raw: unknown): number => {
  const r = typeof raw === "object" && raw !== null ? (raw as { revision?: unknown }).revision : undefined;
  return typeof r === "number" ? r : 0;
};

function newer(u: Unsaved | null, path: string, serverRevision: number): { value: Record<string, unknown>; revision: number } | null {
  if (u === null || u.path !== path || u.revision <= serverRevision) return null;
  const value = unsavedValue(u);
  return value && { value, revision: u.revision };
}

const isFields = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const WINDOW_ID = /^[A-Za-z0-9_-]{1,64}$/;
const RETIRED_WINDOW_KINDS: readonly unknown[] = ["objects", "indicators", "portfolio", "scanner"];
const DRAFT_LINKS: readonly unknown[] = [null, ...LINK_COLORS];
const isWindowKind = (k: unknown): k is WindowKind => typeof k === "string" && Object.hasOwn(WINDOW_KINDS, k);

function isDraftWindow(w: unknown): w is LayoutWindow {
  return isFields(w) && typeof w.id === "string" && WINDOW_ID.test(w.id) && DRAFT_LINKS.includes(w.link) && isWindowKind(w.kind) && acceptsDraftState(w.kind, w);
}

const isRetiredWindow = (w: unknown): boolean => isFields(w) && RETIRED_WINDOW_KINDS.includes(w.kind);

export function readDraftWindows(draft: unknown): LayoutWindow[] | null {
  const raw = Array.isArray(draft) ? draft.filter((w) => !isRetiredWindow(w)) : draft;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_WINDOWS || !raw.every(isDraftWindow)) return null;
  if (new Set(raw.map((w) => w.id)).size !== raw.length) return null;
  const counts = new Map<WindowKind, number>();
  for (const w of raw) counts.set(w.kind, (counts.get(w.kind) ?? 0) + 1);
  const fits = [...counts].every(([kind, n]) => n <= WINDOW_KINDS[kind].maxCount);
  return fits && counts.has("chart") ? raw : null;
}

function asLayout(v: Record<string, unknown>, stored: Layout): Layout | null {
  const windows = readDraftWindows(v.windows);
  const { sync } = v;
  const ok = v.id === stored.id && typeof v.name === "string" && windows !== null && isFields(v.placement) && isFields(sync);
  return ok ? ({ ...stored, ...v, sync: { ...stored.sync, ...sync }, windows } as Layout) : null;
}

export async function restore(src: RestoreSources): Promise<Restored> {
  const [rawUi, serverWatch] = await Promise.all([src.uiState(), src.watchlists()]);
  const serverUi = revisionOf(rawUi);
  const localUi = newer(src.unsaved("ui"), UI_STATE_PATH, serverUi);
  const rawUiSource = localUi?.value ?? rawUi;
  const ui = parseUiState(rawUiSource);
  const localWatch = newer(src.unsaved("watchlist"), WATCHLISTS_PATH, serverWatch.revision);
  const localLists = localWatch ? parseWatchlists(localWatch.value.lists) : null;
  const normalizedWatch = normalizeWatchlists(localLists ?? serverWatch.lists);
  const watchVersion = localLists !== null
    ? (typeof localWatch!.value.version === "number" ? localWatch!.value.version : undefined)
    : serverWatch.version;

  const stored = await openLayout(src, ui.prefs.lastLayoutId);
  const localLayout = stored ? newer(src.unsaved("layout"), layoutPath(stored.id), stored.revision) : null;
  const openedLayout = stored ? ((localLayout && asLayout(localLayout.value, stored)) || stored) : null;

  let watchlists = normalizedWatch.lists;
  let watchlistDirty = localLists !== null || normalizedWatch.changed;
  let migratedWindowGrids: ReadonlyMap<string, WatchGrid> | null = null;
  if (watchVersion === undefined || watchVersion < WATCHLISTS_VERSION) {
    watchlistDirty = true;
    if (watchlists.length === 1) {
      const migrated = migrateWatchlistToCellLists(watchlists[0]!, openedLayout ? watchlistWindowsOf(openedLayout) : []);
      watchlists = migrated.lists;
      migratedWindowGrids = migrated.windowGrids;
    }
  }

  const restored = stored && openedLayout
    ? restoreOpenedLayout(stored, openedLayout, localLayout?.revision ?? 0, watchlists, migratedWindowGrids)
    : {
      layout: { ...DEFAULT_LAYOUT, windows: withDefaultChartSettings(DEFAULT_LAYOUT.windows, ui.prefs.chartPeriodTemplates) }, dirty: true, serverCharts: [], revision: 0, serverRevision: 0,
    };
  const { layout } = restored;
  const uiDocumentPresent = isFields(rawUi) && (serverUi > 0 || "lastLayoutId" in rawUi || "coach" in rawUi);
  const fresh = stored === null && !uiDocumentPresent && localUi === null;
  const coachPending = fresh && (src.publicMode ?? isPublicMode());
  const nextExtra = coachPending ? withCoachState(ui.extra, "pending") : ui.extra;
  const hasStoredCrosshair = isFields(rawUiSource) && rawUiSource.crosshairSync !== undefined;
  const layoutCrosshair = {
    enabled: layout.sync.crosshair,
    scope: layout.sync.crosshairScope ?? DEFAULT_CROSSHAIR_SYNC.scope,
  };
  const migratedCrosshair = !hasStoredCrosshair;
  const lastLayoutFixed = ui.prefs.lastLayoutId !== layout.id;
  const nextPrefs: UiPrefs = {
    ...ui.prefs,
    ...(lastLayoutFixed ? { lastLayoutId: layout.id } : {}),
    ...(migratedCrosshair ? { crosshairSync: layoutCrosshair } : {}),
  };
  const serverRevisions = { layout: stored?.revision ?? 0, ui: serverUi, watchlist: serverWatch.revision };
  const uiChanged = lastLayoutFixed || migratedCrosshair || nextExtra !== ui.extra;
  return {
    layout,
    layoutDirty: restored.dirty,
    serverCharts: restored.serverCharts,
    ui: uiChanged ? { prefs: nextPrefs, extra: nextExtra } : ui,
    uiDirty: uiChanged || localUi !== null,
    watchlists,
    watchlistDirty,
    watchlistNotices: normalizedWatch.cappedMerges,
    serverRevisions,
    revisions: {
      layout: restored.revision,
      ui: Math.max(serverUi, localUi?.revision ?? 0),
      watchlist: Math.max(serverWatch.revision, localLists ? localWatch!.revision : 0),
    },
  };
}

export interface RestoredLayout {
  layout: EditableLayout;
  dirty: boolean;
  serverCharts: readonly string[];
  serverRevision: number;
  revision: number;
}

function watchlistWindowsOf(layout: Layout): LegacyWatchWindow[] {
  return layout.windows.flatMap((w) => (w.kind === "watchlist" ? [{ id: w.id, grid: w.grid, view: w.view, list: w.list }] : []));
}

function restoreOpenedLayout(
  stored: Layout,
  opened: Layout,
  localRevision: number,
  lists: readonly Watchlist[],
  gridOverrides: ReadonlyMap<string, WatchGrid> | null,
): RestoredLayout {
  let migratedLegacy = false;
  const restoredWindows = opened.windows.map((w) => {
    const gridOverride = gridOverrides?.get(w.id);
    const restored = restoreWindowState(w, { lists, ...(gridOverride !== undefined ? { gridOverride } : {}) });
    if (restored.migratedLegacy) migratedLegacy = true;
    return restored.state;
  });
  const linkedWindows = alignLinks(restoredWindows);
  return {
    layout: { id: opened.id, name: opened.name, sync: opened.sync, windows: linkedWindows, placement: parsePlacement(opened.placement) },
    dirty: opened !== stored || linkedWindows !== restoredWindows || migratedLegacy,
    serverCharts: stored.windows.filter((w) => w.kind === "chart").map((w) => w.id),
    serverRevision: stored.revision,
    revision: Math.max(stored.revision, opened !== stored ? localRevision : 0),
  };
}

export async function restoreLayout(stored: Layout, src: Pick<RestoreSources, "unsaved">, lists: readonly Watchlist[]): Promise<RestoredLayout> {
  const local = newer(src.unsaved("layout"), layoutPath(stored.id), stored.revision);
  const opened = (local && asLayout(local.value, stored)) || stored;
  return restoreOpenedLayout(stored, opened, local?.revision ?? 0, lists, null);
}

async function openLayout(src: RestoreSources, id: string | null): Promise<Layout | null> {
  if (id !== null) {
    try {
      return await src.layout(id);
    } catch (e) {
      if (!(e instanceof ApiRequestError && e.code === "not_found")) throw e;
    }
  }
  const first = (await src.layouts())[0];
  return first ? src.layout(first.id) : null;
}
