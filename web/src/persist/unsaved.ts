import { layoutPath } from "../api/userData";
import type { SaveTarget } from "../stores/persist";
import { accountDrafts } from "./draftStorage";
import type { Unsaved } from "./saver";

export interface LayoutDraft {
  readonly layoutId: string;
  readonly baseRevision: number;
  readonly body: string;
  readonly dirty: boolean;
  readonly updatedAt: number;
}

const key = (target: SaveTarget) => `vv.unsaved.${target}`;
const layoutDraftKey = (layoutId: string) => `vv.layout.draft.${layoutId}`;

function isUnsaved(x: unknown): x is Unsaved {
  if (typeof x !== "object" || x === null) return false;
  const u = x as Record<string, unknown>;
  return typeof u.path === "string" && typeof u.body === "string" && typeof u.revision === "number" && Number.isSafeInteger(u.revision);
}

function isLayoutDraft(x: unknown): x is LayoutDraft {
  if (typeof x !== "object" || x === null) return false;
  const d = x as Record<string, unknown>;
  return (
    typeof d.layoutId === "string" &&
    d.layoutId.length > 0 &&
    typeof d.baseRevision === "number" &&
    Number.isSafeInteger(d.baseRevision) &&
    typeof d.body === "string" &&
    typeof d.dirty === "boolean" &&
    typeof d.updatedAt === "number" &&
    Number.isFinite(d.updatedAt)
  );
}

export function readUnsaved(target: SaveTarget): Unsaved | null {
  try {
    const raw = accountDrafts.getItem(key(target));
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return isUnsaved(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeUnsaved(target: SaveTarget, u: Unsaved) {
  try {
    accountDrafts.setItem(key(target), JSON.stringify(u));
  } catch {
  }
}

export function clearUnsaved(target: SaveTarget, upTo: number, path?: string) {
  const u = readUnsaved(target);
  if (u === null || u.revision > upTo || (path !== undefined && u.path !== path)) return;
  try {
    accountDrafts.removeItem(key(target));
  } catch {
  }
}

function parseBodyWithoutRevision(body: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(body);
    if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
    const { revision: _, ...rest } = v as Record<string, unknown>;
    return rest;
  } catch {
    return null;
  }
}

export function unsavedValue(u: Unsaved): Record<string, unknown> | null {
  return parseBodyWithoutRevision(u.body);
}

export function readLayoutDraft(layoutId: string): LayoutDraft | null {
  try {
    const raw = accountDrafts.getItem(layoutDraftKey(layoutId));
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return isLayoutDraft(parsed) && parsed.layoutId === layoutId ? parsed : null;
  } catch {
    return null;
  }
}

export function writeLayoutDraft(draft: LayoutDraft): boolean {
  try {
    accountDrafts.setItem(layoutDraftKey(draft.layoutId), JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function clearLayoutDraft(layoutId: string): void {
  try {
    accountDrafts.removeItem(layoutDraftKey(layoutId));
  } catch {
  }
  clearUnsaved("layout", Number.MAX_SAFE_INTEGER, layoutPath(layoutId));
}

export function layoutDraftValue(draft: LayoutDraft): Record<string, unknown> | null {
  return parseBodyWithoutRevision(draft.body);
}

export function renameLayoutDraft(layoutId: string, name: string, revision: { readonly from: number; readonly to: number }): void {
  const draft = readLayoutDraft(layoutId);
  const value = draft && layoutDraftValue(draft);
  if (!draft || !value) return;
  writeLayoutDraft({
    ...draft,
    body: JSON.stringify({ ...value, name }),
    baseRevision: draft.baseRevision >= revision.from ? revision.to : draft.baseRevision,
  });
}

export function readLegacyLayoutUnsaved(
  layoutId: string,
  serverRevision: number,
  legacy: Unsaved | null = readUnsaved("layout"),
): LayoutDraft | null {
  if (legacy === null || legacy.path !== layoutPath(layoutId) || legacy.revision <= serverRevision) return null;
  return {
    layoutId,
    baseRevision: serverRevision,
    body: legacy.body,
    dirty: true,
    updatedAt: legacy.revision,
  };
}
