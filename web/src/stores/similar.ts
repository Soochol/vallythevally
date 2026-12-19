import { create } from "zustand";
import type { KstDate } from "../api/generated/KstDate";
import type { Market } from "../api/generated/Market";
import type { PatternBarFeature } from "../api/generated/PatternBarFeature";
import type { PatternMatchItem } from "../api/generated/PatternMatchItem";
import type { PatternReferenceInput } from "../api/generated/PatternReferenceInput";
import type { PatternReferenceSummary } from "../api/generated/PatternReferenceSummary";
import type { PatternTrendFrame } from "../api/generated/PatternTrendFrame";
import type { SavedPatternSnapshotItem } from "../api/generated/SavedPatternSnapshotItem";
import type { SimilarLastRef } from "../api/generated/SimilarLastRef";
import type { SimilarPattern } from "../api/generated/SimilarPattern";
import type { SimilarWindowFilters } from "../api/generated/SimilarWindowFilters";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { ApiRequestError } from "../api/http";
import { searchSimilarPatterns } from "../api/similarPatterns";
import { caseKeyOf, DEFAULT_SIMILAR_FILTERS, type CaseKey } from "./similarExplain";
import type { WindowId } from "../layout/kinds";
import { serverNow, useServerClock } from "../api/serverClock";
import { useLayoutStore, type ChartWindowState, type SimilarWindowState } from "./layout";
import {
  clearSimilarMirror,
  flushPendingMirror,
  hydrateFromSessionStorage,
  parsePersistedMirror,
  scheduleMirrorWrite,
} from "./similarMirror";
import {
  buildSavedSnapshotFromSession,
  EMPTY_SIMILAR_ENTRY,
  isChartLinkedToSimilar,
  MAX_SIMILAR_HISTORY,
  snapshotItemToMatch,
  visibleMatchesOf,
  type SavedExtraMeta,
  type SearchSession,
  type SimilarNav,
  type SimilarResume,
  type SimilarSort,
  type SimilarWindowEntry,
  type SnapshotContext,
  type VisibleMatchRow,
} from "./similarTypes";

export const RATE_LIMITED_SEARCH_TEXT = "유사 패턴 검색이 너무 잦습니다";
const RATE_LIMIT_FALLBACK_WAIT_SECONDS = 8;
const RATE_LIMIT_MIN_WAIT_SECONDS = 2;
export const FILTER_SEARCH_DELAY_MS = 600;

function searchFailureText(err: unknown): string {
  if (!(err instanceof ApiRequestError)) return err instanceof Error ? err.message : "유사 패턴을 찾지 못했습니다";
  return err.message;
}

function serverNowMs(): number {
  return serverNow(useServerClock.getState().serverTimeOrigin);
}

function rateLimitRetryAt(err: unknown): UnixSeconds | null {
  if (!(err instanceof ApiRequestError) || err.reason !== "rate_limited") return null;
  const nowSeconds = Math.ceil(serverNowMs() / 1000);
  const earliest = nowSeconds + RATE_LIMIT_MIN_WAIT_SECONDS;
  return Math.max(err.retryAt ?? nowSeconds + RATE_LIMIT_FALLBACK_WAIT_SECONDS, earliest) as UnixSeconds;
}

export {
  buildSavedSnapshotFromSession,
  clearSimilarMirror,
  EMPTY_SIMILAR_ENTRY,
  isChartLinkedToSimilar,
  parsePersistedMirror,
  snapshotItemToMatch,
  visibleMatchesOf,
};
export type {
  SavedExtraMeta,
  SearchSession,
  SimilarNav,
  SimilarResume,
  SimilarSort,
  SimilarWindowEntry,
  SnapshotContext,
  VisibleMatchRow,
};

interface FilterRollbackBaseline {
  readonly sessionId: string;
  readonly filters: SimilarWindowFilters;
  dirty: boolean;
  dirtyFromOtherEdit: boolean;
}

const controllers = new Map<WindowId, AbortController>();
const requestSeq = new Map<WindowId, number>();
const filterRollbackBaseline = new Map<WindowId, FilterRollbackBaseline>();
const layoutSwitchListeners = new Set<() => void>();
let sessionCounter = 0;
let activeMirrorLayoutId: string = useLayoutStore.getState().layout.id;

export function onSimilarLayoutSwitch(listener: () => void): () => void {
  layoutSwitchListeners.add(listener);
  return () => {
    layoutSwitchListeners.delete(listener);
  };
}

function scheduleActiveMirror(windows: Record<WindowId, SimilarWindowEntry>): void {
  scheduleMirrorWrite(activeMirrorLayoutId, windows);
}

function nextSessionId(): string {
  sessionCounter += 1;
  return `sim-${Date.now().toString(36)}-${sessionCounter}`;
}

function sameRefIdentity(a: PatternReferenceSummary, b: PatternReferenceSummary): boolean {
  return a.code !== null && a.code === b.code && a.end !== null && a.end === b.end && a.barCount === b.barCount;
}

