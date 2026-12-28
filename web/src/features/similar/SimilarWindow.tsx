import { WindowHeadOr } from "../workspace/windowHeadSlot";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { WindowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useAccountStore } from "../../stores/account";
import { useSimilarEntry, useSimilarStore, visibleMatchesOf, type VisibleMatchRow } from "../../stores/similar";
import { DEFAULT_SIMILAR_FILTERS } from "../../stores/similarExplain";
import { buildSavedSnapshotFromSession, followLibraryWhileOpen, useSimilarLibraryStore } from "./libraryStore";
import { leavesUnder, type FilterPatch } from "./conditionPeek";
import { MiniCandles } from "./MiniCandles";
import { navigateStepCase, navigateToCase, navigateToRef, restoreHydratedCaseNav } from "./navigate";
import { runRecentBarsSearch } from "./recentBarsSearch";
import { noteOf, saveShape } from "./saveShape";
import { shapeNameOf } from "./shapeName";
import { SimilarFilters } from "./SimilarFilters";
import { SimilarMatchList } from "./SimilarMatchList";
import { SimilarRateLimitBar } from "./SimilarRateLimitBar";
import { SimilarSaveDrop } from "./SimilarSaveDrop";
import { ShapeChoices, SimilarShapeDrop } from "./SimilarShapePicker";
import { SimilarShortcutHelp } from "./SimilarShortcutHelp";
import { SimilarStage } from "./SimilarStage";
import { ChevronIcon } from "../../ui/icons";
import { TextButton } from "../ui/WindowRows";
import "./similar.css";

