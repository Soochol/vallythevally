import type { WindowId } from "../../layout/kinds";
import { useSimilarStore, type SearchSession } from "../../stores/similar";
import { defaultPatternName } from "../../stores/similarExplain";
import { canSyncSimilarAccount, suggestTagsForSession, useSimilarLibraryStore, type LibraryPatternEntry } from "./libraryStore";

const FIRST_TAG_COUNT = 3;

export interface ShapeNote {
  readonly name: string;
  readonly memo: string;
  readonly tags: readonly string[];
}

export function savedEntryOf(session: SearchSession): LibraryPatternEntry | null {
  if (session.libId === null) return null;
  const { accountItems, localItems } = useSimilarLibraryStore.getState();
  return [...accountItems, ...localItems].find((entry) => entry.id === session.libId) ?? null;
}

export function noteOf(session: SearchSession): ShapeNote {
  const summary = savedEntryOf(session)?.summary;
  if (summary) return { name: summary.name, memo: summary.memo, tags: summary.tags };
  return {
    name: session.libName ?? defaultPatternName(session.reference),
    memo: "",
    tags: suggestTagsForSession(session).slice(0, FIRST_TAG_COUNT),
  };
}

export async function saveShape(winId: WindowId, session: SearchSession, note: ShapeNote, mode: "new" | "overwrite"): Promise<void> {
  const existing = savedEntryOf(session);
  const canSync = canSyncSimilarAccount();
  const keepsPlace = existing !== null && (existing.source === "local" || canSync);
  const saved = await useSimilarLibraryStore.getState().saveFromSession(session, {
    ...note,
    mode,
    existingId: existing?.id ?? null,
    existingSource: existing?.source,
    target: keepsPlace ? existing.source : canSync ? "account" : "local",
  });
  useSimilarStore.getState().markSaved(winId, session.id, saved.id, saved.name, saved.savedLastDay, saved.updatedAt);
}
