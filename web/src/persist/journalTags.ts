export interface StoredJournalTag {
  readonly key: string;
  readonly name: string;
  readonly removed: boolean;
}

export type StoredJournalTags = readonly StoredJournalTag[];

const isStoredTag = (value: unknown): value is StoredJournalTag =>
  typeof value === "object"
  && value !== null
  && !Array.isArray(value)
  && typeof (value as Record<string, unknown>).key === "string"
  && typeof (value as Record<string, unknown>).name === "string"
  && typeof (value as Record<string, unknown>).removed === "boolean";

export function parseStoredJournalTags(raw: unknown): { readonly tags: StoredJournalTags | null; readonly clean: boolean } {
  if (raw === undefined || raw === null) return { tags: null, clean: true };
  if (!Array.isArray(raw)) return { tags: null, clean: false };
  const tags = raw.filter(isStoredTag).filter((tag, index, all) => all.findIndex(({ key }) => key === tag.key) === index);
  return { tags, clean: tags.length === raw.length };
}
