import type { Layout } from "../api/generated/Layout";
import type { LayoutInput } from "../api/generated/LayoutInput";
import type { LayoutWindow } from "../api/generated/LayoutWindow";
import { ApiRequestError } from "../api/http";
import { withReadRetry } from "../api/retry";
import type { UiState } from "../api/generated/UiState";
import type { Watchlists } from "../api/generated/Watchlists";
import { fetchWatchlists, layoutPath, UI_STATE_PATH, WATCHLISTS_PATH } from "../api/userData";
import { type EditableLayout, useLayoutStore } from "../stores/layout";
import { type SaveTarget, usePersistStore } from "../stores/persist";
import { useUiStore } from "../stores/ui";
import { useWatchlistStore } from "../stores/watchlist";
import { WATCHLISTS_VERSION } from "../lib/watchlist";
import { discardLegacyTapeMatrixConfig, hasStoredTapeMatrixFields, readLegacyTapeMatrixConfig } from "../layout/windows/tapeMatrixConfig";
import { windowId } from "../layout/kinds";
import { exceedsLimit, WATCHLISTS_LIMIT_BYTES } from "./bytes";
import { type CommitOutcome, type ConditionalCommit, createSaver, type Saver, type SaverOptions, type ServerCopy, type SaveState } from "./saver";
import { clearLayoutDraft, clearUnsaved, type LayoutDraft, writeLayoutDraft, writeUnsaved } from "./unsaved";
import { toWireWindow } from "./windowStates";
import { toUiState } from "./uiState";
import type { LayoutReceiptRecorder, ReceiptSession } from "./layoutReceipt";

const DEBOUNCE_MS = 1000;
export const RECENT_CLEARED = "최근 본 종목 기록을 지웠습니다";
const LAYOUT_TOO_LARGE_MESSAGE = "레이아웃이 저장 한도를 넘습니다";

export interface ReplacedLayout {
  readonly layout: Layout;
  readonly openedRevision: number;
}

export type LayoutSaveResult =
  | { readonly kind: "saved"; readonly layout: Layout; readonly previous: ReplacedLayout | null }
  | { readonly kind: "conflict"; readonly server: Layout }
  | { readonly kind: "failed"; readonly reason: "too_large" | "error"; readonly message: string }
  | { readonly kind: "noop" };

export interface LayoutMeta {
  readonly baseRevision: number;
  readonly serverRevision: number;
  readonly savedAt: number | null;
  readonly serverCharts?: readonly string[];
}

export interface LayoutSaver {
  recordDraft(layout: EditableLayout, dirty: boolean): boolean;
  save(options?: { force?: boolean; allowClean?: boolean }): Promise<LayoutSaveResult>;
  discardDraft(savedLayout: EditableLayout): void;
  noteServerSaved(revision: number, savedAtMs: number | null, serverCharts?: readonly string[], advanceBase?: boolean): void;
  baseRevision(): number;
  savedAt(): number | null;
  stop(): Promise<void>;
}

export interface AutosaveDeps {
  put(path: string, json: string, opts: { keepalive: boolean }): Promise<unknown>;
  getLayout?(id: string): Promise<Layout>;
  toast(text: string): void;
  revisions: Record<SaveTarget, number>;
  layoutMeta?: LayoutMeta;
  serverCharts?: readonly string[];
  receipt: LayoutReceiptRecorder;
  unsaved?: (target: SaveTarget) => SaverOptions<object>["unsaved"];
  layoutDraft?: {
    write(draft: LayoutDraft): boolean;
    clear(layoutId: string): void;
  };
  otherLayoutWindows?: (excludeLayoutId: string) => Promise<readonly LayoutWindow[]>;
  now?(): number;
}

type WatchlistsBody = Omit<Watchlists, "revision">;

export interface Autosave {
  savers: { layout: LayoutSaver; ui: Saver<Omit<UiState, "revision">>; watchlist: Saver<WatchlistsBody> };
  retry(): void;
  flush(): void;
  refreshWatchlists(): Promise<void>;
  stop(): void;
  replaceLayout(layout: EditableLayout, meta: LayoutMeta): void;
}

let active: Autosave | null = null;
interface LayoutSession {
  current: EditableLayout;
  saver: LayoutSaver;
  owned: boolean;
  receipt: ReceiptSession;
}

function isLayoutResponse(value: unknown): value is Layout {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.name === "string" &&
    typeof candidate.revision === "number" &&
    typeof candidate.updatedAt === "number" &&
    Array.isArray(candidate.windows)
  );
}