function pushHistory(history: readonly SearchSession[], prev: SearchSession | null): SearchSession[] {
  if (!prev) return [...history];
  const deduped = history.filter((item) => !sameRefIdentity(item.reference, prev.reference));
  return [prev, ...deduped].slice(0, MAX_SIMILAR_HISTORY);
}

const filterSearchTimers = new Map<WindowId, ReturnType<typeof setTimeout>>();
const rateLimitRetryTimers = new Map<WindowId, ReturnType<typeof setTimeout>>();

function clearTimer(timers: Map<WindowId, ReturnType<typeof setTimeout>>, winId: WindowId): void {
  const timer = timers.get(winId);
  if (timer === undefined) return;
  clearTimeout(timer);
  timers.delete(winId);
}

function cancelInFlight(winId: WindowId): number {
  clearTimer(filterSearchTimers, winId);
  clearTimer(rateLimitRetryTimers, winId);
  controllers.get(winId)?.abort();
  controllers.delete(winId);
  const next = (requestSeq.get(winId) ?? 0) + 1;
  requestSeq.set(winId, next);
  return next;
}

export interface SearchBarsOptions {
  filters?: SimilarWindowFilters;
  refine?: boolean;
  keepBookmarks?: boolean;
}

export interface SearchFeaturesOptions {
  filters?: SimilarWindowFilters;
  libId?: string | null;
  libName?: string | null;
  newAfterDay?: KstDate | null;
  savedBookmarks?: readonly CaseKey[];
  savedSnapshot?: readonly SavedPatternSnapshotItem[];
  refine?: boolean;
}

interface SimilarStoreState {
  windows: Record<WindowId, SimilarWindowEntry>;
  selectModeByCell: Record<WindowId, boolean>;
  searchByBars(winId: WindowId, ref: { code: string; start: KstDate; end: KstDate }, opts?: SearchBarsOptions): Promise<SearchSession | null>;
  searchByFeatures(
    winId: WindowId,
    input: {
      code?: string | null;
      name?: string | null;
      start?: KstDate | null;
      end?: KstDate | null;
      market?: Market | null;
      bars: PatternBarFeature[];
      frame: PatternTrendFrame;
      previewBars?: PatternReferenceSummary["bars"];
      coreStartIndex?: number;
    },
    opts?: SearchFeaturesOptions,
  ): Promise<SearchSession | null>;
  loadSavedPattern(winId: WindowId, pattern: SimilarPattern): SearchSession;
  markSaved(winId: WindowId, expectedSessionId: string, libId: string, libName: string, savedLastDay: KstDate | null, savedAt?: number): void;
  detachDeletedLibraryPattern(libId: string): void;
  updateFilters(winId: WindowId, patch: Partial<SimilarWindowFilters>): Promise<SearchSession | null>;
  queueFilters(winId: WindowId, patch: Partial<SimilarWindowFilters>): void;
  selectCase(winId: WindowId, key: CaseKey | null, cellId?: WindowId): void;
  stepCase(winId: WindowId, delta: 1 | -1, cellId?: WindowId): VisibleMatchRow | null;
  setScrollTop(winId: WindowId, scrollTop: number): void;
  toggleBookmark(winId: WindowId, key: CaseKey): boolean;
  setSort(winId: WindowId, sort: SimilarSort): void;
  toggleStarredOnly(winId: WindowId): void;
  swapWithPreviousHistory(winId: WindowId): SearchSession | null;
  restoreHistoryAt(winId: WindowId, index: number): SearchSession | null;
  setNav(winId: WindowId, nav: SimilarNav): void;
  markCellFree(cellId: WindowId, exceptWinId?: WindowId): void;
  dismissOtherBarsOnCell(cellId: WindowId, exceptWinId: WindowId): void;
  dismissFreeBar(winId: WindowId): void;
  setSelectMode(cellId: WindowId, active: boolean): void;
  toggleSelectMode(cellId: WindowId): boolean;
  clearWindow(winId: WindowId): void;
  switchLayout(layoutId: string): void;
  reconcileWithLayout(): void;
}

function entryOf(windows: Record<WindowId, SimilarWindowEntry>, winId: WindowId): SimilarWindowEntry {
  return windows[winId] ?? EMPTY_SIMILAR_ENTRY;
}

function persistLayoutWindowState(
  winId: WindowId,
  expectedLayoutId: string,
  ref: SimilarLastRef | null,
  filters: SimilarWindowFilters,
): void {
  const layoutState = useLayoutStore.getState();
  if (layoutState.layout.id !== expectedLayoutId) return;
  const win = layoutState.layout.windows.find((w) => w.id === winId);
  if (!win || win.kind !== "similar") return;
  layoutState.setWindowSimilar(winId, { ...(ref ? { lastRef: ref } : {}), filters });
}

