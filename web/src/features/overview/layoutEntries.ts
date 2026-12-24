import type { LayoutSummary } from "../../api/generated/LayoutSummary";

export type LayoutEntry = Pick<LayoutSummary, "id" | "name" | "updatedAt">;

export function layoutEntries(layouts: readonly LayoutSummary[], current: Pick<LayoutEntry, "id" | "name">): readonly LayoutEntry[] {
  const known = layouts.some((entry) => entry.id === current.id) ? layouts : [{ ...current, updatedAt: 0 }, ...layouts];
  return known.map(({ id, name, updatedAt }) => ({ id, name: id === current.id ? current.name : name, updatedAt }));
}