async function discardMigratedTapeMatrixKeys(json: string, otherLayoutWindows: NonNullable<AutosaveDeps["otherLayoutWindows"]>, keptForOthers: Set<string>): Promise<void> {
  const { id: layoutId, windows } = JSON.parse(json) as Pick<LayoutInput, "id" | "windows">;
  const ids = windows.filter((w) => w.kind === "tape_matrix").map((w) => windowId(w.id));
  const migratable = ids.filter((id) => readLegacyTapeMatrixConfig(id) !== null);
  for (const id of ids) if (!migratable.includes(id)) discardLegacyTapeMatrixConfig(id);
  const unchecked = migratable.filter((id) => !keptForOthers.has(`${layoutId}:${id}`));
  if (unchecked.length === 0) return;
  let stillNeeded: Set<string>;
  try {
    const others = await otherLayoutWindows(layoutId);
    stillNeeded = new Set(others.filter((w) => w.kind === "tape_matrix" && !hasStoredTapeMatrixFields(w)).map((w) => w.id));
  } catch {
    return;
  }
  for (const id of unchecked) {
    if (stillNeeded.has(id)) keptForOthers.add(`${layoutId}:${id}`);
    else discardLegacyTapeMatrixConfig(id);
  }
}

export function retryFailedSaves() {
  active?.retry();
}

async function readWatchlists(signal?: AbortSignal): Promise<ServerCopy<WatchlistsBody>> {
  const { revision, ...value } = await withReadRetry((s) => fetchWatchlists(s), signal);
  return { value, revision };
}

export function commitWatchlist(c: Pick<ConditionalCommit<WatchlistsBody>, "next" | "still">): Promise<CommitOutcome> {
  if (!active) return Promise.reject(new Error("관심종목 저장이 시작되지 않았습니다"));
  return active.savers.watchlist.commitConditional({
    ...c,
    next: (latest, previous) => {
      const value = c.next(latest, previous);
      return value && { ...value, version: WATCHLISTS_VERSION };
    },
    read: () => readWatchlists(),
    accept: (saved) => useWatchlistStore.getState().load(saved.lists, saved.revision),
  });
}

const wireOf = (layout: EditableLayout): Omit<LayoutInput, "revision"> => ({
  id: layout.id,
  name: layout.name,
  sync: layout.sync,
  windows: layout.windows.map(toWireWindow),
  placement: layout.placement,
});

const exceedsServerFieldLimits = (l: Omit<LayoutInput, "revision">) =>
  l.windows.some((w) => w.kind === "chart" && exceedsLimit(w.chartSettings)) || exceedsLimit(l.placement);

