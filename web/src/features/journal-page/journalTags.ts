import { useMemo } from "react";
import { create } from "zustand";
import type { StoredJournalTag, StoredJournalTags } from "../../persist/journalTags";
import { useUiStore } from "../../stores/ui";
import { useJournalStore } from "./journalStore";
import { DEFAULT_TAGS, type JournalTrade } from "./journalTypes";

export const MAX_TAG_NAME_CHARS = 20;
export const MAX_SHOWN_TAGS = 30;
export const MAX_TAGS_ON_TRADE = 16;

const FIRST_TAGS: StoredJournalTags = DEFAULT_TAGS.map((name) => ({ key: name, name, removed: false }));

const cleanName = (raw: string): string => raw.trim().replace(/^#+/, "").trim().slice(0, MAX_TAG_NAME_CHARS).trim();

const shownNamed = (tags: StoredJournalTags, name: string): StoredJournalTag | undefined => tags.find((tag) => !tag.removed && tag.name === name);

function freeKey(tags: StoredJournalTags, name: string): string {
  const used = new Set(tags.map(({ key }) => key));
  let key = name;
  for (let nth = 2; used.has(key); nth += 1) key = `${name} ${nth}`;
  return key;
}

export interface AddedTag {
  readonly tags: StoredJournalTags;
  readonly key: string;
}

export function withAddedTag(tags: StoredJournalTags, rawName: string): AddedTag | null {
  const name = cleanName(rawName);
  if (name === "") return null;
  const shown = shownNamed(tags, name);
  if (shown !== undefined) return { tags, key: shown.key };
  if (tags.filter(({ removed }) => !removed).length >= MAX_SHOWN_TAGS) return null;
  const hidden = tags.find((tag) => tag.removed && tag.name === name);
  if (hidden !== undefined) return { tags: [...tags.filter((tag) => tag !== hidden), { ...hidden, removed: false }], key: hidden.key };
  const key = freeKey(tags, name);
  return { tags: [...tags, { key, name, removed: false }], key };
}

export function withRenamedTag(tags: StoredJournalTags, key: string, rawName: string): StoredJournalTags | null {
  const name = cleanName(rawName);
  if (name === "") return null;
  const clash = shownNamed(tags, name);
  if (clash !== undefined) return clash.key === key ? tags : null;
  return tags.map((tag) => (tag.key === key ? { ...tag, name } : tag));
}

export const withRemovedTag = (tags: StoredJournalTags, key: string): StoredJournalTags =>
  tags.map((tag) => (tag.key === key ? { ...tag, removed: true } : tag));

export const nameInTags = (tags: StoredJournalTags, key: string): string => tags.find((tag) => tag.key === key)?.name ?? key;

const useDemoTags = create<{ tags: StoredJournalTags }>()(() => ({ tags: FIRST_TAGS }));

const inDemo = (): boolean => useJournalStore.getState().demoMode;

const savedTags = (): StoredJournalTags => (inDemo() ? useDemoTags.getState().tags : (useUiStore.getState().prefs.journalTags ?? FIRST_TAGS));

export const tagName = (key: string): string => nameInTags(savedTags(), key);

const save = (tags: StoredJournalTags): void => (inDemo() ? useDemoTags.setState({ tags }) : useUiStore.getState().setJournalTags(tags));

export function addTag(rawName: string): string | null {
  const added = withAddedTag(savedTags(), rawName);
  if (added === null) return null;
  save(added.tags);
  return added.key;
}

export function renameTag(key: string, rawName: string): boolean {
  const renamed = withRenamedTag(savedTags(), key, rawName);
  if (renamed === null) return false;
  save(renamed);
  return true;
}

export const removeTag = (key: string): void => save(withRemovedTag(savedTags(), key));

export interface JournalTags {
  readonly shown: StoredJournalTags;
  readonly shownKeys: readonly string[];
  readonly removedKeys: ReadonlySet<string>;
  readonly nameOf: (key: string) => string;
}

export function useJournalTags(): JournalTags {
  const demo = useJournalStore((s) => s.demoMode);
  const sample = useDemoTags((s) => s.tags);
  const saved = useUiStore((s) => s.prefs.journalTags) ?? FIRST_TAGS;
  const tags = demo ? sample : saved;
  return useMemo(() => {
    const shown = tags.filter(({ removed }) => !removed);
    return {
      shown,
      shownKeys: shown.map(({ key }) => key),
      removedKeys: new Set(tags.filter(({ removed }) => removed).map(({ key }) => key)),
      nameOf: (key) => nameInTags(tags, key),
    };
  }, [tags]);
}

export function withoutRemovedTags(trades: readonly JournalTrade[], removed: ReadonlySet<string>): readonly JournalTrade[] {
  if (!trades.some((trade) => trade.defaultTags.some((key) => removed.has(key)))) return trades;
  return trades.map((trade) =>
    trade.defaultTags.some((key) => removed.has(key)) ? { ...trade, defaultTags: trade.defaultTags.filter((key) => !removed.has(key)) } : trade,
  );
}
