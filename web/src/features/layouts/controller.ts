import { flushSync } from "react-dom";
import { create } from "zustand";
import type { Layout } from "../../api/generated/Layout";
import type { LayoutInput } from "../../api/generated/LayoutInput";
import type { LayoutSummary } from "../../api/generated/LayoutSummary";
import { ApiRequestError, deleteJson, putJson } from "../../api/http";
import { withReadRetry } from "../../api/retry";
import { fetchLayout, fetchLayouts, layoutPath } from "../../api/userData";
import { tidyCanvas } from "../workspace/canvasCommands";
import { defaultDock } from "../../layout/dock/fit";
import type { Size } from "../../layout/canvas/geometry";
import { windowWorkspaceSize } from "../../layout/windowWorkspaceSize";
import { layoutFromPreset, presetById, type LayoutPresetId } from "../../layout/presets";
import { layoutAutosave, type LayoutMeta, type LayoutSaver, type LayoutSaveResult, type ReplacedLayout } from "../../persist/autosave";
import { clearGroupSymbols, readGroupSymbols, writeGroupSymbols } from "../../persist/groupSymbols";
import { restoreLayout, type RestoredLayout } from "../../persist/restore";
import { useWatchlistStore } from "../../stores/watchlist";
import { clearLayoutDraft, readLayoutDraft, readUnsaved, renameLayoutDraft } from "../../persist/unsaved";
import { useDrawingSession } from "../../stores/drawingSession";
import { clearActiveWindow } from "../../stores/activeWindow";
import { useLayoutStore, chartWindows, windowRefs, type EditableLayout } from "../../stores/layout";
import { toWireWindow } from "../../persist/windowStates";
import { usePersistStore } from "../../stores/persist";
import { useSelectionStore } from "../../stores/selection";
import { clearSimilarMirror } from "../../stores/similar";
import { useUiStore } from "../../stores/ui";
import { useIndicatorPreview } from "../indicator-command/preview";

interface LayoutMenuState {
  phase: "ready" | "busy";
  layouts: LayoutSummary[];
  serverCopy: Layout | null;
}

export const useLayoutsStore = create<LayoutMenuState>()(() => ({ phase: "ready", layouts: [], serverCopy: null }));

function noteServerCopy(server: Layout): void {
  const known = useLayoutsStore.getState().serverCopy;
  if (known?.id === server.id && known.revision >= server.revision) return;
  useLayoutsStore.setState({ serverCopy: server });
}

export function useServerCopy(): { readonly copy: Layout | null; readonly ahead: boolean } {
  const layoutId = useLayoutStore((s) => s.layout.id);
  const serverCopy = useLayoutsStore((s) => s.serverCopy);
  const copy = serverCopy?.id === layoutId ? serverCopy : null;
  return { copy, ahead: copy !== null && copy.revision > layoutAutosave().savers.layout.baseRevision() };
}

export function layoutNameProblem(input: string, layouts: readonly LayoutSummary[], ownId?: string): string | null {
  const name = input.trim();
  if ([...name].length < 1 || [...name].length > 20) return "레이아웃 이름은 앞뒤 공백을 빼고 1~20자여야 합니다";
  if (layouts.some((layout) => layout.id !== ownId && layout.name === name)) return "같은 이름의 레이아웃이 있습니다";
  return null;
}

export function nextPresetLayoutName(baseName: string, layouts: readonly LayoutSummary[]): string {
  const taken = new Set(layouts.map((layout) => layout.name));
  const trimmed = baseName.trim();
  if (!taken.has(trimmed)) return trimmed;
  for (let suffix = 2; suffix < 1000; suffix++) {
    const tail = ` ${suffix}`;
    const head = [...trimmed].slice(0, 20 - [...tail].length).join("");
    const candidate = `${head}${tail}`;
    if (!taken.has(candidate)) return candidate;
  }
  return trimmed;
}

export const showLayoutError = (error: unknown) => useSelectionStore.getState().showToast(error instanceof Error ? error.message : String(error));