function resolveRefinedNav(
  prevNav: SimilarNav,
  matches: readonly PatternMatchItem[],
  savedExtras: readonly PatternMatchItem[],
): { readonly nav: SimilarNav; readonly cursorKey: CaseKey | null } {
  if (prevNav.kind !== "case") return { nav: { kind: "ref" }, cursorKey: null };
  const stillPresent =
    matches.some((m) => caseKeyOf(m.code, m.end) === prevNav.key) ||
    savedExtras.some((m) => caseKeyOf(m.code, m.end) === prevNav.key);
  if (stillPresent) {
    return { nav: prevNav, cursorKey: prevNav.key };
  }
  return {
    nav: { kind: "free", resume: { kind: "ref" }, cellId: prevNav.cellId },
    cursorKey: null,
  };
}

function pruneSelectModeByCell(
  selectModeByCell: Record<WindowId, boolean>,
  liveSimilars: readonly SimilarWindowState[],
): { readonly changed: boolean; readonly next: Record<WindowId, boolean> } {
  const layout = useLayoutStore.getState().layout;
  let changed = false;
  const next: Record<WindowId, boolean> = { ...selectModeByCell };
  for (const [cellId, active] of Object.entries(next) as [WindowId, boolean][]) {
    if (!active) continue;
    const chart = layout.windows.find((w) => w.id === cellId && w.kind === "chart");
    const hasLink =
      chart !== undefined &&
      chart.kind === "chart" &&
      liveSimilars.some((sim) => isChartLinkedToSimilar(chart, sim));
    if (!hasLink) {
      next[cellId] = false;
      changed = true;
    }
  }
  return { changed, next };
}

function reconcileWindowsNav(
  windows: Record<WindowId, SimilarWindowEntry>,
  layout: ReturnType<typeof useLayoutStore.getState>["layout"],
): { readonly changed: boolean; readonly windows: Record<WindowId, SimilarWindowEntry> } {
  const similarById = new Map(
    layout.windows
      .filter((w): w is SimilarWindowState => w.kind === "similar")
      .map((w) => [w.id, w]),
  );
  let changed = false;
  const nextWindows: Record<WindowId, SimilarWindowEntry> = { ...windows };
  for (const [id, entry] of Object.entries(windows) as [WindowId, SimilarWindowEntry][]) {
    if (entry.nav.kind === "ref") continue;
    const navCellId = entry.nav.cellId;
    const simWin = similarById.get(id);
    const chart = layout.windows.find((w) => w.id === navCellId && w.kind === "chart");
    if (!simWin || !chart || chart.kind !== "chart" || !isChartLinkedToSimilar(chart, simWin)) {
      nextWindows[id] = { ...entry, nav: { kind: "ref" } };
      changed = true;
    }
  }
  return { changed, windows: changed ? nextWindows : windows };
}

function hydrateWindowsForLayout(
  layoutId: string,
  layout: ReturnType<typeof useLayoutStore.getState>["layout"],
): Record<WindowId, SimilarWindowEntry> {
  const hydrated = hydrateFromSessionStorage(layoutId);
  const validIds = new Set(layout.windows.filter((w) => w.kind === "similar").map((w) => w.id));
  const filtered: Record<WindowId, SimilarWindowEntry> = {};
  for (const [id, entry] of Object.entries(hydrated) as [WindowId, SimilarWindowEntry][]) {
    if (validIds.has(id)) {
      filtered[id] = entry;
    }
  }
  return reconcileWindowsNav(filtered, layout).windows;
}

function applyBaselineRollback(winId: WindowId, prev: SimilarWindowEntry): SimilarWindowEntry {
  const baseline = filterRollbackBaseline.get(winId);
  if (!baseline) return prev;
  filterRollbackBaseline.delete(winId);
  if (!prev.session || prev.session.id !== baseline.sessionId) return prev;
  return {
    ...prev,
    session: {
      ...prev.session,
      filters: baseline.filters,
      dirty: baseline.dirty || baseline.dirtyFromOtherEdit,
    },
  };
}

