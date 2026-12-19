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
});

export const WINDOW_KEYWORDS: Readonly<Partial<Record<WindowKind, string>>> = Object.freeze({
  normal_order: "일반주문 매수 매도 주문 지정가 시장가 최유리 order",
  investors: "투자자 수급 기관 외국인",
  news: "뉴스 기사 공시 news",
});

export function matchesWindowKind(kind: WindowKind, rawQuery: string): boolean {
  const query = normalizeQuery(rawQuery);
  if (query === "") return true;
  if (highlight(WINDOW_KINDS[kind].name, query).some((segment) => segment.match)) return true;
  const keywords = WINDOW_KEYWORDS[kind];
  if (keywords && keywords.split(/\s+/).some((keyword) => highlight(keyword, query).some((segment) => segment.match))) return true;
  return normalizeQuery(kind).includes(query);
}

export function filterWindowKindGroups(
  rawQuery: string,
  kinds: readonly WindowKind[] = CREATABLE_WINDOW_KINDS,
): WindowKindFamilyGroup[] {
  const matched = kinds.filter((kind) => matchesWindowKind(kind, rawQuery));
  return groupWindowKinds(matched);
}
