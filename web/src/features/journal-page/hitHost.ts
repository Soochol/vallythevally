import type { JournalFilterKey, JournalFilters } from "./journalTypes";

export type HitHost = "time" | "style" | "hold" | "tag" | "outside";

const HOST_KEYS: readonly (readonly [HitHost, readonly JournalFilterKey[]])[] = [
  ["time", ["slot", "matrixCell"]],
  ["style", ["style"]],
  ["hold", ["hold"]],
  ["tag", ["tag"]],
  ["outside", ["pair", "ret", "pattern"]],
];

export const hitHostOf = (filters: JournalFilters): HitHost | null =>
  HOST_KEYS.find(([, keys]) => keys.some((key) => filters[key] !== null))?.[0] ?? null;
