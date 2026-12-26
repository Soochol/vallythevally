import { create } from "zustand";
import type { KstDate } from "../../api/generated/KstDate";
import type { PatternMatchItem } from "../../api/generated/PatternMatchItem";
import type { SavedPatternBookmark } from "../../api/generated/SavedPatternBookmark";
import type { SavedPatternRef } from "../../api/generated/SavedPatternRef";
import type { SimilarPattern } from "../../api/generated/SimilarPattern";
import type { SimilarPatternInput } from "../../api/generated/SimilarPatternInput";
import type { SimilarPatternSummary } from "../../api/generated/SimilarPatternSummary";
import { ApiRequestError } from "../../api/http";
import { withReadRetry } from "../../api/retry";
import {
  deleteSimilarPattern,
  fetchSimilarPattern,
  fetchSimilarPatterns,
  saveSimilarPattern,
} from "../../api/similarPatterns";
import { isPublicMode } from "../../api/serverMode";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore, type ToastUndo } from "../../stores/selection";
import { serverNow, useServerClock } from "../../api/serverClock";
import { buildSavedSnapshotFromSession, useSimilarStore, type SearchSession } from "../../stores/similar";
import { caseKeyOf, suggestedTagsOf, type CaseKey } from "../../stores/similarExplain";
import { isSimilarWindowFilters, readSimilarWindowFilters } from "../../layout/windows/similarShape";

export { buildSavedSnapshotFromSession };

export const LOCAL_LIBRARY_KEY = "vally:similar:localLibrary:v1";
const LAST_OPENED_KEY = "vally:similar:lastOpened:v1";
export const MAX_PATTERN_NAME = 40;
export const MAX_PATTERN_MEMO = 300;
export const MAX_PATTERN_TAGS = 8;
export const MAX_TAG_LENGTH = 16;
export const MAX_PATTERN_BOOKMARKS = 30;
export const MAX_LOCAL_PATTERNS = 200;
const MAX_SNAPSHOT_ITEMS = 30;
const DELETE_UNDO_MS = 5000;

export type PatternStorageSource = "account" | "local";

type DeleteOutcome =
  | { readonly kind: "deleted"; readonly deletedAtMs: number }
  | { readonly kind: "failed"; readonly message: string };

type UndoPhase = "armed" | "undone" | "cancelled";

interface DeleteUndoHandle {
  isUndone(): boolean;
  cancel(): void;
}

function armDeleteUndoToast(patternName: string, onUndo: () => void): DeleteUndoHandle {
  const state: { phase: UndoPhase } = { phase: "armed" };
  const timer = setTimeout(() => {
    if (state.phase === "armed") {
      state.phase = "cancelled";
    }
  }, DELETE_UNDO_MS);

  const undo: ToastUndo = {
    available: () => state.phase === "armed",
    run: () => {
      if (state.phase !== "armed") return;
      state.phase = "undone";
      clearTimeout(timer);
      onUndo();
    },
  };

  useSelectionStore.getState().showToast(`‘${patternName}’ 삭제했어요`, { undo });
  const toastId = useSelectionStore.getState().toast?.id;

  return {
    isUndone: () => state.phase === "undone",
    cancel: () => {
      if (state.phase === "armed") {
        state.phase = "cancelled";
        clearTimeout(timer);
      }
      if (toastId !== undefined) {
        useSelectionStore.getState().clearToast(toastId);
      }
    },
  };
}

async function restoreAccountPattern(captured: SimilarPattern, deletedAtMs: number): Promise<SimilarPattern> {
  const makeRestoreInput = (rev: number): SimilarPatternInput => ({
    id: captured.id,
    name: captured.name,
    memo: captured.memo,
    tags: captured.tags,
    ref: captured.ref,
    filters: captured.filters,
    bookmarks: captured.bookmarks,
    snapshot: captured.snapshot,
    savedLastDay: captured.savedLastDay,
    revision: rev,
  });
  const initialRev = Math.max(nextPatternRevision(captured.revision), deletedAtMs + 1000);
  try {
    return await saveSimilarPattern(makeRestoreInput(initialRev));
  } catch (err) {
    if (err instanceof ApiRequestError && err.code === "stale_revision") {
      const serverRev = parseStaleRevisionFromMessage(err.message);
      const retryRev = Math.max(
        initialRev + 1000,
        serverRev !== null ? serverRev + 1 : nextPatternRevision(initialRev),
      );
      return await saveSimilarPattern(makeRestoreInput(retryRev));
    }
    throw err;
  }
}