export const useSimilarStore = create<SimilarStoreState>((set, get) => {
  const commit = (winId: WindowId, updater: (prev: SimilarWindowEntry) => SimilarWindowEntry) => {
    set((s) => {
      const prev = entryOf(s.windows, winId);
      const next = updater(prev);
      if (next === prev) return s;
      const windows = { ...s.windows, [winId]: next };
      scheduleActiveMirror(windows);
      return { windows };
    });
  };

  const applyFilterPatch = (winId: WindowId, patch: Partial<SimilarWindowFilters>): SearchSession | null => {
    const session = entryOf(get().windows, winId).session;
    if (!session) return null;
    const existingBaseline = filterRollbackBaseline.get(winId);
    if (!existingBaseline || existingBaseline.sessionId !== session.id) {
      filterRollbackBaseline.set(winId, {
        sessionId: session.id,
        filters: session.filters,
        dirty: session.dirty,
        dirtyFromOtherEdit: false,
      });
    }
    const patched: SearchSession = {
      ...session,
      filters: { ...session.filters, ...patch },
      dirty: session.libId !== null ? true : session.dirty,
    };
    commit(winId, (prev) => (prev.session === session ? { ...prev, session: patched } : prev));
    return patched;
  };

  const revertUnconfirmedFilters = (winId: WindowId) => {
    if (!filterRollbackBaseline.has(winId)) return;
    commit(winId, (prev) => applyBaselineRollback(winId, prev));
  };

  const runSearch = async (
    winId: WindowId,
    referenceInput: PatternReferenceInput,
    filters: SimilarWindowFilters,
    onResult: (
      prev: SimilarWindowEntry,
      res: Awaited<ReturnType<typeof searchSimilarPatterns>>,
    ) => { session: SearchSession; history: readonly SearchSession[]; nav?: SimilarNav },
  ): Promise<SearchSession | null> => {
    const startedLayoutId = useLayoutStore.getState().layout.id;
    const seq = cancelInFlight(winId);
    const controller = new AbortController();
    controllers.set(winId, controller);

    commit(winId, (prev) => ({ ...prev, status: "loading", error: null, retryAt: null }));

    try {
      const res = await searchSimilarPatterns(
        { ref: referenceInput, filters, session: winId },
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        requestSeq.get(winId) !== seq ||
        useLayoutStore.getState().layout.id !== startedLayoutId
      ) {
        return null;
      }
      filterRollbackBaseline.delete(winId);
      let created: SearchSession | null = null;
      commit(winId, (prev) => {
        const { session, history, nav } = onResult(prev, res);
        created = session;
        return {
          session,
          history,
          nav: nav ?? { kind: "ref" },
          status: "idle",
          error: null,
          retryAt: null,
        };
      });
      const lastRef: SimilarLastRef | null =
        res.reference.code && res.reference.start && res.reference.end
          ? { code: res.reference.code, start: res.reference.start, end: res.reference.end }
          : null;
      persistLayoutWindowState(winId, startedLayoutId, lastRef, filters);
      return created;
    } catch (err) {
      if (
        controller.signal.aborted ||
        requestSeq.get(winId) !== seq ||
        useLayoutStore.getState().layout.id !== startedLayoutId
      ) {
        return null;
      }
      if (err instanceof ApiRequestError && err.code === "conflict") {
        commit(winId, (prev) => ({ ...applyBaselineRollback(winId, prev), status: "idle" }));
        return null;
      }
      const retryAt = rateLimitRetryAt(err);
      if (retryAt !== null) {
        commit(winId, (prev) => ({ ...prev, status: "error", error: RATE_LIMITED_SEARCH_TEXT, retryAt }));
        rateLimitRetryTimers.set(
          winId,
          setTimeout(() => {
            rateLimitRetryTimers.delete(winId);
            void runSearch(winId, referenceInput, filters, onResult);
          }, Math.max(0, retryAt * 1000 - serverNowMs())),
        );
        return null;
      }
      const message = searchFailureText(err);
      commit(winId, (prev) => ({ ...applyBaselineRollback(winId, prev), status: "error", error: message, retryAt: null }));
      return null;
    } finally {
      if (controllers.get(winId) === controller) controllers.delete(winId);
    }
  };

  return {
    windows: hydrateWindowsForLayout(activeMirrorLayoutId, useLayoutStore.getState().layout),
    selectModeByCell: {},

    searchByBars: async (winId, ref, opts = {}) => {
      const refine = opts.refine ?? false;
      if (!refine) revertUnconfirmedFilters(winId);
      const prevEntry = entryOf(get().windows, winId);
      const filters = opts.filters ?? prevEntry.session?.filters ?? DEFAULT_SIMILAR_FILTERS;
      const keepBookmarks = opts.keepBookmarks ?? refine;
      return runSearch(
        winId,
        { kind: "bars", code: ref.code, start: ref.start, end: ref.end },
        filters,
        (prev, res) => {
          const prior = prev.session;
          const history = refine ? prev.history : pushHistory(prev.history, prior);
          const refined = refine ? resolveRefinedNav(prev.nav, res.matches, []) : { nav: { kind: "ref" } as SimilarNav, cursorKey: null };
          const session: SearchSession = {
            id: refine && prior ? prior.id : nextSessionId(),
            reference: res.reference,
            market: refine && prior && prior.reference.code === res.reference.code ? prior.market : null,
            filters,
            matches: res.matches,
            scanned: res.scanned,
            generation: res.generation,
            lastDay: res.lastDay,
            elapsedMs: res.elapsedMs,
            cached: res.cached,
            cursorKey: refined.cursorKey,
            scrollTop: 0,
            bookmarks: keepBookmarks && prior ? [...prior.bookmarks] : [],
            sort: prior?.sort ?? "score",
            starredOnly: false,
            libId: refine && prior ? prior.libId : null,
            libName: refine && prior ? prior.libName : null,
            dirty: refine && prior ? prior.libId !== null : false,
            snapshotOf: null,
            newAfterDay: null,
            savedExtras: [],
            extraMeta: {},
          };
          return { session, history, nav: refined.nav };
        },
      );
    },

    searchByFeatures: async (winId, input, opts = {}) => {
      const refine = opts.refine ?? false;
      if (!refine) revertUnconfirmedFilters(winId);
      const prevEntry = entryOf(get().windows, winId);
      const filters = opts.filters ?? prevEntry.session?.filters ?? DEFAULT_SIMILAR_FILTERS;
      const refPayload: PatternReferenceInput = {
        kind: "features",
        ...(input.code ? { code: input.code } : {}),
        ...(input.name ? { name: input.name } : {}),
        ...(input.start ? { start: input.start } : {}),
        ...(input.end ? { end: input.end } : {}),
        ...(input.market ? { market: input.market } : {}),
        bars: input.bars,
        frame: input.frame,
      };
      return runSearch(winId, refPayload, filters, (prev, res) => {
        const prior = prev.session;
        const history = refine ? prev.history : pushHistory(prev.history, prior);
        const reference: PatternReferenceSummary =
          res.reference.bars.length === 0 && input.previewBars && input.previewBars.length > 0
            ? { ...res.reference, bars: input.previewBars, coreStartIndex: input.coreStartIndex ?? 0 }
            : res.reference;
        const bookmarks =
          refine && prior
            ? [...prior.bookmarks]
            : opts.savedBookmarks
              ? [...opts.savedBookmarks]
              : [];
        const newKeys = new Set<CaseKey>(res.matches.map((m) => caseKeyOf(m.code, m.end)));
        const bookmarkSet = new Set<CaseKey>(bookmarks);
        const extraMeta: Record<CaseKey, SavedExtraMeta> = {};
        const savedExtras: PatternMatchItem[] = [];
        const addedExtra = new Set<CaseKey>();
        const pushExtraSnapshot = (item: SavedPatternSnapshotItem) => {
          const key = caseKeyOf(item.code, item.end);
          if (!bookmarkSet.has(key) || newKeys.has(key) || addedExtra.has(key)) return;
          addedExtra.add(key);
          savedExtras.push(snapshotItemToMatch(item));
          extraMeta[key] = { lastBarLabel: item.lastBarLabel, miniBars: item.miniBars };
        };
        if (opts.savedSnapshot) {
          for (const item of opts.savedSnapshot) pushExtraSnapshot(item);
        }
        if (refine && prior) {
          for (const item of buildSavedSnapshotFromSession(prior)) pushExtraSnapshot(item);
        }
        const libId = opts.libId !== undefined ? opts.libId : refine && prior ? prior.libId : null;
        const libName = opts.libName !== undefined ? opts.libName : refine && prior ? prior.libName : null;
        const newAfterDay = opts.newAfterDay !== undefined ? opts.newAfterDay : refine && prior ? prior.newAfterDay : null;
        const refined = refine
          ? resolveRefinedNav(prev.nav, res.matches, savedExtras)
          : { nav: { kind: "ref" } as SimilarNav, cursorKey: null };
        const session: SearchSession = {
          id: refine && prior ? prior.id : nextSessionId(),
          reference,
          market: input.market ?? (refine && prior ? prior.market : null),
          filters,
          matches: res.matches,
          scanned: res.scanned,
          generation: res.generation,
          lastDay: res.lastDay,
          elapsedMs: res.elapsedMs,
          cached: res.cached,
          cursorKey: refined.cursorKey,
          scrollTop: 0,
          bookmarks,
          sort: prior?.sort ?? "score",
          starredOnly: false,
          libId,
          libName,
          dirty: refine && prior ? prior.libId !== null : false,
          snapshotOf: null,
          newAfterDay,
          savedExtras,
          extraMeta,
        };
        return { session, history, nav: refined.nav };
      });
    },

    loadSavedPattern: (winId, pattern) => {
      cancelInFlight(winId);
      revertUnconfirmedFilters(winId);
      const extraMeta: Record<CaseKey, SavedExtraMeta> = {};
      const matches: PatternMatchItem[] = pattern.snapshot.map((item) => {
        const key = caseKeyOf(item.code, item.end);
        extraMeta[key] = { lastBarLabel: item.lastBarLabel, miniBars: item.miniBars };
        return snapshotItemToMatch(item);
      });
      const session: SearchSession = {
        id: nextSessionId(),
        reference: {
          code: pattern.ref.code,
          name: pattern.ref.name,
          start: pattern.ref.start,
          end: pattern.ref.end,
          barCount: pattern.ref.barCount,
          frame: pattern.ref.frame,
          features: pattern.ref.features,
          bars: pattern.ref.bars,
          coreStartIndex: pattern.ref.coreStartIndex,
        },
        market: pattern.ref.market,
        filters: pattern.filters,
        matches,
        scanned: { total: 0, passedFrame: 0, aboveMinScore: matches.length },
        generation: 0,
        lastDay: pattern.savedLastDay,
        elapsedMs: 0,
        cached: false,
        cursorKey: null,
        scrollTop: 0,
        bookmarks: pattern.bookmarks.map((b) => caseKeyOf(b.code, b.end)),
        sort: "score",
        starredOnly: false,
        libId: pattern.id,
        libName: pattern.name,
        dirty: false,
        snapshotOf: { id: pattern.id, savedLastDay: pattern.savedLastDay, savedAt: pattern.updatedAt },
        newAfterDay: null,
        savedExtras: [],
        extraMeta,
      };
      commit(winId, (prev) => ({
        session,
        history: pushHistory(prev.history, prev.session),
        nav: { kind: "ref" },
        status: "idle",
        error: null,
        retryAt: null,
      }));
      const lastRef: SimilarLastRef | null =
        pattern.ref.code && pattern.ref.start && pattern.ref.end
          ? { code: pattern.ref.code, start: pattern.ref.start, end: pattern.ref.end }
          : null;
      persistLayoutWindowState(winId, useLayoutStore.getState().layout.id, lastRef, pattern.filters);
      return session;
    },

    markSaved: (winId, expectedSessionId, libId, libName, savedLastDay, savedAt) => {
      commit(winId, (prev) => {
        if (!prev.session || prev.session.id !== expectedSessionId) return prev;
        const baseline = filterRollbackBaseline.get(winId);
        if (baseline && baseline.sessionId === expectedSessionId) {
          const filtersChanged = JSON.stringify(baseline.filters) !== JSON.stringify(prev.session.filters);
          baseline.dirty = filtersChanged;
          baseline.dirtyFromOtherEdit = filtersChanged;
        }
        const nextSnapshotOf = prev.session.snapshotOf
          ? {
              id: libId,
              savedLastDay: savedLastDay ?? prev.session.snapshotOf.savedLastDay,
              savedAt: savedAt ?? prev.session.snapshotOf.savedAt,
            }
          : null;
        return {
          ...prev,
          session: {
            ...prev.session,
            libId,
            libName,
            dirty: false,
            lastDay: savedLastDay ?? prev.session.lastDay,
            snapshotOf: nextSnapshotOf,
            newAfterDay: null,
          },
        };
      });
    },

    detachDeletedLibraryPattern: (libId) => {
      set((s) => {
        let changed = false;
        const nextWindows: Record<WindowId, SimilarWindowEntry> = { ...s.windows };
        for (const [id, entry] of Object.entries(s.windows) as [WindowId, SimilarWindowEntry][]) {
          if (!entry.session || entry.session.libId !== libId) continue;
          nextWindows[id] = {
            ...entry,
            session: {
              ...entry.session,
              libId: null,
              libName: null,
              dirty: false,
            },
          };
          changed = true;
        }
        if (!changed) return s;
        scheduleActiveMirror(nextWindows);
        return { windows: nextWindows };
      });
    },

    updateFilters: async (winId, patch) => {
      clearTimer(filterSearchTimers, winId);
      const session = applyFilterPatch(winId, patch);
      if (!session) return null;
      const nextFilters = session.filters;
      const ref = session.reference;
      if (
        session.libId !== null ||
        session.snapshotOf !== null ||
        session.savedExtras.length > 0 ||
        !ref.code ||
        !ref.start ||
        !ref.end
      ) {
        const preservedSnapshot =
          session.snapshotOf !== null || session.savedExtras.length > 0 || session.bookmarks.length > 0
            ? buildSavedSnapshotFromSession(session)
            : undefined;
        return get().searchByFeatures(
          winId,
          {
            code: ref.code,
            name: ref.name,
            start: ref.start,
            end: ref.end,
            market: session.market,
            bars: ref.features,
            frame: ref.frame,
            previewBars: ref.bars,
            coreStartIndex: ref.coreStartIndex,
          },
          {
            filters: nextFilters,
            refine: true,
            savedSnapshot: preservedSnapshot,
          },
        );
      }
      return get().searchByBars(winId, { code: ref.code, start: ref.start, end: ref.end }, { filters: nextFilters, refine: true, keepBookmarks: true });
    },

    queueFilters: (winId, patch) => {
      if (!applyFilterPatch(winId, patch)) return;
      clearTimer(filterSearchTimers, winId);
      filterSearchTimers.set(
        winId,
        setTimeout(() => {
          filterSearchTimers.delete(winId);
          void get().updateFilters(winId, {});
        }, FILTER_SEARCH_DELAY_MS),
      );
    },

    selectCase: (winId, key, cellId) => {
      set((s) => {
        const prev = entryOf(s.windows, winId);
        if (!prev.session) return s;
        const nav: SimilarNav = key !== null && cellId ? { kind: "case", key, cellId } : { kind: "ref" };
        const nextWindows: Record<WindowId, SimilarWindowEntry> = {
          ...s.windows,
          [winId]: {
            ...prev,
            session: { ...prev.session, cursorKey: key },
            nav,
          },
        };
        if (cellId) {
          for (const [otherId, otherEntry] of Object.entries(s.windows) as [WindowId, SimilarWindowEntry][]) {
            if (otherId === winId || !otherEntry.session) continue;
            if (otherEntry.nav.kind === "case" && otherEntry.nav.cellId === cellId) {
              nextWindows[otherId] = {
                ...otherEntry,
                nav: { kind: "free", resume: { kind: "case", key: otherEntry.nav.key }, cellId },
              };
            }
          }
        }
        scheduleActiveMirror(nextWindows);
        return { windows: nextWindows };
      });
    },

    stepCase: (winId, delta, cellId) => {
      const entry = entryOf(get().windows, winId);
      if (!entry.session) return null;
      const { rows, cursorIndex } = visibleMatchesOf(entry.session);
      if (rows.length === 0) return null;
      const nextIndex = cursorIndex === -1 ? (delta > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, cursorIndex + delta));
      const target = rows[nextIndex];
      if (!target) return null;
      get().selectCase(winId, target.key, cellId);
      return target;
    },

    setScrollTop: (winId, scrollTop) => {
      commit(winId, (prev) => {
        if (!prev.session || prev.session.scrollTop === scrollTop) return prev;
        return { ...prev, session: { ...prev.session, scrollTop } };
      });
    },

    toggleBookmark: (winId, key) => {
      let added = false;
      commit(winId, (prev) => {
        if (!prev.session) return prev;
        const exists = prev.session.bookmarks.includes(key);
        if (!exists && prev.session.bookmarks.length >= 30) {
          return prev;
        }
        added = !exists;
        if (prev.session.libId !== null) {
          const baseline = filterRollbackBaseline.get(winId);
          if (baseline && baseline.sessionId === prev.session.id) {
            baseline.dirtyFromOtherEdit = true;
          }
        }
        const bookmarks = exists
          ? prev.session.bookmarks.filter((k) => k !== key)
          : [...prev.session.bookmarks, key];
        return {
          ...prev,
          session: {
            ...prev.session,
            bookmarks,
            dirty: prev.session.libId !== null ? true : prev.session.dirty,
          },
        };
      });
      return added;
    },

    setSort: (winId, sort) => {
      commit(winId, (prev) => {
        if (!prev.session || prev.session.sort === sort) return prev;
        return { ...prev, session: { ...prev.session, sort } };
      });
    },

    toggleStarredOnly: (winId) => {
      commit(winId, (prev) => {
        if (!prev.session) return prev;
        return { ...prev, session: { ...prev.session, starredOnly: !prev.session.starredOnly } };
      });
    },

    swapWithPreviousHistory: (winId) => {
      let restored: SearchSession | null = null;
      cancelInFlight(winId);
      revertUnconfirmedFilters(winId);
      commit(winId, (prev) => {
        if (prev.history.length === 0) return prev;
        const [first, ...rest] = prev.history;
        if (!first) return prev;
        restored = first;
        const nextHistory = prev.session ? [prev.session, ...rest].slice(0, MAX_SIMILAR_HISTORY) : rest;
        return {
          ...prev,
          session: first,
          history: nextHistory,
          nav: { kind: "ref" },
          status: "idle",
          error: null,
          retryAt: null,
        };
      });
      return restored;
    },

    restoreHistoryAt: (winId, index) => {
      let restored: SearchSession | null = null;
      cancelInFlight(winId);
      revertUnconfirmedFilters(winId);
      commit(winId, (prev) => {
        const picked = prev.history[index];
        if (!picked) return prev;
        restored = picked;
        const remaining = prev.history.filter((_, i) => i !== index);
        const nextHistory = prev.session ? [prev.session, ...remaining].slice(0, MAX_SIMILAR_HISTORY) : remaining;
        return {
          ...prev,
          session: picked,
          history: nextHistory,
          nav: { kind: "ref" },
          status: "idle",
          error: null,
          retryAt: null,
        };
      });
      return restored;
    },

    setNav: (winId, nav) => {
      commit(winId, (prev) => ({ ...prev, nav }));
    },

    markCellFree: (cellId, exceptWinId) => {
      const layout = useLayoutStore.getState().layout;
      const chartWin = layout.windows.find((w): w is ChartWindowState => w.id === cellId && w.kind === "chart");
      if (!chartWin) return;
      set((s) => {
        let changed = false;
        const nextWindows: Record<WindowId, SimilarWindowEntry> = { ...s.windows };
        for (const [id, entry] of Object.entries(s.windows) as [WindowId, SimilarWindowEntry][]) {
          if (id === exceptWinId || !entry.session) continue;
          const simWin = layout.windows.find((w): w is SimilarWindowState => w.id === id && w.kind === "similar");
          if (!simWin || !isChartLinkedToSimilar(chartWin, simWin)) continue;
          if (entry.nav.kind === "case" && entry.nav.cellId === cellId) {
            nextWindows[id] = {
              ...entry,
              nav: { kind: "free", resume: { kind: "case", key: entry.nav.key }, cellId },
            };
            changed = true;
          } else if (entry.nav.kind === "ref") {
            nextWindows[id] = {
              ...entry,
              nav: { kind: "free", resume: { kind: "ref" }, cellId },
            };
            changed = true;
          }
        }
        if (!changed) return s;
        scheduleActiveMirror(nextWindows);
        return { windows: nextWindows };
      });
    },

    dismissOtherBarsOnCell: (cellId, exceptWinId) => {
      set((s) => {
        let changed = false;
        const nextWindows: Record<WindowId, SimilarWindowEntry> = { ...s.windows };
        for (const [id, entry] of Object.entries(s.windows) as [WindowId, SimilarWindowEntry][]) {
          if (id === exceptWinId || !entry.session) continue;
          if (entry.nav.kind === "case" && entry.nav.cellId === cellId) {
            nextWindows[id] = {
              ...entry,
              nav: { kind: "free", resume: { kind: "case", key: entry.nav.key }, cellId, dismissed: true },
            };
            changed = true;
          } else if (entry.nav.kind === "free" && entry.nav.cellId === cellId && !entry.nav.dismissed) {
            nextWindows[id] = {
              ...entry,
              nav: { ...entry.nav, dismissed: true },
            };
            changed = true;
          }
        }
        if (!changed) return s;
        scheduleActiveMirror(nextWindows);
        return { windows: nextWindows };
      });
    },

    dismissFreeBar: (winId) => {
      commit(winId, (prev) => {
        if (prev.nav.kind !== "free") return prev;
        return { ...prev, nav: { ...prev.nav, dismissed: true } };
      });
    },

    setSelectMode: (cellId, active) => {
      set((s) => {
        if ((s.selectModeByCell[cellId] ?? false) === active) return s;
        return { selectModeByCell: { ...s.selectModeByCell, [cellId]: active } };
      });
    },

    toggleSelectMode: (cellId) => {
      const next = !(get().selectModeByCell[cellId] ?? false);
      get().setSelectMode(cellId, next);
      return next;
    },

    clearWindow: (winId) => {
      cancelInFlight(winId);
      filterRollbackBaseline.delete(winId);
      set((s) => {
        const hadWindow = winId in s.windows;
        const windows = hadWindow ? { ...s.windows } : s.windows;
        if (hadWindow) {
          delete windows[winId];
          scheduleActiveMirror(windows);
        }
        const remainingSimilars = useLayoutStore
          .getState()
          .layout.windows.filter((w): w is SimilarWindowState => w.kind === "similar" && w.id !== winId);
        const pruned = pruneSelectModeByCell(s.selectModeByCell, remainingSimilars);
        if (!hadWindow && !pruned.changed) return s;
        return {
          ...(hadWindow ? { windows } : {}),
          ...(pruned.changed ? { selectModeByCell: pruned.next } : {}),
        };
      });
    },

    switchLayout: (layoutId) => {
      flushPendingMirror();
      for (const id of [...controllers.keys()]) {
        cancelInFlight(id);
      }
      for (const id of Object.keys(get().windows) as WindowId[]) {
        cancelInFlight(id);
      }
      filterRollbackBaseline.clear();
      for (const listener of layoutSwitchListeners) {
        listener();
      }
      activeMirrorLayoutId = layoutId;
      const hydrated = hydrateWindowsForLayout(layoutId, useLayoutStore.getState().layout);
      set({ windows: hydrated, selectModeByCell: {} });
    },

    reconcileWithLayout: () => {
      const layout = useLayoutStore.getState().layout;
      const liveSimilars = layout.windows.filter((w): w is SimilarWindowState => w.kind === "similar");
      set((s) => {
        const pruned = pruneSelectModeByCell(s.selectModeByCell, liveSimilars);
        const reconciled = reconcileWindowsNav(s.windows, layout);
        if (!pruned.changed && !reconciled.changed) return s;
        if (reconciled.changed) scheduleActiveMirror(reconciled.windows);
        return {
          ...(pruned.changed ? { selectModeByCell: pruned.next } : {}),
          ...(reconciled.changed ? { windows: reconciled.windows } : {}),
        };
      });
    },
  };
});

