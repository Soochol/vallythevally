import type { PatternMatchItem } from "../api/generated/PatternMatchItem";
import type { SavedPatternSnapshotItem } from "../api/generated/SavedPatternSnapshotItem";
import { caseKeyOf, lastBarLabelOf, toMiniBars, type CaseKey } from "../features/similar/explain";
import { isSimilarWindowFilters } from "../features/similar/similarShape";
import type { WindowId } from "../layout/kinds";
import { isRecord } from "../lib/shape";
import type { SearchSession, SimilarNav, SimilarWindowEntry } from "./similar";

const SESSION_STORAGE_PREFIX = "vally:similar:v1:";
const LEGACY_SESSION_STORAGE_KEY = "vally:similar:v1";
export const MAX_SIMILAR_HISTORY = 5;
const MIRROR_DEBOUNCE_MS = 200;

interface PersistedMirror {
  windows: Record<
    string,
    {
      session: SearchSession | null;
      history: readonly SearchSession[];
      nav: SimilarNav;
    }
  >;
}

function mirrorKeyFor(layoutId: string): string {
  return `${SESSION_STORAGE_PREFIX}${layoutId}`;
}

export function clearSimilarMirror(layoutId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(mirrorKeyFor(layoutId));
  } catch {
    return;
  }
}

function isValidSearchSession(v: unknown): v is SearchSession {
  if (!isRecord(v)) return false;
  if (typeof v.id !== "string" || !isRecord(v.reference)) return false;
  if (!isRecord(v.reference.frame) || !Array.isArray(v.reference.features) || !Array.isArray(v.reference.bars)) return false;
  if (typeof v.reference.barCount !== "number" || !Number.isFinite(v.reference.barCount)) return false;
  if (!isSimilarWindowFilters(v.filters)) return false;
  if (!Array.isArray(v.matches) || !Array.isArray(v.bookmarks) || !Array.isArray(v.savedExtras)) return false;
  if (!isRecord(v.extraMeta) || !isRecord(v.scanned)) return false;
  if (v.sort !== "score" && v.sort !== "recent") return false;
  if (typeof v.starredOnly !== "boolean" || typeof v.scrollTop !== "number") return false;
  return true;
}

function isValidSimilarNav(v: unknown): v is SimilarNav {
  if (!isRecord(v) || typeof v.kind !== "string") return false;
  if (v.kind === "ref") return true;
  if (v.kind === "case") return typeof v.key === "string" && typeof v.cellId === "string";
  if (v.kind === "free") {
    return (
      typeof v.cellId === "string" &&
      (v.resume === null ||
        (isRecord(v.resume) && (v.resume.kind === "ref" || (v.resume.kind === "case" && typeof v.resume.key === "string"))))
    );
  }
  return false;
}

export function parsePersistedMirror(raw: string | null): Record<WindowId, SimilarWindowEntry> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedMirror>;
    if (!parsed || typeof parsed !== "object" || !isRecord(parsed.windows)) return {};
    const result: Record<WindowId, SimilarWindowEntry> = {};
    for (const [id, entry] of Object.entries(parsed.windows)) {
      if (!isRecord(entry)) continue;
      const session = isValidSearchSession(entry.session) ? entry.session : null;
      const history = Array.isArray(entry.history)
        ? entry.history.filter(isValidSearchSession).slice(0, MAX_SIMILAR_HISTORY)
        : [];
      const nav = isValidSimilarNav(entry.nav) ? entry.nav : { kind: "ref" as const };
      if (session === null && history.length === 0) continue;
      result[id as WindowId] = {
        session,
        history,
        nav: session ? nav : { kind: "ref" as const },
        status: "idle",
        error: null,
      };
    }
    return result;
  } catch {
    return {};
  }
}

export function hydrateFromSessionStorage(layoutId: string): Record<WindowId, SimilarWindowEntry> {
  if (typeof window === "undefined") return {};
  try {
    window.sessionStorage.removeItem(LEGACY_SESSION_STORAGE_KEY);
    return parsePersistedMirror(window.sessionStorage.getItem(mirrorKeyFor(layoutId)));
  } catch {
    return {};
  }
}

let mirrorTimer: ReturnType<typeof setTimeout> | null = null;
let pendingMirror: { readonly layoutId: string; readonly windows: Record<WindowId, SimilarWindowEntry> } | null = null;
let flushListenerBound = false;

function writeMirrorNow(layoutId: string, windows: Record<WindowId, SimilarWindowEntry>): void {
  if (typeof window === "undefined") return;
  try {
    const payload: PersistedMirror = {
      windows: Object.fromEntries(
        Object.entries(windows).map(([id, entry]) => [
          id,
          {
            session: entry.session,
            history: entry.history,
            nav: entry.nav,
          },
        ]),
      ),
    };
    window.sessionStorage.setItem(mirrorKeyFor(layoutId), JSON.stringify(payload));
  } catch {
    return;
  }
}

export function flushPendingMirror(): void {
  if (mirrorTimer !== null) {
    clearTimeout(mirrorTimer);
    mirrorTimer = null;
  }
  if (pendingMirror !== null) {
    const snapshot = pendingMirror;
    pendingMirror = null;
    writeMirrorNow(snapshot.layoutId, snapshot.windows);
  }
}

export function scheduleMirrorWrite(layoutId: string, windows: Record<WindowId, SimilarWindowEntry>): void {
  if (typeof window === "undefined") return;
  if (!flushListenerBound) {
    flushListenerBound = true;
    window.addEventListener("pagehide", flushPendingMirror);
    window.addEventListener("beforeunload", flushPendingMirror);
  }
  pendingMirror = { layoutId, windows };
  if (mirrorTimer !== null) clearTimeout(mirrorTimer);
  mirrorTimer = setTimeout(() => {
    flushPendingMirror();
  }, MIRROR_DEBOUNCE_MS);
}

export function snapshotItemToMatch(item: SavedPatternSnapshotItem): PatternMatchItem {
  return {
    code: item.code,
    name: item.name,
    start: item.start,
    end: item.end,
    score: item.score,
    components: item.components,
    dtwShift: item.dtwShift,
    dirMismatches: item.dirMismatches,
    frame: item.frame,
    bars: [],
    coreStartIndex: item.coreStartIndex,
  };
}

export function snapshotItemsFromSession(session: SearchSession): SavedPatternSnapshotItem[] {
  const bookmarkSet = new Set<CaseKey>(session.bookmarks.slice(0, 30));
  const out: SavedPatternSnapshotItem[] = [];
  const included = new Set<CaseKey>();
  const push = (match: PatternMatchItem) => {
    if (out.length >= 30) return;
    const key = caseKeyOf(match.code, match.end);
    if (included.has(key)) return;
    included.add(key);
    const extra = session.extraMeta[key];
    out.push({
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
      lastBarLabel: match.bars.length > 0 ? lastBarLabelOf(match.bars) : (extra?.lastBarLabel ?? null),
      miniBars:
        match.bars.length > 0
          ? toMiniBars(match.bars, match.coreStartIndex)
          : extra?.miniBars
            ? [...extra.miniBars]
            : [],
    });
  };
  for (const m of session.matches) {
    if (bookmarkSet.has(caseKeyOf(m.code, m.end))) push(m);
  }
  for (const m of session.savedExtras) {
    if (bookmarkSet.has(caseKeyOf(m.code, m.end))) push(m);
  }
  for (const m of session.matches) push(m);
  for (const m of session.savedExtras) push(m);
  return out;
}
