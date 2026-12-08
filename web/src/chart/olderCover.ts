export const LOAD_OLDER_MIN = 50;
export const MAX_HELD_BARS = 20_000;
export const OLDER_PAGE_MIN = 500;
export const OLDER_PAGE_MAX = 1000;
export const MAX_FILL_PAGES = 10;
export const FILL_PARTIAL_MS = 400;

export interface OlderCoverInput {
  range: { from: number; to: number } | null;
  held: number;
  hasOlder: boolean;
}

export function olderCover({ range, held, hasOlder }: OlderCoverInput): number {
  if (!range || !hasOlder) return 0;
  const ahead = held >= MAX_HELD_BARS ? 0 : Math.max(LOAD_OLDER_MIN, Math.ceil(range.to - range.from));
  return Math.max(0, Math.ceil(ahead - range.from));
}

export function olderPageLimit(remaining: number): number {
  return Math.min(OLDER_PAGE_MAX, Math.max(OLDER_PAGE_MIN, Math.ceil(remaining)));
}
