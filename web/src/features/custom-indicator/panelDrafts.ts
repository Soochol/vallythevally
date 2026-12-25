const DRAFTS_KEY = "vally:custom-indicator-drafts:v1";

interface Draft {
  readonly source: string;
  readonly over: string;
}

const isDraft = (value: unknown): value is Draft =>
  typeof value === "object" && value !== null && typeof (value as Draft).source === "string" && typeof (value as Draft).over === "string";

function readAll(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? "{}");
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function writeDraft(id: string, draft: Draft | null): void {
  const { [id]: _previous, ...others } = readAll();
  const next = draft ? { ...others, [id]: draft } : others;
  try {
    if (Object.keys(next).length === 0) localStorage.removeItem(DRAFTS_KEY);
    else localStorage.setItem(DRAFTS_KEY, JSON.stringify(next));
  } catch (error) {
    console.warn("고치던 코드를 이 브라우저에 두지 못했습니다", error);
  }
}

export function readDraft(id: string, documentSource: string): string | null {
  const draft = readAll()[id];
  if (!isDraft(draft)) return null;
  if (draft.over === documentSource) return draft.source;
  writeDraft(id, null);
  return null;
}
