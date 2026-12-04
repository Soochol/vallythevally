import { CREATABLE_WINDOW_KINDS, WINDOW_KINDS, type LinkRole, type WindowKind } from "../../layout/kinds";
import { highlight, normalizeQuery } from "../search/highlight";
import { groupWindowKinds, type WindowKindFamilyGroup } from "./kindFamilies";

export interface LinkRoleDisplay {
  readonly glyph: string;
  readonly description: string;
}

export const LINK_ROLE_DISPLAY: Readonly<Record<LinkRole, LinkRoleDisplay>> = Object.freeze({
  follows: { glyph: "↙", description: "연동 색의 종목을 따릅니다" },
  sends: { glyph: "↗", description: "고른 종목을 연동 색으로 보냅니다" },
  none: { glyph: "", description: "" },
});

export function matchesWindowKind(kind: WindowKind, rawQuery: string): boolean {
  const query = normalizeQuery(rawQuery);
  if (query === "") return true;
  if (highlight(WINDOW_KINDS[kind].name, query).some((segment) => segment.match)) return true;
  return normalizeQuery(kind).includes(query);
}

export function filterWindowKindGroups(
  rawQuery: string,
  kinds: readonly WindowKind[] = CREATABLE_WINDOW_KINDS,
): WindowKindFamilyGroup[] {
  const matched = kinds.filter((kind) => matchesWindowKind(kind, rawQuery));
  return groupWindowKinds(matched);
}