export interface LibraryPatternEntry {
  readonly id: string;
  readonly source: PatternStorageSource;
  readonly summary: SimilarPatternSummary;
  readonly full: SimilarPattern | null;
}

export function canSyncSimilarAccount(): boolean {
  if (!isPublicMode()) return true;
  return useAccountStore.getState().status?.state === "signed_in";
}

export function nextPatternRevision(stored: number): number {
  const clockMs = Math.floor(serverNow(useServerClock.getState().serverTimeOrigin));
  return Math.max(stored + 1, clockMs + 1, Date.now() + 1);
}

export function trimClamped(raw: string, maxLen: number): string {
  const sanitized = raw.replace(/\0/g, "").trim();
  return Array.from(sanitized).slice(0, maxLen).join("").trim();
}

function parseStaleRevisionFromMessage(message: string): number | null {
  const match = /revision\s+(\d+)/.exec(message);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

let refreshSeq = 0;
let libraryMutationSeq = 0;
let refreshController: AbortController | null = null;
const MIGRATE_CONCURRENCY = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function upgradeLocalPattern(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const filters = readSimilarWindowFilters(value.filters);
  return filters ? { ...value, filters } : value;
}

function isValidLocalPattern(value: unknown): value is SimilarPattern {
  if (!isRecord(value)) return false;
  if (typeof value.id !== "string" || value.id.length === 0) return false;
  if (typeof value.name !== "string" || value.name.trim().length === 0) return false;
  if (typeof value.memo !== "string") return false;
  if (!Array.isArray(value.tags) || !value.tags.every((t) => typeof t === "string")) return false;
  if (typeof value.revision !== "number" || !Number.isFinite(value.revision)) return false;
  if (typeof value.updatedAt !== "number" || !Number.isFinite(value.updatedAt)) return false;
  if (!isRecord(value.ref)) return false;
  const ref = value.ref;
  if (
    typeof ref.barCount !== "number" ||
    !Number.isInteger(ref.barCount) ||
    ref.barCount < 3 ||
    ref.barCount > 15
  ) {
    return false;
  }
  if (!Array.isArray(ref.features) || ref.features.length !== ref.barCount) return false;
  if (!Array.isArray(ref.bars)) return false;
  if (typeof ref.coreStartIndex !== "number" || !Number.isFinite(ref.coreStartIndex)) return false;
  if (!isRecord(ref.frame)) return false;
  if (
    typeof ref.frame.alignment !== "string" ||
    typeof ref.frame.slope20 !== "string" ||
    typeof ref.frame.slope60 !== "string" ||
    typeof ref.frame.position !== "string"
  ) {
    return false;
  }
  if (!isSimilarWindowFilters(value.filters)) return false;
  if (!Array.isArray(value.bookmarks) || !Array.isArray(value.snapshot)) return false;
  return true;
}

export function readLocalPatterns(): SimilarPattern[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_LIBRARY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(upgradeLocalPattern).filter(isValidLocalPattern);
  } catch {
    return [];
  }
}

export function writeLocalPatterns(patterns: readonly SimilarPattern[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_LIBRARY_KEY, JSON.stringify(patterns));
  } catch {
    throw new Error("브라우저 저장 공간이 부족해 패턴을 저장하지 못했습니다");
  }
}

function readLastOpened(): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(LAST_OPENED_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeLastOpened(map: Record<string, number>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAST_OPENED_KEY, JSON.stringify(map));
  } catch {
    return;
  }
}

export function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const cleaned = trimClamped(raw, MAX_TAG_LENGTH);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= MAX_PATTERN_TAGS) break;
  }
  return out;
}

export function suggestTagsForSession(session: SearchSession): string[] {
  const base = suggestedTagsOf(session.reference);
  const extra = session.filters.dtw ? ["속도 유연"] : [];
  return normalizeTags([...base, ...extra]).slice(0, 5);
}

