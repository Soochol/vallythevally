import { create } from "zustand";
import type { KstDate } from "../../api/generated/KstDate";
import type { PatternMatchItem } from "../../api/generated/PatternMatchItem";
import type { SavedPatternBookmark } from "../../api/generated/SavedPatternBookmark";
import type { SavedPatternRef } from "../../api/generated/SavedPatternRef";
import type { SavedPatternSnapshotItem } from "../../api/generated/SavedPatternSnapshotItem";
import type { SimilarPattern } from "../../api/generated/SimilarPattern";
import type { SimilarPatternInput } from "../../api/generated/SimilarPatternInput";
import type { SimilarPatternSummary } from "../../api/generated/SimilarPatternSummary";
import { ApiRequestError } from "../../api/http";
import {
  deleteSimilarPattern,
  fetchSimilarPattern,
  fetchSimilarPatterns,
  saveSimilarPattern,
} from "../../api/similarPatterns";
import { isPublicMode } from "../../public-mode/serverMode";
import { useAccountStore } from "../../stores/account";
import { useSelectionStore, type ToastUndo } from "../../stores/selection";
import type { SearchSession } from "../../stores/similar";
import { caseKeyOf, lastBarLabelOf, suggestedTagsOf, toMiniBars, type CaseKey } from "./explain";

export const LOCAL_LIBRARY_KEY = "vally:similar:localLibrary:v1";
const LAST_OPENED_KEY = "vally:similar:lastOpened:v1";
export const MAX_PATTERN_NAME = 40;
export const MAX_PATTERN_MEMO = 300;
export const MAX_PATTERN_TAGS = 8;
export const MAX_TAG_LENGTH = 16;
const MAX_SNAPSHOT_ITEMS = 30;
const DELETE_UNDO_MS = 5000;

export type PatternStorageSource = "account" | "local";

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidLocalPattern(value: unknown): value is SimilarPattern {
  if (!isRecord(value)) return false;
  if (typeof value.id !== "string" || value.id.length === 0) return false;
  if (typeof value.name !== "string" || value.name.length === 0) return false;
  if (typeof value.memo !== "string") return false;
  if (!Array.isArray(value.tags)) return false;
  if (!isRecord(value.ref) || !Array.isArray(value.ref.features)) return false;
  if (!isRecord(value.filters)) return false;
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
    return parsed.filter(isValidLocalPattern);
  } catch {
    return [];
  }
}

