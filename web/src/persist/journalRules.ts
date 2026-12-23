export interface StoredJournalRule {
  readonly id: string;
  readonly kind: string;
  readonly on: boolean;
  readonly [field: string]: unknown;
}

export type StoredJournalRules = readonly StoredJournalRule[];

export const NO_JOURNAL_RULES: StoredJournalRules = [];

const isStoredRule = (value: unknown): value is StoredJournalRule =>
  typeof value === "object"
  && value !== null
  && !Array.isArray(value)
  && typeof (value as Record<string, unknown>).id === "string"
  && typeof (value as Record<string, unknown>).kind === "string"
  && typeof (value as Record<string, unknown>).on === "boolean";

export function parseStoredJournalRules(raw: unknown): { readonly rules: StoredJournalRules; readonly clean: boolean } {
  if (raw === undefined) return { rules: NO_JOURNAL_RULES, clean: true };
  if (!Array.isArray(raw)) return { rules: NO_JOURNAL_RULES, clean: false };
  const rules = raw.filter(isStoredRule);
  return { rules, clean: rules.length === raw.length };
}
