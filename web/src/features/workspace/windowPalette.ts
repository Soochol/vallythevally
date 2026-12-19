import { CREATABLE_WINDOW_KINDS, kindSpec, WINDOW_FAMILIES, WINDOW_KINDS, type WindowFamily, type WindowKind } from "../../layout/kinds";
import { highlight, normalizeQuery } from "../search/highlight";

export interface WindowKindFamilyGroup {
  readonly family: WindowFamily;
  readonly label: string;
  readonly kinds: readonly WindowKind[];
}

export function matchesWindowKind(kind: WindowKind, rawQuery: string): boolean {
  const query = normalizeQuery(rawQuery);
  if (query === "") return true;
  if (highlight(WINDOW_KINDS[kind].name, query).some((segment) => segment.match)) return true;
  const keywords = kindSpec(kind).keywords;
  if (keywords && keywords.split(/\s+/).some((keyword) => highlight(keyword, query).some((segment) => segment.match))) return true;
  return normalizeQuery(kind).includes(query);
}

export function filterWindowKindGroups(
  rawQuery: string,
  kinds: readonly WindowKind[] = CREATABLE_WINDOW_KINDS,
): WindowKindFamilyGroup[] {
  const matched = new Set(kinds.filter((kind) => matchesWindowKind(kind, rawQuery)));
  return WINDOW_FAMILIES.map(({ id, label, kinds: members }) => ({
    family: id,
    label,
    kinds: members.filter((kind) => matched.has(kind)),
  })).filter((group) => group.kinds.length > 0);
}