let lastObservedLayoutId = useLayoutStore.getState().layout.id;
let lastObservedLayoutSession = useLayoutStore.getState().session;
let lastObservedSimilarIds = new Set(
  useLayoutStore.getState().layout.windows.filter((w) => w.kind === "similar").map((w) => w.id),
);
useLayoutStore.subscribe((state) => {
  if (state.layout.id !== lastObservedLayoutId || state.session !== lastObservedLayoutSession) {
    lastObservedLayoutId = state.layout.id;
    lastObservedLayoutSession = state.session;
    lastObservedSimilarIds = new Set(
      state.layout.windows.filter((w) => w.kind === "similar").map((w) => w.id),
    );
    useSimilarStore.getState().switchLayout(state.layout.id);
    return;
  }
  const nextSimilarIds = new Set(
    state.layout.windows.filter((w) => w.kind === "similar").map((w) => w.id),
  );
  for (const prevId of lastObservedSimilarIds) {
    if (!nextSimilarIds.has(prevId)) {
      useSimilarStore.getState().clearWindow(prevId);
    }
  }
  lastObservedSimilarIds = nextSimilarIds;
  useSimilarStore.getState().reconcileWithLayout();
});

export function useSimilarEntry(winId: WindowId): SimilarWindowEntry {
  return useSimilarStore((s) => s.windows[winId] ?? EMPTY_SIMILAR_ENTRY);
}