export function buildSimilarPatternInput(
  session: SearchSession,
  opts: {
    id: string;
    name: string;
    memo: string;
    tags: readonly string[];
    revision: number;
  },
): SimilarPatternInput {
  const ref: SavedPatternRef = {
    code: session.reference.code,
    name: session.reference.name,
    start: session.reference.start,
    end: session.reference.end,
    market: session.market,
    barCount: session.reference.barCount,
    features: session.reference.features,
    frame: session.reference.frame,
    bars: session.reference.bars,
    coreStartIndex: session.reference.coreStartIndex,
  };

  const byKey = new Map<CaseKey, PatternMatchItem>();
  for (const m of session.matches) byKey.set(caseKeyOf(m.code, m.end), m);
  for (const m of session.savedExtras) {
    const key = caseKeyOf(m.code, m.end);
    if (!byKey.has(key)) byKey.set(key, m);
  }

  const bookmarks: SavedPatternBookmark[] = [];
  const seenBookmarks = new Set<CaseKey>();
  for (const key of session.bookmarks) {
    if (bookmarks.length >= MAX_PATTERN_BOOKMARKS) break;
    if (seenBookmarks.has(key)) continue;
    const match = byKey.get(key);
    const [code, end] = key.split("@") as [string, KstDate];
    if (!code || !end) continue;
    seenBookmarks.add(key);
    bookmarks.push({ code, end, score: match ? match.score : 0 });
  }

  const snapshot = buildSavedSnapshotFromSession(session);

  return {
    id: opts.id,
    name: trimClamped(opts.name, MAX_PATTERN_NAME),
    memo: trimClamped(opts.memo, MAX_PATTERN_MEMO),
    tags: normalizeTags(opts.tags),
    ref,
    filters: session.filters,
    bookmarks,
    snapshot,
    savedLastDay: session.lastDay,
    revision: opts.revision,
  };
}

export function similarPatternToSummary(doc: SimilarPattern): SimilarPatternSummary {
  return {
    id: doc.id,
    name: doc.name,
    memo: doc.memo,
    tags: doc.tags,
    code: doc.ref.code,
    stockName: doc.ref.name,
    start: doc.ref.start,
    end: doc.ref.end,
    barCount: doc.ref.barCount,
    frame: doc.ref.frame,
    bars: doc.ref.bars,
    coreStartIndex: doc.ref.coreStartIndex,
    filters: doc.filters,
    bookmarkCount: doc.bookmarks.length,
    snapshotCount: doc.snapshot.length,
    savedLastDay: doc.savedLastDay,
    revision: doc.revision,
    updatedAt: doc.updatedAt,
  };
}

export function sortLibraryEntries(
  entries: readonly LibraryPatternEntry[],
  lastOpened: Readonly<Record<string, number>>,
): LibraryPatternEntry[] {
  return [...entries].sort((a, b) => {
    const openDiff = (lastOpened[b.id] ?? 0) - (lastOpened[a.id] ?? 0);
    if (openDiff !== 0) return openDiff;
    return b.summary.updatedAt - a.summary.updatedAt;
  });
}

function generatePatternId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `pat-${Date.now().toString(36)}-${rand}`;
}

function localToEntries(docs: readonly SimilarPattern[]): LibraryPatternEntry[] {
  return docs.map((doc) => ({
    id: doc.id,
    source: "local",
    summary: similarPatternToSummary(doc),
    full: doc,
  }));
}

interface SaveFromSessionOptions {
  readonly mode: "new" | "overwrite";
  readonly existingId?: string | null;
  readonly existingSource?: PatternStorageSource;
  readonly name: string;
  readonly memo: string;
  readonly tags: readonly string[];
  readonly target: PatternStorageSource;
}

interface SimilarLibraryState {
  accountItems: readonly LibraryPatternEntry[];
  localItems: readonly LibraryPatternEntry[];
  lastOpened: Record<string, number>;
  deletingKeys: readonly string[];
  loading: boolean;
  loaded: boolean;
  migrating: boolean;
  error: string | null;
  refresh(): Promise<void>;
  touchOpened(id: string): void;
  loadFull(id: string, source: PatternStorageSource): Promise<SimilarPattern | null>;
  saveFromSession(session: SearchSession, opts: SaveFromSessionOptions): Promise<SimilarPattern>;
  deleteWithUndo(id: string, source: PatternStorageSource): Promise<boolean>;
  migrateLocalToAccount(): Promise<{ readonly migrated: number; readonly failed: number }>;
}

