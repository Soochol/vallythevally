import type { SearchResults } from "./dictionary";
import type { DictionaryEntry } from "./types";

export type Tab = "do" | "fn" | "in";

export interface Section {
  readonly title: string;
  readonly entries: readonly DictionaryEntry[];
}

export interface DictionaryBook {
  readonly tabs: readonly { readonly value: Tab; readonly label: string }[];
  readonly sections: Readonly<Record<Tab, readonly Section[]>>;
  readonly dragNote: string;
  search(query: string): SearchResults;
}

export const grouped = (groups: readonly string[], entries: readonly DictionaryEntry[]): Section[] => groups.map((title) => ({ title, entries: entries.filter((entry) => entry.group === title) }));