export function SimilarWindow({ id }: { id: WindowId }) {
  const entry = useSimilarEntry(id);
  const win = useLayoutStore((s) => {
    const found = s.layout.windows.find((w) => w.id === id);
    return found?.kind === "similar" ? found : null;
  });
  const searchByBars = useSimilarStore((s) => s.searchByBars);
  const updateFilters = useSimilarStore((s) => s.updateFilters);
  const queueFilters = useSimilarStore((s) => s.queueFilters);
  const setScrollTop = useSimilarStore((s) => s.setScrollTop);
  const toggleBookmark = useSimilarStore((s) => s.toggleBookmark);
  const setSort = useSimilarStore((s) => s.setSort);
  const toggleStarredOnly = useSimilarStore((s) => s.toggleStarredOnly);
  const accountState = useAccountStore((s) => s.status?.state);
  const refreshLibrary = useSimilarLibraryStore((s) => s.refresh);
  const loadFullPattern = useSimilarLibraryStore((s) => s.loadFull);
  const [helpOpen, setHelpOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const libraryTriggerRef = useRef<HTMLButtonElement>(null);
  const saveTriggerRef = useRef<HTMLButtonElement>(null);
  const [peeked, setPeeked] = useState<FilterPatch | null>(null);
  const savingRef = useRef(false);
  const windowRef = useRef<HTMLDivElement>(null);

  const layoutId = useLayoutStore((s) => s.layout.id);
  const restoredRefKey = useRef<string | null>(null);
  const restoreRetriesRef = useRef<number>(0);
  const restoredNavRef = useRef<string | null>(null);

  useEffect(() => {
    void refreshLibrary();
  }, [refreshLibrary, accountState]);
  useEffect(followLibraryWhileOpen, []);

  useEffect(() => {
    if (restoredNavRef.current === layoutId) return;
    if (entry.session && entry.nav.kind === "case") {
      restoredNavRef.current = layoutId;
      restoreHydratedCaseNav(id);
    }
  }, [entry.session, entry.nav.kind, id, layoutId]);

  const hasSession = entry.session !== null;
  const lastRefCode = win?.lastRef?.code ?? null;
  const lastRefStart = win?.lastRef?.start ?? null;
  const lastRefEnd = win?.lastRef?.end ?? null;
  const lastRefFiltersRef = useRef(win?.filters);
  lastRefFiltersRef.current = win?.filters;

  useEffect(() => {
    if (hasSession || !lastRefCode || !lastRefStart || !lastRefEnd) return;
    const key = `${layoutId}:${lastRefCode}@${lastRefStart}:${lastRefEnd}`;
    if (restoredRefKey.current === key) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubPending: (() => void) | null = null;
    const refToRestore = { code: lastRefCode, start: lastRefStart, end: lastRefEnd };
    const filters = lastRefFiltersRef.current ?? DEFAULT_SIMILAR_FILTERS;

    const attempt = async () => {
      if (cancelled) return;
      const before = useSimilarStore.getState().windows[id];
      if (before?.session || before?.status === "loading" || before?.status === "error") return;
      const result = await searchByBars(id, refToRestore, { filters });
      if (cancelled || result !== null) return;
      const latest = useSimilarStore.getState().windows[id];
      if (latest?.session || latest?.status === "error" || latest?.status === "loading") return;
      if (restoreRetriesRef.current >= 2) {
        restoredRefKey.current = null;
        return;
      }
      restoreRetriesRef.current += 1;
      timer = setTimeout(() => {
        if (!cancelled) void attempt();
      }, 250 * restoreRetriesRef.current);
    };

    const currentEntry = useSimilarStore.getState().windows[id];
    if (currentEntry?.session || currentEntry?.status === "error") return;
    if (currentEntry?.status === "loading") {
      unsubPending = useSimilarStore.subscribe((s) => {
        const next = s.windows[id];
        if (!next || next.session || next.status === "error") {
          unsubPending?.();
          unsubPending = null;
          return;
        }
        if (next.status === "idle") {
          unsubPending?.();
          unsubPending = null;
          if (!cancelled && restoredRefKey.current !== key) {
            restoredRefKey.current = key;
            restoreRetriesRef.current = 0;
            void attempt();
          }
        }
      });
    } else {
      restoredRefKey.current = key;
      restoreRetriesRef.current = 0;
      void attempt();
    }

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      unsubPending?.();
      if (!useSimilarStore.getState().windows[id]?.session && restoredRefKey.current === key) {
        restoredRefKey.current = null;
      }
    };
  }, [hasSession, id, layoutId, lastRefCode, lastRefEnd, lastRefStart, searchByBars]);

  const view = useMemo(
    () => (entry.session ? visibleMatchesOf(entry.session) : { rows: [] as VisibleMatchRow[], cursorIndex: -1 }),
    [entry.session],
  );

  const handleSelectRow = useCallback(
    (row: VisibleMatchRow) => {
      navigateToCase(id, row.key);
    },
    [id],
  );

  const openLibrary = () => {
    setSaveOpen(false);
    void refreshLibrary();
    setLibraryOpen(true);
  };

  const handleSave = async () => {
    const current = entry.session;
    if (!current || savingRef.current) return;
    setLibraryOpen(false);
    if (current.libId !== null) {
      setSaveOpen(true);
      return;
    }
    savingRef.current = true;
    try {
      await saveShape(id, current, noteOf(current), "new");
      setSaveOpen(useSimilarStore.getState().windows[id]?.session?.id === current.id);
    } catch (err) {
      useSelectionStore.getState().showToast(err instanceof Error ? err.message : "모양을 저장하지 못했습니다", { tone: "error" });
    } finally {
      savingRef.current = false;
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || saveOpen || libraryOpen || helpOpen) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("[popover]:popover-open, [role='dialog']")) return;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const key = e.key;
    if (key === "ArrowDown" || key === "j") {
      e.preventDefault();
      navigateStepCase(id, 1);
    } else if (key === "ArrowUp" || key === "k") {
      e.preventDefault();
      navigateStepCase(id, -1);
    } else if (key === "Enter") {
      if (target?.closest("button, a, select, [role='button']")) return;
      if (entry.session?.cursorKey) {
        e.preventDefault();
        navigateToCase(id, entry.session.cursorKey);
      } else if (view.rows.length > 0) {
        e.preventDefault();
        navigateToCase(id, view.rows[0]!.key);
      }
    } else if (key === "r" || key === "R") {
      e.preventDefault();
      void runRecentBarsSearch(id);
    } else if (key === "s" || key === "S") {
      if (entry.session) {
        e.preventDefault();
        void handleSave();
      }
    } else if (key === "l" || key === "L") {
      e.preventDefault();
      openLibrary();
    } else if (key === "?") {
      e.preventDefault();
      e.stopPropagation();
      setHelpOpen(true);
    }
  };

  const session = entry.session;

  const handleResearchSnapshot = useCallback(async () => {
    if (!session?.snapshotOf) return;
    const libState = useSimilarLibraryStore.getState();
    const found =
      libState.accountItems.find((e) => e.id === session.snapshotOf?.id) ??
      libState.localItems.find((e) => e.id === session.snapshotOf?.id);
    let fullSnapshot = null;
    if (found) {
      try {
        fullSnapshot = await loadFullPattern(found.id, found.source);
      } catch {
        fullSnapshot = null;
      }
    }
    if (fullSnapshot) {
      await useSimilarStore.getState().searchByFeatures(
        id,
        {
          code: fullSnapshot.ref.code,
          name: fullSnapshot.ref.name,
          start: fullSnapshot.ref.start,
          end: fullSnapshot.ref.end,
          market: fullSnapshot.ref.market,
          bars: fullSnapshot.ref.features,
          frame: fullSnapshot.ref.frame,
          previewBars: fullSnapshot.ref.bars,
          coreStartIndex: fullSnapshot.ref.coreStartIndex,
        },
        {
          filters: session.filters,
          libId: session.libId ?? fullSnapshot.id,
          libName: session.libName ?? fullSnapshot.name,
          newAfterDay: session.snapshotOf.savedLastDay,
          savedBookmarks: session.bookmarks,
          savedSnapshot: fullSnapshot.snapshot,
        },
      );
      navigateToRef(id);
      return;
    }
    const fallbackSnapshot = buildSavedSnapshotFromSession(session);
    await useSimilarStore.getState().searchByFeatures(
      id,
      {
        code: session.reference.code,
        name: session.reference.name,
        start: session.reference.start,
        end: session.reference.end,
        market: session.market,
        bars: session.reference.features,
        frame: session.reference.frame,
        previewBars: session.reference.bars,
        coreStartIndex: session.reference.coreStartIndex,
      },
      {
        filters: session.filters,
        libId: session.libId,
        libName: session.libName,
        newAfterDay: session.snapshotOf.savedLastDay,
        savedBookmarks: session.bookmarks,
        savedSnapshot: fallbackSnapshot,
      },
    );
    navigateToRef(id);
  }, [id, loadFullPattern, session]);

  const shown = view.rows[view.cursorIndex] ?? view.rows[0] ?? null;
  const leaves = (row: VisibleMatchRow) =>
    session !== null && peeked !== null && leavesUnder(peeked, { reference: session.reference, lastDay: session.lastDay }, row);
  const loading = entry.status === "loading";

  return (
    <div
      ref={windowRef}
      className="sim-window"
      data-testid="similar-window"
      data-window-id={id}
      aria-busy={loading}
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      {session && (
        <>
          <WindowHeadOr windowId={id} slot="title">
            <button
              ref={libraryTriggerRef}
              type="button"
              className="sim-shape-trigger"
              data-testid="similar-library-trigger"
              data-window-grab=""
              aria-haspopup="dialog"
              aria-expanded={libraryOpen}
              title="찾을 모양 바꾸기 (L)"
              onClick={() => (libraryOpen ? setLibraryOpen(false) : openLibrary())}
            >
              <MiniCandles bars={session.reference.bars.slice(session.reference.coreStartIndex)} coreStartIndex={0} width={34} height={20} />
              <span className="sim-shape-name">{shapeNameOf(session)}</span>
              <ChevronIcon size={12} />
            </button>
          </WindowHeadOr>
          <WindowHeadOr windowId={id} slot="inline">
            <TextButton
              ref={saveTriggerRef}
              className="sim-head-text"
              data-testid="similar-save-btn"
              aria-haspopup="dialog"
              expanded={saveOpen}
              title="모양 저장 (S)"
              onClick={() => (saveOpen ? setSaveOpen(false) : void handleSave())}
            >
              {session.libId !== null && !session.dirty ? "저장됨" : "저장"}
            </TextButton>
            <SimilarFilters filters={session.filters} onPeek={setPeeked} onChange={(patch) => queueFilters(id, patch)} />
          </WindowHeadOr>
        </>
      )}

      {entry.retryAt !== null ? (
        <SimilarRateLimitBar retryAt={entry.retryAt} />
      ) : (
        entry.error && (
          <div className="sim-error-bar" role="alert" data-testid="similar-error">
            {entry.error}
          </div>
        )
      )}

      {session ? (
        <>
          <SimilarStage reference={session.reference} rows={view.rows} shown={shown} />
          <SimilarMatchList
            session={session}
            rows={view.rows}
            cursorIndex={view.cursorIndex}
            shownKey={shown?.key ?? null}
            loading={loading}
            leaves={leaves}
            onSelect={handleSelectRow}
            onToggleBookmark={(key) => {
              toggleBookmark(id, key);
            }}
            onSortChange={(sort) => setSort(id, sort)}
            onToggleStarredOnly={() => toggleStarredOnly(id)}
            onRelaxFilter={(patch) => {
              void updateFilters(id, patch);
            }}
            onScrollChange={(top) => setScrollTop(id, top)}
            onResearchToday={() => {
              void handleResearchSnapshot();
            }}
          />
          {saveOpen && <SimilarSaveDrop anchor={saveTriggerRef} winId={id} session={session} onClose={() => setSaveOpen(false)} />}
          {libraryOpen && (
            <SimilarShapeDrop anchor={libraryTriggerRef} winId={id} session={session} history={entry.history} onClose={() => setLibraryOpen(false)} />
          )}
        </>
      ) : (
        <div className="sim-first" data-testid="similar-empty">
          <p className="sim-empty-title">{loading ? "닮은 구간을 찾는 중" : "어떤 모양을 찾을까요?"}</p>
          <p className="sim-first-hint">차트의 띠를 끌어서 고를 수도 있습니다</p>
          <ShapeChoices winId={id} session={null} history={entry.history} />
        </div>
      )}

      <SimilarShortcutHelp open={helpOpen} anchorRef={session ? libraryTriggerRef : windowRef} onClose={() => setHelpOpen(false)} />
    </div>
  );
}