export function writeLocalPatterns(patterns: readonly SimilarPattern[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_LIBRARY_KEY, JSON.stringify(patterns));
  } catch {
    return;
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
    const cleaned = raw.trim().slice(0, MAX_TAG_LENGTH);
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

function matchToSnapshotItem(match: PatternMatchItem, session: SearchSession): SavedPatternSnapshotItem {
  const key = caseKeyOf(match.code, match.end);
  const extra = session.extraMeta[key];
  const miniBars =
    match.bars.length > 0
      ? toMiniBars(match.bars, match.coreStartIndex)
      : extra?.miniBars
        ? [...extra.miniBars]
        : [];
  const lastBarLabel =
    match.bars.length > 0 ? lastBarLabelOf(match.bars) : (extra?.lastBarLabel ?? null);
  return {
    code: match.code,
    name: match.name,
    start: match.start,
    end: match.end,
    score: match.score,
    components: match.components,
    dtwShift: match.dtwShift,
    dirMismatches: match.dirMismatches,
    frame: match.frame,
    coreStartIndex: match.coreStartIndex,
    lastBarLabel,
    miniBars,
  };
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
  for (const key of session.bookmarks) {
    const match = byKey.get(key);
    const [code, end] = key.split("@") as [string, KstDate];
    if (!code || !end) continue;
    bookmarks.push({ code, end, score: match ? match.score : 0 });
  }

  const snapshot: SavedPatternSnapshotItem[] = [];
  const included = new Set<CaseKey>();
  for (const m of session.matches) {
    if (snapshot.length >= MAX_SNAPSHOT_ITEMS) break;
    const key = caseKeyOf(m.code, m.end);
    included.add(key);
    snapshot.push(matchToSnapshotItem(m, session));
  }
  for (const m of session.savedExtras) {
    if (snapshot.length >= MAX_SNAPSHOT_ITEMS) break;
    const key = caseKeyOf(m.code, m.end);
    if (included.has(key)) continue;
    included.add(key);
    snapshot.push(matchToSnapshotItem(m, session));
  }

  return {
    id: opts.id,
    name: opts.name.trim().slice(0, MAX_PATTERN_NAME),
    memo: opts.memo.trim().slice(0, MAX_PATTERN_MEMO),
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
  loading: false,
  loaded: false,
  migrating: false,
  error: null,

  refresh: async () => {
    const localEntries = localToEntries(readLocalPatterns());
    set({ localItems: localEntries, loading: true, error: null });
    if (!canSyncSimilarAccount()) {
      set({ accountItems: [], loading: false, loaded: true });
      return;
    }
    try {
      const summaries = await fetchSimilarPatterns();
      const prevFullById = new Map<string, SimilarPattern>();
      for (const item of get().accountItems) {
        if (item.full) prevFullById.set(item.id, item.full);
      }
      const accountItems: LibraryPatternEntry[] = summaries.map((summary) => {
        const cached = prevFullById.get(summary.id);
        const full = cached && cached.revision === summary.revision ? cached : null;
        return { id: summary.id, source: "account", summary, full };
      });
      set({ accountItems, loading: false, loaded: true, error: null });
    } catch (err) {
      if (err instanceof ApiRequestError && (err.code === "signed_out" || err.code === "forbidden")) {
        set({ accountItems: [], loading: false, loaded: true, error: null });
        return;
      }
      const msg = err instanceof Error ? err.message : "저장된 패턴을 불러오지 못했습니다";
      set({ loading: false, loaded: true, error: msg });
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
    const full = await fetchSimilarPattern(id);
    set((s) => ({
      accountItems: s.accountItems.map((item) =>
        item.id === id ? { ...item, summary: similarPatternToSummary(full), full } : item,
      ),
    }));
    get().touchOpened(id);
    return full;
  },

  saveFromSession: async (session, opts) => {
    const trimmedName = opts.name.trim().slice(0, MAX_PATTERN_NAME);
    if (!trimmedName) {
      throw new Error("패턴 이름을 입력해 주세요");
    }
    const isOverwriteSameTarget =
      opts.mode === "overwrite" && Boolean(opts.existingId) && opts.existingSource === opts.target;
    const id = isOverwriteSameTarget && opts.existingId ? opts.existingId : generatePatternId();

    if (opts.target === "local") {
      const existing = readLocalPatterns();
      const prior = existing.find((p) => p.id === id);
      const input = buildSimilarPatternInput(session, {
        id,
        name: trimmedName,
        memo: opts.memo,
        tags: opts.tags,
        revision: prior ? prior.revision + 1 : 1,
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
    const revision = isOverwriteSameTarget && priorAccount ? priorAccount.summary.revision : 0;
    const input = buildSimilarPatternInput(session, {
      id,
      name: trimmedName,
      memo: opts.memo,
      tags: opts.tags,
      revision,
    });
    const saved = await saveSimilarPattern(input);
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
    const state = get();
    const list = source === "account" ? state.accountItems : state.localItems;
    const entry = list.find((item) => item.id === id);
    if (!entry) return false;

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
    } else {
      set((s) => ({ accountItems: s.accountItems.filter((item) => item.id !== id) }));
      try {
        await deleteSimilarPattern(id);
      } catch (err) {
        set((s) => ({
          accountItems: [entry, ...s.accountItems.filter((item) => item.id !== id)],
        }));
        const msg = err instanceof Error ? err.message : "패턴을 삭제하지 못했습니다";
        useSelectionStore.getState().showToast(msg, { tone: "error" });
        return false;
      }
    }

    if (backup) {
      const captured = backup;
      let restored = false;
      let expired = false;
      const listeners = new Set<() => void>();
      const notify = () => {
        for (const listener of listeners) listener();
      };
      const timer = setTimeout(() => {
        expired = true;
        notify();
      }, DELETE_UNDO_MS);

      const undo: ToastUndo = {
        available: () => !restored && !expired,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        run: () => {
          if (restored || expired) return;
          restored = true;
          clearTimeout(timer);
          notify();
          if (source === "local") {
            const nextDocs = [captured, ...readLocalPatterns().filter((d) => d.id !== captured.id)];
            writeLocalPatterns(nextDocs);
            set({ localItems: localToEntries(nextDocs) });
            return;
          }
          const restoreInput: SimilarPatternInput = {
            id: captured.id,
            name: captured.name,
            memo: captured.memo,
            tags: captured.tags,
            ref: captured.ref,
            filters: captured.filters,
            bookmarks: captured.bookmarks,
            snapshot: captured.snapshot,
            savedLastDay: captured.savedLastDay,
            revision: 0,
          };
          void saveSimilarPattern(restoreInput)
            .then((saved) => {
              const restoredEntry: LibraryPatternEntry = {
                id: saved.id,
                source: "account",
                summary: similarPatternToSummary(saved),
                full: saved,
              };
              set((s) => ({
                accountItems: [restoredEntry, ...s.accountItems.filter((item) => item.id !== saved.id)],
              }));
            })
            .catch(() => {
              useSelectionStore.getState().showToast("패턴을 되돌리지 못했습니다", { tone: "error" });
            });
        },
      };

      useSelectionStore.getState().showToast(`‘${entry.summary.name}’ 삭제했어요`, { undo });
    } else {
      useSelectionStore.getState().showToast(`‘${entry.summary.name}’ 삭제했어요`);
    }

    return true;
  },

  migrateLocalToAccount: async () => {
    if (!canSyncSimilarAccount()) return { migrated: 0, failed: 0 };
    const locals = readLocalPatterns();
    if (locals.length === 0) return { migrated: 0, failed: 0 };

    set({ migrating: true });
    let migrated = 0;
    let failed = 0;
    const remaining: SimilarPattern[] = [];
    const existingIds = new Set(get().accountItems.map((item) => item.id));

    for (const doc of locals) {
      const targetId = existingIds.has(doc.id) ? generatePatternId() : doc.id;
      const input: SimilarPatternInput = {
        id: targetId,
        name: doc.name,
        memo: doc.memo,
        tags: doc.tags,
        ref: doc.ref,
        filters: doc.filters,
        bookmarks: doc.bookmarks,
        snapshot: doc.snapshot,
        savedLastDay: doc.savedLastDay,
        revision: 0,
      };
      try {
        await saveSimilarPattern(input);
        existingIds.add(targetId);
        migrated += 1;
      } catch {
        remaining.push(doc);
        failed += 1;
      }
    }

    writeLocalPatterns(remaining);
    set({ localItems: localToEntries(remaining), migrating: false });
    await get().refresh();
    return { migrated, failed };
  },
}));
