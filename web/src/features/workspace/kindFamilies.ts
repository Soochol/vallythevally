import type { WindowKind } from "../../layout/kinds";

export const WINDOW_FAMILIES = [
  { id: "chart", label: "차트·분석" },
  { id: "tape", label: "호가·체결" },
  { id: "flow", label: "수급" },
  { id: "find", label: "종목 찾기" },
] as const;

export type WindowFamily = (typeof WINDOW_FAMILIES)[number]["id"];

export const KIND_FAMILIES: Readonly<Record<WindowKind, WindowFamily>> = Object.freeze({
  chart: "chart",
  indicators: "chart",
  similar: "chart",
  index_intraday: "chart",
  book: "tape",
  order: "tape",
  trades: "tape",
  whale: "tape",
  tape_matrix: "tape",
  premarket: "tape",
  program: "flow",
  brokers: "flow",
  investors: "flow",
  portfolio: "tape",
  watchlist: "find",
  screener: "find",
  scanner: "find",
  ranking: "find",
  themes: "find",
});

const KIND_ORDER: Readonly<Record<string, number>> = Object.fromEntries(
  Object.keys(KIND_FAMILIES).map((kind, index) => [kind, index]),
);

export interface WindowKindFamilyGroup {
  readonly family: WindowFamily;
  readonly label: string;
  readonly kinds: readonly WindowKind[];
}

export function groupWindowKinds(kinds: readonly WindowKind[]): WindowKindFamilyGroup[] {
  const ordered = [...kinds].sort((first, second) => (KIND_ORDER[first] ?? Number.MAX_SAFE_INTEGER) - (KIND_ORDER[second] ?? Number.MAX_SAFE_INTEGER));
  return WINDOW_FAMILIES.map(({ id, label }) => ({
    family: id,
    label,
    kinds: ordered.filter((kind) => KIND_FAMILIES[kind] === id),
  })).filter((group) => group.kinds.length > 0);
}