export const useSimilarLibraryStore = create<SimilarLibraryState>((set, get) => ({
  accountItems: [],
  localItems: localToEntries(readLocalPatterns()),
  lastOpened: readLastOpened(),
  deletingKeys: [],
  loading: false,
  loaded: false,
  migrating: false,
  error: null,

  refresh: async () => {
    const seq = ++refreshSeq;
    const mutationAtStart = libraryMutationSeq;
    refreshController?.abort();
    const controller = new AbortController();
    refreshController = controller;
    const localEntries = localToEntries(readLocalPatterns());
    set({ localItems: localEntries, loading: true, error: null });
    if (!canSyncSimilarAccount()) {
      if (seq === refreshSeq) {
        set({ accountItems: [], loading: false, loaded: true });
      }
      return;
    }
    try {
      const summaries = await withReadRetry((s) => fetchSimilarPatterns(s), controller.signal);
      if (controller.signal.aborted || seq !== refreshSeq || mutationAtStart !== libraryMutationSeq) {
        if (seq === refreshSeq) set({ loading: false });
        return;
      }
      const prevFullById = new Map<string, SimilarPattern>();
      for (const item of get().accountItems) {
        if (item.full) prevFullById.set(item.id, item.full);
      }
      const deleting = get().deletingKeys;
      const accountItems = summaries.filter(({ id }) => !deleting.includes(`account:${id}`)).map((summary): LibraryPatternEntry => {
        const cached = prevFullById.get(summary.id);
        const full = cached && cached.revision === summary.revision ? cached : null;
        return { id: summary.id, source: "account", summary, full };
      });
      set({ accountItems, loading: false, loaded: true, error: null });
    } catch (err) {
      if (controller.signal.aborted || seq !== refreshSeq) return;
      if (err instanceof ApiRequestError && (err.code === "signed_out" || err.code === "forbidden")) {
        set({ accountItems: [], loading: false, loaded: true, error: null });
        return;
      }
      const msg = err instanceof Error ? err.message : "저장된 패턴을 불러오지 못했습니다";
      set({ loading: false, loaded: true, error: msg });
    } finally {
      if (refreshController === controller) refreshController = null;
    }
  },

  touchOpened: (id) => {
    set((s) => {
      const next = { ...s.lastOpened, [id]: Date.now() };
      writeLastOpened(next);
      return { lastOpened: next };
    });
  },

  loadFull: async (id, source) => {
    const state = get();
    if (source === "local") {
      const found = state.localItems.find((item) => item.id === id)?.full ?? null;
      if (found) get().touchOpened(id);
      return found;
    }
    const existing = state.accountItems.find((item) => item.id === id);
    if (existing?.full) {
      get().touchOpened(id);
      return existing.full;
    }
    const full = await withReadRetry((s) => fetchSimilarPattern(id, s));
    set((s) => ({
      accountItems: s.accountItems.map((item) =>
        item.id === id ? { ...item, summary: similarPatternToSummary(full), full } : item,
      ),
    }));
    get().touchOpened(id);
    return full;
  },

  saveFromSession: async (session, opts) => {
    const trimmedName = trimClamped(opts.name, MAX_PATTERN_NAME);
    if (!trimmedName) {
      throw new Error("패턴 이름을 입력해 주세요");
    }
    const isOverwriteSameTarget =
      opts.mode === "overwrite" && Boolean(opts.existingId) && opts.existingSource === opts.target;
    const id = isOverwriteSameTarget && opts.existingId ? opts.existingId : generatePatternId();

    if (opts.target === "local") {
      const existing = readLocalPatterns();
      const prior = existing.find((p) => p.id === id);
      if (!prior && existing.length >= MAX_LOCAL_PATTERNS) {
        throw new Error(`이 브라우저에는 패턴을 최대 ${MAX_LOCAL_PATTERNS}개까지 저장할 수 있어요`);
      }
      const input = buildSimilarPatternInput(session, {
        id,
        name: trimmedName,
        memo: opts.memo,
        tags: opts.tags,
        revision: nextPatternRevision(prior?.revision ?? 0),
      });
      const saved: SimilarPattern = {
        ...input,
        updatedAt: Math.floor(Date.now() / 1000),
      };
      const nextDocs = [saved, ...existing.filter((p) => p.id !== id)];
      writeLocalPatterns(nextDocs);
      set({ localItems: localToEntries(nextDocs) });
      get().touchOpened(saved.id);
      return saved;
    }

    const priorAccount = get().accountItems.find((item) => item.id === id);
    const revision = nextPatternRevision(isOverwriteSameTarget && priorAccount ? priorAccount.summary.revision : 0);
    const input = buildSimilarPatternInput(session, {
      id,
      name: trimmedName,
      memo: opts.memo,
      tags: opts.tags,
      revision,
    });
    let saved: SimilarPattern;
    try {
      saved = await saveSimilarPattern(input);
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "stale_revision") {
        void get().refresh();
      }
      throw err;
    }
    libraryMutationSeq += 1;
    const entry: LibraryPatternEntry = {
      id: saved.id,
      source: "account",
      summary: similarPatternToSummary(saved),
      full: saved,
    };
    set((s) => ({
      accountItems: [entry, ...s.accountItems.filter((item) => item.id !== saved.id)],
    }));
    get().touchOpened(saved.id);
    return saved;
  },

  deleteWithUndo: async (id, source) => {
    const deleteKey = `${source}:${id}`;
    if (get().deletingKeys.includes(deleteKey)) return false;

    const list = source === "account" ? get().accountItems : get().localItems;
    const entry = list.find((item) => item.id === id);
    if (!entry) return false;

    set((s) => ({ deletingKeys: [...s.deletingKeys, deleteKey] }));
    try {
      let backup = entry.full;
      if (!backup && source === "account") {
        try {
          backup = await fetchSimilarPattern(id);
        } catch {
          backup = null;
        }
      }

      if (source === "local") {
        const nextDocs = readLocalPatterns().filter((doc) => doc.id !== id);
        writeLocalPatterns(nextDocs);
        set({ localItems: localToEntries(nextDocs) });
        useSimilarStore.getState().detachDeletedLibraryPattern(id);

        if (backup) {
          const captured = backup;
          armDeleteUndoToast(entry.summary.name, () => {
            try {
              const restoredDocs = [captured, ...readLocalPatterns().filter((d) => d.id !== captured.id)];
              writeLocalPatterns(restoredDocs);
              set({ localItems: localToEntries(restoredDocs) });
            } catch {
              useSelectionStore.getState().showToast("패턴을 되돌리지 못했습니다", { tone: "error" });
            }
          });
        } else {
          useSelectionStore.getState().showToast(`‘${entry.summary.name}’ 삭제했어요`);
        }

        return true;
      }

      libraryMutationSeq += 1;
      set((s) => ({ accountItems: s.accountItems.filter((item) => item.id !== id) }));

      const deleteOutcome: Promise<DeleteOutcome> = deleteSimilarPattern(id).then(
        (): DeleteOutcome => {
          libraryMutationSeq += 1;
          return { kind: "deleted", deletedAtMs: Date.now() };
        },
        (err: unknown): DeleteOutcome => {
          libraryMutationSeq += 1;
          set((s) => ({
            accountItems: [entry, ...s.accountItems.filter((item) => item.id !== id)],
          }));
          const message = err instanceof Error ? err.message : "패턴을 삭제하지 못했습니다";
          return { kind: "failed", message };
        },
      );

      const undoHandle = backup
        ? armDeleteUndoToast(entry.summary.name, () => {
            const captured = backup;
            const restoreAfterDelete = async () => {
              const outcome = await deleteOutcome;
              if (outcome.kind === "failed") return;
              const saved = await restoreAccountPattern(captured, outcome.deletedAtMs);
              libraryMutationSeq += 1;
              const restoredEntry: LibraryPatternEntry = {
                id: saved.id,
                source: "account",
                summary: similarPatternToSummary(saved),
                full: saved,
              };
              set((s) => ({
                accountItems: [restoredEntry, ...s.accountItems.filter((item) => item.id !== saved.id)],
              }));
            };
            void restoreAfterDelete().catch(() => {
              useSimilarStore.getState().detachDeletedLibraryPattern(id);
              useSelectionStore.getState().showToast("패턴을 되돌리지 못했습니다", { tone: "error" });
            });
          })
        : null;

      const outcome = await deleteOutcome;
      if (outcome.kind === "failed") {
        undoHandle?.cancel();
        if (!undoHandle?.isUndone()) {
          useSelectionStore.getState().showToast(outcome.message, { tone: "error" });
        }
        return false;
      }

      if (!undoHandle?.isUndone()) {
        useSimilarStore.getState().detachDeletedLibraryPattern(id);
      }
      if (!undoHandle) {
        useSelectionStore.getState().showToast(`‘${entry.summary.name}’ 삭제했어요`);
      }

      return true;
    } finally {
      set((s) => ({ deletingKeys: s.deletingKeys.filter((k) => k !== deleteKey) }));
    }
  },

  migrateLocalToAccount: async () => {
    if (!canSyncSimilarAccount() || get().migrating) return { migrated: 0, failed: 0 };
    const locals = readLocalPatterns();
    if (locals.length === 0) return { migrated: 0, failed: 0 };

    set({ migrating: true });
    let migrated = 0;
    let failed = 0;
    const migratedIds = new Set<string>();
    const claimedIds = new Set(get().accountItems.map((item) => item.id));
    let cursor = 0;

    const uploadOne = async (doc: SimilarPattern) => {
      const targetId = claimedIds.has(doc.id) ? generatePatternId() : doc.id;
      claimedIds.add(targetId);
      const makeInput = (id: string, rev: number): SimilarPatternInput => ({
        id,
        name: trimClamped(doc.name, MAX_PATTERN_NAME),
        memo: trimClamped(doc.memo, MAX_PATTERN_MEMO),
        tags: normalizeTags(doc.tags),
        ref: doc.ref,
        filters: doc.filters,
        bookmarks: doc.bookmarks.slice(0, MAX_PATTERN_BOOKMARKS),
        snapshot: doc.snapshot.slice(0, MAX_SNAPSHOT_ITEMS),
        savedLastDay: doc.savedLastDay,
        revision: rev,
      });
      try {
        await saveSimilarPattern(makeInput(targetId, nextPatternRevision(0)));
        libraryMutationSeq += 1;
        migratedIds.add(doc.id);
        migrated += 1;
      } catch (err) {
        if (err instanceof ApiRequestError && err.code === "stale_revision") {
          const freshId = generatePatternId();
          claimedIds.add(freshId);
          try {
            await saveSimilarPattern(makeInput(freshId, nextPatternRevision(0)));
            libraryMutationSeq += 1;
            migratedIds.add(doc.id);
            migrated += 1;
            return;
          } catch {
            failed += 1;
            return;
          }
        }
        failed += 1;
      }
    };

    try {
      const workerCount = Math.min(MIGRATE_CONCURRENCY, locals.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (cursor < locals.length) {
            const idx = cursor;
            cursor += 1;
            const doc = locals[idx];
            if (doc) await uploadOne(doc);
          }
        }),
      );

      const latestLocals = readLocalPatterns().filter((doc) => !migratedIds.has(doc.id));
      try {
        writeLocalPatterns(latestLocals);
        set({ localItems: localToEntries(latestLocals) });
      } catch {
        set({ localItems: localToEntries(readLocalPatterns()) });
        useSelectionStore.getState().showToast(
          "계정으로 옮겼지만 브라우저 임시 목록을 비우지 못했습니다",
          { tone: "warning" },
        );
      }
      await get().refresh();
      return { migrated, failed };
    } finally {
      set({ migrating: false });
    }
  },
}));

let openLibraries = 0;

function rereadLibraryOnReturn(): void {
  if (document.visibilityState === "visible") void useSimilarLibraryStore.getState().refresh();
}

export function followLibraryWhileOpen(): () => void {
  if (openLibraries === 0) document.addEventListener("visibilitychange", rereadLibraryOnReturn);
  openLibraries += 1;
  return () => {
    openLibraries -= 1;
    if (openLibraries === 0) document.removeEventListener("visibilitychange", rereadLibraryOnReturn);
  };
}