const metaOf = ({ baseRevision, serverRevision, savedAt, serverCharts }: RestoredLayout): LayoutMeta => ({ baseRevision, serverRevision, savedAt, serverCharts });

function showInPlace(layout: EditableLayout, state: { readonly savedLayout: EditableLayout; readonly dirty: boolean; readonly hasDraft: boolean }, meta: LayoutMeta): LayoutSaver {
  useLayoutStore.getState().load(layout, state);
  const autosave = layoutAutosave();
  autosave.replaceLayout(layout, meta);
  const charts = chartWindows(layout);
  if (!charts.some((chart) => chart.id === useSelectionStore.getState().activeCell)) {
    useSelectionStore.setState({ activeCell: charts[0]!.id, hoveredCell: null });
  }
  return autosave.savers.layout;
}

function install(next: RestoredLayout) {
  const autosave = layoutAutosave();
  flushSync(() => usePersistStore.getState().setPhase({ kind: "restoring" }));
  clearActiveWindow();
  useSelectionStore.setState({ activeCell: chartWindows(next.layout)[0]!.id, hoveredCell: null, dialog: null, chartPop: null, toast: null });
  useDrawingSession.getState().clearCells();
  useIndicatorPreview.setState({ current: null });
  useLayoutStore.getState().load(next.layout, {
    savedLayout: next.savedLayout,
    dirty: next.dirty,
    hasDraft: next.hasDraft,
  });
  autosave.replaceLayout(next.layout, metaOf(next));
  if (next.discardedDraft) clearLayoutDraft(next.layout.id);
  useUiStore.getState().setLastLayoutId(next.layout.id);
  usePersistStore.getState().setPhase({ kind: "ready" });
}

export interface LayoutCommandsDeps {
  list: typeof fetchLayouts;
  get: typeof fetchLayout;
  put(layout: LayoutInput): Promise<Layout>;
  delete(id: string): Promise<void>;
  restore(stored: Layout, options?: { ignoreDraft?: boolean }): Promise<RestoredLayout>;
  install(next: RestoredLayout): void;
  uuid(): string;
  workspaceSize(): Size;
}

