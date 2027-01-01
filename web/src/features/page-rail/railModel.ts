import type { VisitorAccess } from "../../api/generated/contract/VisitorAccess";
import { isPageShown, pathOfPage, type PageId, type PageVisibility } from "./pages";

export type RailNavPageId = Exclude<PageId, "market" | "stock">;

export interface RailNavPage {
  readonly id: RailNavPageId;
  readonly path: string;
  readonly label: string;
}

const RAIL_NAV_LABELS: Readonly<Record<RailNavPageId, string>> = {
  home: "시장",
  workspace: "차트",
  brief: "시황",
  calendar: "캘린더",
  heatmap: "히트맵",
  etf: "ETF",
  journal: "매매 복기",
  backtest: "백테스트",
  board: "게시판",
  requests: "요청사항",
  ops: "운영",
};

const navPage = (id: RailNavPageId): RailNavPage => ({ id, path: pathOfPage(id), label: RAIL_NAV_LABELS[id] });

const WORK_GROUPS = [["home", "workspace"], ["brief", "calendar", "heatmap", "etf"], ["journal", "backtest"], ["ops"]] as const satisfies readonly (readonly RailNavPageId[])[];
const COMMUNITY_GROUP = ["board", "requests"] as const satisfies readonly RailNavPageId[];

export interface NavVisibility extends PageVisibility {
  readonly visitorAccess?: VisitorAccess;
}

export interface RailNav {
  readonly work: readonly (readonly RailNavPage[])[];
  readonly community: readonly RailNavPage[];
}

const opensForVisitor = (id: RailNavPageId, access: VisitorAccess): boolean => id === "home" || id === "calendar" || (id === "workspace" && access !== "closed");

export function railNavFor(publicMode: boolean, { visitorAccess, ...visibility }: NavVisibility = {}): RailNav {
  const shown = (ids: readonly RailNavPageId[]): readonly RailNavPage[] =>
    ids.filter((id) => isPageShown(id, publicMode, visibility) && (visitorAccess === undefined || opensForVisitor(id, visitorAccess))).map(navPage);
  return { work: WORK_GROUPS.map(shown).filter((group) => group.length > 0), community: shown(COMMUNITY_GROUP) };
}

export const navPagesOf = ({ work, community }: RailNav): readonly RailNavPage[] => [...work.flat(), ...community];