export function startAutosave(deps: AutosaveDeps): Autosave {
  const tapeMatrixKeysKeptForOthers = new Set<string>();
  const setSave = usePersistStore.getState().setSave;
  const now = deps.now ?? Date.now;
  const unsaved =
    deps.unsaved ?? ((target: SaveTarget) => ({ write: (u) => writeUnsaved(target, u), clear: (upTo) => clearUnsaved(target, upTo) }));
  const draftStore = deps.layoutDraft ?? (deps.unsaved ? undefined : { write: writeLayoutDraft, clear: clearLayoutDraft });

  function createLayoutSession(initialLayout: EditableLayout, meta: LayoutMeta): LayoutSession {
    const path = layoutPath(initialLayout.id);
    let shown = initialLayout;
    let baseRevision = meta.baseRevision;
    let serverRevision = meta.serverRevision;
    let savedAt = meta.savedAt;
    let stopped = false;
    let inFlight: Promise<LayoutSaveResult> | null = null;
    let lastState: SaveState = { kind: "idle" };
    const receipt = deps.receipt.begin(() => shown, meta.serverCharts);

    const setLayoutSave = (state: SaveState) => {
      if (!owner.owned || stopped) return;
      lastState = state;
      setSave("layout", state);
      receipt.state(state);
    };

    const recordDraft = (layout: EditableLayout, dirty: boolean): boolean => {
      if (stopped || !owner.owned) return false;
      shown = layout;
      const wire = wireOf(layout);
      return draftStore === undefined || draftStore.write({
        layoutId: layout.id,
        baseRevision,
        body: JSON.stringify(wire),
        dirty,
        updatedAt: now(),
      });
    };

    const runSave = async (options?: { force?: boolean; allowClean?: boolean }): Promise<LayoutSaveResult> => {
      if (stopped || !owner.owned) return { kind: "noop" };
      const force = options?.force === true;
      const allowClean = options?.allowClean === true;
      const store = useLayoutStore.getState();
      const current = store.layout.id === shown.id ? store.layout : shown;
      const snapshotRevision = store.revision;
      shown = current;
      const wasFailed = usePersistStore.getState().saves.layout.kind === "failed";
      if (!allowClean && !store.dirty && !wasFailed) return { kind: "noop" };

      const wire = wireOf(current);
      if (exceedsServerFieldLimits(wire)) {
        setLayoutSave({ kind: "failed", reason: "too_large" });
        return { kind: "failed", reason: "too_large", message: LAYOUT_TOO_LARGE_MESSAGE };
      }

      const priorState: SaveState =
        lastState.kind === "failed" || lastState.kind === "saving"
          ? savedAt !== null
            ? { kind: "saved", at: savedAt }
            : { kind: "idle" }
          : lastState;
      setLayoutSave({ kind: "saving" });

      let latestRevision = Math.max(baseRevision, serverRevision);
      let previous: ReplacedLayout | null = null;
      if (deps.getLayout) {
        try {
          const latest = await deps.getLayout(current.id);
          if (stopped || !owner.owned) return { kind: "noop" };
          serverRevision = Math.max(serverRevision, latest.revision);
          if (!force && latest.revision > baseRevision) {
            setLayoutSave(priorState);
            return { kind: "conflict", server: latest };
          }
          latestRevision = Math.max(latestRevision, latest.revision);
          previous = { layout: latest, openedRevision: baseRevision };
        } catch (error) {
          if (stopped || !owner.owned) return { kind: "noop" };
          if (!(error instanceof ApiRequestError && error.code === "not_found")) {
            const message = error instanceof Error ? error.message : String(error);
            setLayoutSave({ kind: "failed", reason: "error", message });
            return { kind: "failed", reason: "error", message };
          }
        }
      }

      const nextRevision = Math.max(now(), latestRevision + 1);
      const json = JSON.stringify({ ...wire, revision: nextRevision });
      const charts = new Set(wire.windows.filter((w) => w.kind === "chart").map((w) => w.id));
      const sending = receipt.send(nextRevision, charts);

      try {
        const response = await deps.put(path, json, { keepalive: false });
        sending.saved();
        void discardMigratedTapeMatrixKeys(json, deps.otherLayoutWindows ?? (async () => []), tapeMatrixKeysKeptForOthers);
        if (stopped || !owner.owned) return { kind: "noop" };
        const responseLayout = isLayoutResponse(response) ? response : null;
        const confirmedRevision = responseLayout ? Math.max(nextRevision, responseLayout.revision) : nextRevision;
        baseRevision = confirmedRevision;
        serverRevision = Math.max(serverRevision, confirmedRevision);
        const at = now();
        savedAt = at;
        const returnedLayout: Layout = responseLayout ?? { ...wire, revision: confirmedRevision, updatedAt: Math.floor(at / 1000) };
        const latestStore = useLayoutStore.getState();
        if (latestStore.layout.id === current.id) {
          if (latestStore.revision === snapshotRevision) {
            draftStore?.clear(current.id);
            latestStore.markSaved(current);
          } else {
            latestStore.noteSavedBaseline(current);
            recordDraft(latestStore.layout, latestStore.dirty);
          }
        } else {
          draftStore?.clear(current.id);
        }
        setLayoutSave({ kind: "saved", at });
        return { kind: "saved", layout: returnedLayout, previous };
      } catch (error) {
        const isStale = error instanceof ApiRequestError && error.code === "stale_revision";
        sending.unsure(isStale);
        if (stopped || !owner.owned) return { kind: "noop" };
        if (isStale && !force && deps.getLayout) {
          try {
            const latest = await deps.getLayout(current.id);
            if (stopped || !owner.owned) return { kind: "noop" };
            serverRevision = Math.max(serverRevision, latest.revision);
            setLayoutSave(priorState);
            return { kind: "conflict", server: latest };
          } catch {
          }
        }
        if (error instanceof ApiRequestError && error.code === "payload_too_large") {
          setLayoutSave({ kind: "failed", reason: "too_large" });
          return { kind: "failed", reason: "too_large", message: LAYOUT_TOO_LARGE_MESSAGE };
        }
        const message = error instanceof Error ? error.message : String(error);
        setLayoutSave({ kind: "failed", reason: "error", message });
        return { kind: "failed", reason: "error", message };
      }
    };

    const saver: LayoutSaver = {
      recordDraft,
      save(options) {
        if (inFlight !== null) return inFlight;
        const task = runSave(options).finally(() => {
          if (inFlight === task) inFlight = null;
        });
        inFlight = task;
        return task;
      },
      discardDraft(savedLayout) {
        if (stopped || !owner.owned) return;
        draftStore?.clear(savedLayout.id);
        shown = savedLayout;
        const nextState: SaveState = savedAt !== null ? { kind: "saved", at: savedAt } : { kind: "idle" };
        lastState = nextState;
        setSave("layout", nextState);
        receipt.reconcile();
      },
      noteServerSaved(revision, savedAtMs, _serverCharts, advanceBase = true) {
        if (stopped || !owner.owned) return;
        serverRevision = Math.max(serverRevision, revision);
        if (advanceBase) baseRevision = Math.max(baseRevision, revision);
        if (savedAtMs !== null) savedAt = savedAtMs;
        if (!useLayoutStore.getState().dirty && savedAtMs !== null) {
          setLayoutSave({ kind: "saved", at: savedAtMs });
        }
      },
      baseRevision: () => baseRevision,
      savedAt: () => savedAt,
      async stop() {
        stopped = true;
        if (inFlight !== null) await inFlight.catch(() => {});
      },
    };

    const owner: LayoutSession = {
      get current() { return shown; },
      set current(next) { shown = next; },
      owned: true,
      receipt,
      saver,
    };
    return owner;
  }

  const initialMeta: LayoutMeta = deps.layoutMeta ?? {
    baseRevision: deps.revisions.layout,
    serverRevision: deps.revisions.layout,
    savedAt: null,
    serverCharts: deps.serverCharts,
  };
  let layoutSession = createLayoutSession(useLayoutStore.getState().layout, initialMeta);

  const ui = createSaver({
    debounceMs: DEBOUNCE_MS,
    read: () => {
      const { prefs, extra } = useUiStore.getState();
      return toUiState(prefs, extra);
    },
    tooLarge: (v) => exceedsLimit({ ...v, revision: Number.MAX_SAFE_INTEGER }),
    shrink: () => {
      const store = useUiStore.getState();
      if (store.prefs.recentSymbols.length === 0) return false;
      store.clearRecent();
      deps.toast(RECENT_CLEARED);
      return true;
    },
    path: () => UI_STATE_PATH,
    revision: deps.revisions.ui,
    send: deps.put,
    unsaved: unsaved("ui"),
    onState: (s) => setSave("ui", s),
    now,
  });

  const watchlist = createSaver<WatchlistsBody>({
    debounceMs: 0,
    read: () => ({ lists: [...useWatchlistStore.getState().lists], version: WATCHLISTS_VERSION }),
    tooLarge: (v) => exceedsLimit({ ...v, revision: Number.MAX_SAFE_INTEGER }, WATCHLISTS_LIMIT_BYTES),
    path: () => WATCHLISTS_PATH,
    revision: deps.revisions.watchlist,
    send: deps.put,
    unsaved: unsaved("watchlist"),
    onState: (s) => setSave("watchlist", s),
    now,
  });

  let watchlistRead = new AbortController();
  const refreshWatchlists = async () => {
    watchlistRead.abort();
    const { signal } = watchlistRead = new AbortController();
    try {
      await watchlist.refresh(() => readWatchlists(signal), ({ lists }) => useWatchlistStore.getState().load(lists));
    } catch (error) {
      if (!signal.aborted) console.warn("관심종목을 다시 읽지 못했습니다", error);
    }
  };

  const unsubscribe = [
    useLayoutStore.subscribe((s, prev) => {
      if (s.layout.id !== layoutSession.current.id) return;
      layoutSession.current = s.layout;
      if (s.revision !== prev.revision) layoutSession.saver.recordDraft(s.layout, s.dirty);
    }),
    useUiStore.subscribe((s, prev) => s.revision !== prev.revision && ui.changed()),
    useWatchlistStore.subscribe((s, prev) => s.revision !== prev.revision && s.revision !== s.loadedRevision && watchlist.changed()),
  ];
  const savers = { get layout() { return layoutSession.saver; }, ui, watchlist };
  const autosave: Autosave = {
    savers,
    replaceLayout(layout, meta) {
      layoutSession.owned = false;
      void layoutSession.saver.stop();
      layoutSession = createLayoutSession(layout, meta);
      setSave("layout", { kind: "idle" });
    },
    retry: () => {
      ui.retry();
      watchlist.retry();
    },
    flush: () => {
      ui.flush();
      watchlist.flush();
    },
    refreshWatchlists,
    stop: () => {
      unsubscribe.forEach((u) => u());
      watchlistRead.abort();
      layoutSession.owned = false;
      layoutSession.receipt.end();
      void layoutSession.saver.stop();
      void ui.stop();
      void watchlist.stop();
      if (active === autosave) active = null;
    },
  };
  active = autosave;
  return autosave;
}

export function layoutAutosave(): Autosave {
  if (!active) throw new Error("레이아웃 저장이 시작되지 않았습니다");
  return active;
}