export function createLayoutCommands(deps: LayoutCommandsDeps) {
  let pendingDelete: { id: string; next: RestoredLayout | null } | null = null;
  const refresh = async () => {
    const layouts = await deps.list();
    useLayoutsStore.setState({ layouts });
    return layouts;
  };
  const afterMutation = async () => {
    try { await refresh(); }
    catch (error) { showLayoutError(`레이아웃 변경은 저장했지만 목록을 새로 읽지 못했습니다. ${error instanceof Error ? error.message : String(error)}`); }
  };
  const finishDeletion = async (pending: NonNullable<typeof pendingDelete>) => {
    pendingDelete = null;
    clearLayoutDraft(pending.id);
    clearGroupSymbols(pending.id);
    clearSimilarMirror(pending.id);
    if (pending.next) deps.install(pending.next);
    await afterMutation();
  };
  const reconcileDeletion = async () => {
    const pending = pendingDelete;
    if (!pending) return false;
    try { await deps.get(pending.id); }
    catch (error) {
      if (error instanceof ApiRequestError && error.code === "not_found") {
        await finishDeletion(pending);
        return true;
      }
      throw new Error(`레이아웃 지우기 결과를 확인하지 못했습니다. 연결을 확인한 뒤 다시 시도하세요. ${error instanceof Error ? error.message : String(error)}`);
    }
    pendingDelete = null;
    return false;
  };
  async function run(work: () => Promise<void>): Promise<void>;
  async function run<T>(work: () => Promise<T>, fallback: T): Promise<T>;
  async function run<T>(work: () => Promise<T>, fallback?: T): Promise<T | undefined> {
    if (useLayoutsStore.getState().phase !== "ready" || usePersistStore.getState().phase.kind !== "ready") {
      return fallback;
    }
    useLayoutsStore.setState({ phase: "busy" });
    try {
      if (pendingDelete && await reconcileDeletion()) return fallback;
      return await work();
    } finally {
      useLayoutsStore.setState({ phase: "ready" });
    }
  }
  const name = (input: string, ownId?: string) => {
    const problem = layoutNameProblem(input, useLayoutsStore.getState().layouts, ownId);
    if (problem) throw new Error(problem);
    return input.trim();
  };
  return {
    refresh: () => run(async () => { await refresh(); }),
    save: (options?: { force?: boolean }): Promise<LayoutSaveResult> =>
      run<LayoutSaveResult>(async () => {
        const result = await layoutAutosave().savers.layout.save(options);
        if (result.kind === "saved") {
          const updatedAt = result.layout.updatedAt > 0 ? result.layout.updatedAt : Math.floor(Date.now() / 1000);
          useLayoutsStore.setState((s) => ({
            layouts: s.layouts.map((entry) =>
              entry.id === result.layout.id ? { ...entry, name: result.layout.name, updatedAt } : entry,
            ),
          }));
          noteServerCopy(result.layout);
        } else if (result.kind === "conflict") {
          noteServerCopy(result.server);
        }
        return result;
      }, { kind: "noop" }),
    readServerCopy: async () => {
      noteServerCopy(await deps.get(useLayoutStore.getState().layout.id));
    },
    undoSave: (saved: Layout, { layout: previous, openedRevision }: ReplacedLayout) => run(async () => {
      if (useLayoutStore.getState().layout.id !== saved.id) return;
      const latest = await deps.get(saved.id);
      if (latest.revision !== saved.revision) throw new Error("그사이 새로 저장한 배치가 있어 취소하지 못했습니다");
      layoutAutosave().savers.layout.recordDraft(useLayoutStore.getState().layout, true);
      const returned = await deps.put({
        id: saved.id,
        name: latest.name,
        sync: previous.sync,
        windows: previous.windows,
        placement: previous.placement,
        revision: Math.max(Date.now(), latest.revision + 1),
      });
      const next = await deps.restore(returned, { ignoreDraft: true });
      const store = useLayoutStore.getState();
      store.markServerDiffers(next.savedLayout);
      const autosave = layoutAutosave();
      const replacedOtherDevice = previous.revision > openedRevision;
      autosave.replaceLayout(store.layout, { ...metaOf(next), baseRevision: replacedOtherDevice ? openedRevision : next.baseRevision });
      autosave.savers.layout.recordDraft(store.layout, true);
      noteServerCopy(returned);
      await afterMutation();
    }),
    loadFromServer: () => run<(() => void) | null>(async () => {
      const server = await deps.get(useLayoutStore.getState().layout.id);
      const next = await deps.restore(server, { ignoreDraft: true });
      const { layout, dirty, groupSymbols } = useLayoutStore.getState();
      const baseRevision = layoutAutosave().savers.layout.baseRevision();
      const loaded = showInPlace(next.layout, { savedLayout: next.savedLayout, dirty: false, hasDraft: false }, metaOf(next));
      loaded.discardDraft(next.layout);
      noteServerCopy(server);
      return () => {
        const now = useLayoutStore.getState();
        if (now.layout.id !== layout.id || now.dirty) return;
        writeGroupSymbols(layout, groupSymbols);
        showInPlace(layout, { savedLayout: next.savedLayout, dirty, hasDraft: true }, { ...metaOf(next), baseRevision }).recordDraft(layout, dirty);
      };
    }, null),
    open: (id: string) => run(async () => {
      if (useLayoutStore.getState().layout.id === id) return;
      deps.install(await deps.restore(await deps.get(id)));
    }),
    saveAs: (input: string) => run(async () => {
      const nextName = name(input);
      const { layout: snapshot, savedLayout: originalSaved, groupSymbols: snapshotGroupSymbols } = useLayoutStore.getState();
      const saved = await deps.put({ ...snapshot, windows: snapshot.windows.map(toWireWindow), id: deps.uuid(), name: nextName, revision: Date.now() });
      try {
        const next = await deps.restore(saved, { ignoreDraft: true });
        layoutAutosave().savers.layout.discardDraft(originalSaved);
        writeGroupSymbols(next.layout, snapshotGroupSymbols);
        deps.install(next);
      } finally { await afterMutation(); }
    }),
    copy: (id: string, input: string) => run(async () => {
      const nextName = name(input);
      const source = await deps.get(id);
      const saved = await deps.put({ id: deps.uuid(), name: nextName, sync: source.sync, windows: source.windows, placement: source.placement, revision: Date.now() });
      try {
        const { layout } = await deps.restore(saved, { ignoreDraft: true });
        const original = { ...layout, id };
        writeGroupSymbols(layout, readGroupSymbols(original));
      } finally { await afterMutation(); }
    }),
    createFromPreset: (presetId: LayoutPresetId) => run(async () => {
      const preset = presetById(presetId);
      const nextName = nextPresetLayoutName(preset.name, await refresh());
      const draft = layoutFromPreset(preset, deps.uuid(), nextName, useUiStore.getState().prefs.chartPeriodTemplates, deps.workspaceSize());
      const saved = await deps.put({ ...draft, windows: draft.windows.map(toWireWindow), revision: Date.now() });
      try {
        const next = await deps.restore(saved, { ignoreDraft: true });
        deps.install(next);
      } finally { await afterMutation(); }
    }),
    rename: (input: string, id = useLayoutStore.getState().layout.id) => run(async () => {
      const nextName = name(input, id);
      const latest = await deps.get(id);
      const saved = await deps.put({
        id: latest.id,
        name: nextName,
        sync: latest.sync,
        windows: latest.windows,
        placement: latest.placement,
        revision: Math.max(Date.now(), latest.revision + 1),
      });
      if (id !== useLayoutStore.getState().layout.id) {
        renameLayoutDraft(id, nextName, { from: latest.revision, to: saved.revision });
        await afterMutation();
        return;
      }
      const saver = layoutAutosave().savers.layout;
      const serverWasAhead = latest.revision > saver.baseRevision();
      saver.noteServerSaved(saved.revision, Date.now(), undefined, !serverWasAhead);
      useLayoutStore.getState().applyServerRename(nextName);
      noteServerCopy(saved);
      const after = useLayoutStore.getState();
      if (after.hasDraft) saver.recordDraft(after.layout, after.dirty);
      await afterMutation();
    }),
    delete: (id = useLayoutStore.getState().layout.id) => run(async () => {
      const layouts = await refresh();
      const first = layouts.find((layout) => layout.id !== id);
      if (!first) throw new Error("레이아웃은 하나 이상 있어야 합니다");
      const next = id === useLayoutStore.getState().layout.id ? await deps.restore(await deps.get(first.id)) : null;
      const pending = { id, next };
      pendingDelete = pending;
      try { await deps.delete(id); }
      catch (error) {
        if (await reconcileDeletion()) return;
        throw error;
      }
      await finishDeletion(pending);
    }),
    resetPlacement: () => {
      if (useLayoutsStore.getState().phase !== "ready") return;
      if (useUiStore.getState().prefs.placementMode === "canvas" && useLayoutStore.getState().canvasArea) { tidyCanvas(); return; }
      const { layout, arrange } = useLayoutStore.getState();
      arrange({ windows: layout.windows, placement: { ...layout.placement, dock: defaultDock(windowRefs(layout.windows)) } });
    },
  };
}

export const layoutCommands = createLayoutCommands({
  list: () => withReadRetry((s) => fetchLayouts(s)),
  get: (id) => withReadRetry((s) => fetchLayout(id, s)),
  put: (body) => putJson<Layout>(layoutPath(body.id), body),
  delete: (id) => deleteJson(layoutPath(id)),
  restore: (stored, options) => restoreLayout(stored, { unsaved: readUnsaved, layoutDraft: readLayoutDraft }, useWatchlistStore.getState().lists, options),
  install,
  uuid: () => crypto.randomUUID(),
  workspaceSize: windowWorkspaceSize,
});
