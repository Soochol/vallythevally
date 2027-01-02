import { highlight, normalizeQuery } from "../../search/highlight";
import { FUNCTIONS } from "./functions";
import { MATERIALS } from "./materials";
import { RECIPES } from "./recipes";
import { SYNTAX } from "./syntax";
import type { DictionaryEntry, UnavailableEntry } from "./types";
import { UNAVAILABLE } from "./unavailable";

export const LANGUAGE_ENTRIES: readonly DictionaryEntry[] = [...FUNCTIONS, ...SYNTAX, ...MATERIALS];
export const ENTRIES: readonly DictionaryEntry[] = [...RECIPES, ...LANGUAGE_ENTRIES];

export function dictionaryNames(): string[] {
  return ENTRIES.flatMap((entry) => entry.covers);
}

export function findEntry(name: string): DictionaryEntry | undefined {
  return LANGUAGE_ENTRIES.find((entry) => entry.name === name) ?? LANGUAGE_ENTRIES.find((entry) => entry.covers.includes(name));
}

type Match = "exact" | "prefix" | "inside" | null;

function matchOf(text: string, query: string): Match {
  const segments = highlight(text, query);
  const at = segments.findIndex((segment) => segment.match);
  if (at < 0) return null;
  if (at > 0) return "inside";
  return segments.length === 1 ? "exact" : "prefix";
}

const NAME_RANK: Record<NonNullable<Match>, number> = { exact: 0, prefix: 1, inside: 2 };
const SYNONYM_RANK = 3;
const PARTIAL_SYNONYM_RANK = 4;
const PROSE_RANK = 5;

function rankOf(query: string, names: readonly string[], synonyms: readonly string[], prose: readonly string[]): number | null {
  const byName = names.map((name) => matchOf(name, query)).flatMap((match) => (match === null ? [] : [NAME_RANK[match]]));
  if (byName.length > 0) return Math.min(...byName);
  const bySynonym = synonyms.map((word) => matchOf(word, query));
  if (bySynonym.some((match) => match === "exact" || match === "prefix")) return SYNONYM_RANK;
  if (bySynonym.includes("inside")) return PARTIAL_SYNONYM_RANK;
  return prose.some((text) => matchOf(text, query) !== null) ? PROSE_RANK : null;
}

function ranked<T>(items: readonly T[], rank: (item: T) => number | null): T[] {
  return items
    .flatMap((item) => {
      const value = rank(item);
      return value === null ? [] : [{ item, value }];
    })
    .sort((a, b) => a.value - b.value)
    .map(({ item }) => item);
}

export interface SearchResults {
  readonly recipes: readonly DictionaryEntry[];
  readonly entries: readonly DictionaryEntry[];
  readonly unavailable: readonly UnavailableEntry[];
}

export interface DictionaryShelf {
  readonly recipes: readonly DictionaryEntry[];
  readonly entries: readonly DictionaryEntry[];
  readonly unavailable: readonly UnavailableEntry[];
}

const INDICATOR_SHELF: DictionaryShelf = { recipes: RECIPES, entries: LANGUAGE_ENTRIES, unavailable: UNAVAILABLE };

export function searchDictionary(input: string, shelf: DictionaryShelf = INDICATOR_SHELF): SearchResults {
  const query = normalizeQuery(input);
  const prose = (entry: DictionaryEntry) => [entry.description];
  return {
    recipes: ranked(shelf.recipes, (entry) => rankOf(query, [entry.ko], entry.synonyms, prose(entry))),
    entries: ranked(shelf.entries, (entry) => rankOf(query, [entry.name, entry.ko, ...entry.covers], entry.synonyms, prose(entry))),
    unavailable: ranked(shelf.unavailable, (entry) => rankOf(query, [entry.name, entry.ko], [], [])),
  };
}
