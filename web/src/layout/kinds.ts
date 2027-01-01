import type { LayoutWindow } from "../api/generated/LayoutWindow";
import { DEFAULT_DENSITY, densitySpec, type Density } from "../persist/density";

export const WINDOW_HEAD_HEIGHT = 28;
const MERGED_HEAD_HEIGHT = 40;
const TABBED_HEAD_HEIGHT = 64;
export const DOCK_TABS_HEIGHT = 32;
export const DOCK_MIN_HEIGHT = 120;
export const WINDOW_BORDER_X = 2;
export const MAX_WINDOWS = 50;

export type LinkRole = "follows" | "sends";
export type HomeSpot = "wide" | "side";
export type SeatRank = "book" | "trades" | "bars" | "other";
type KindSize = { readonly w: number; readonly h: number };

const LADDER_ROW_COUNT = 20;
const LADDER_PADDING_TOP = 4;
const BOOK_HEAD_HEIGHT = 32;
const ORDER_HEAD_HEIGHT = 28;
const ORDER_SUMMARY_HEIGHT = 24;
const LADDER_FOOTER_HEIGHT = 28;
const LADDER_STATUS_HEIGHT = 24;
const ORDER_QTY_TIGHT_HEIGHT = 28;
const ORDER_QTY_HEIGHT = 36;
const TIGHT_ORDER_QTY_DENSITIES: ReadonlySet<Density> = new Set<Density>(["nano", "micro", "ultra"]);

const ladderContentHeight = (density: Density): number =>
  LADDER_ROW_COUNT * densitySpec(density).ladderRowPx + LADDER_PADDING_TOP;

const ladderStatusHeight = (density: Density): number => (density === "nano" ? 0 : LADDER_STATUS_HEIGHT);

const minSizeByDensity = (w: number, chromeHeight: (density: Density) => number): Readonly<Record<Density, KindSize>> =>
  Object.freeze({
    nano: { w, h: chromeHeight("nano") + ladderContentHeight("nano") + ladderStatusHeight("nano") },
    micro: { w, h: chromeHeight("micro") + ladderContentHeight("micro") + ladderStatusHeight("micro") },
    ultra: { w, h: chromeHeight("ultra") + ladderContentHeight("ultra") + ladderStatusHeight("ultra") },
    compact: { w, h: chromeHeight("compact") + ladderContentHeight("compact") + ladderStatusHeight("compact") },
    normal: { w, h: chromeHeight("normal") + ladderContentHeight("normal") + ladderStatusHeight("normal") },
    spacious: { w, h: chromeHeight("spacious") + ladderContentHeight("spacious") + ladderStatusHeight("spacious") },
  });

const BOOK_MIN_SIZE_BY_DENSITY = minSizeByDensity(200, () => BOOK_HEAD_HEIGHT + LADDER_FOOTER_HEIGHT);
const ORDER_MIN_SIZE_BY_DENSITY = minSizeByDensity(
  280,
  (density) => ORDER_HEAD_HEIGHT + ORDER_SUMMARY_HEIGHT + (TIGHT_ORDER_QTY_DENSITIES.has(density) ? ORDER_QTY_TIGHT_HEIGHT : ORDER_QTY_HEIGHT) + LADDER_FOOTER_HEIGHT,
);

export interface WindowKindSpec {
  readonly name: string;
  readonly keywords?: string;
  readonly minSize: KindSize;
  readonly minSizeByDensity?: Readonly<Record<Density, KindSize>>;
  readonly defaultSize: KindSize;
  readonly maxCount: number;
  readonly link: LinkRole;
  readonly home: HomeSpot;
  readonly pinsSymbol?: true;
  readonly collapsesSymbolRow?: true;
  readonly seat?: SeatRank;
}

export const WINDOW_KINDS = Object.freeze({
  chart: { name: "차트", minSize: { w: 280, h: 160 }, defaultSize: { w: 640, h: 420 }, maxCount: 8, link: "follows", home: "wide", seat: "bars" },
  watchlist: { name: "관심종목", minSize: { w: 220, h: 180 }, defaultSize: { w: 320, h: 400 }, maxCount: MAX_WINDOWS, link: "sends", home: "side" },
  screener: { name: "조건검색", keywords: "스크리너", minSize: { w: 280, h: 240 }, defaultSize: { w: 320, h: 400 }, maxCount: MAX_WINDOWS, link: "sends", home: "side" },
  trades: { name: "체결", minSize: { w: 220, h: 200 }, defaultSize: { w: 300, h: 400 }, maxCount: MAX_WINDOWS, link: "follows", home: "side", pinsSymbol: true, collapsesSymbolRow: true, seat: "trades" },
  book: { name: "10호가", minSize: BOOK_MIN_SIZE_BY_DENSITY[DEFAULT_DENSITY], minSizeByDensity: BOOK_MIN_SIZE_BY_DENSITY, defaultSize: { w: 320, h: 580 }, maxCount: MAX_WINDOWS, link: "follows", home: "side", pinsSymbol: true, collapsesSymbolRow: true, seat: "book" },
  program: { name: "프로그램 체결", minSize: { w: 200, h: 240 }, defaultSize: { w: 300, h: 400 }, maxCount: MAX_WINDOWS, link: "follows", home: "side", pinsSymbol: true, collapsesSymbolRow: true, seat: "other" },
  brokers: { name: "거래원 입체분석", minSize: { w: 480, h: 320 }, defaultSize: { w: 420, h: 420 }, maxCount: MAX_WINDOWS, link: "follows", home: "wide", pinsSymbol: true, collapsesSymbolRow: true, seat: "other" },
  order: { name: "호가주문", minSize: ORDER_MIN_SIZE_BY_DENSITY[DEFAULT_DENSITY], minSizeByDensity: ORDER_MIN_SIZE_BY_DENSITY, defaultSize: { w: 440, h: 660 }, maxCount: MAX_WINDOWS, link: "follows", home: "side", pinsSymbol: true, seat: "book" },
  normal_order: { name: "일반주문", keywords: "일반주문 매수 매도 주문 지정가 시장가 최유리 order", minSize: { w: 280, h: 360 }, defaultSize: { w: 360, h: 460 }, maxCount: MAX_WINDOWS, link: "follows", home: "side" },
  ranking: { name: "순위", minSize: { w: 320, h: 240 }, defaultSize: { w: 460, h: 520 }, maxCount: MAX_WINDOWS, link: "sends", home: "side" },
  premarket: { name: "장전 동시호가", minSize: { w: 420, h: 320 }, defaultSize: { w: 740, h: 480 }, maxCount: MAX_WINDOWS, link: "follows", home: "wide", pinsSymbol: true, collapsesSymbolRow: true, seat: "other" },
  themes: { name: "테마 리더보드", minSize: { w: 300, h: 240 }, defaultSize: { w: 440, h: 480 }, maxCount: MAX_WINDOWS, link: "sends", home: "side" },
  tape_matrix: { name: "호가 미니 그리드", minSize: { w: 360, h: 260 }, defaultSize: { w: 720, h: 740 }, maxCount: MAX_WINDOWS, link: "sends", home: "wide", seat: "book" },
  whale: { name: "고래 체결", minSize: { w: 340, h: 240 }, defaultSize: { w: 480, h: 480 }, maxCount: MAX_WINDOWS, link: "sends", home: "side" },
  similar: { name: "유사 패턴", minSize: { w: 300, h: 260 }, defaultSize: { w: 420, h: 520 }, maxCount: MAX_WINDOWS, link: "sends", home: "side" },
  index_intraday: { name: "지수 당일", minSize: { w: 300, h: 180 }, defaultSize: { w: 480, h: 280 }, maxCount: MAX_WINDOWS, link: "sends", home: "side" },
  investors: { name: "일별 투자자", keywords: "투자자 수급 기관 외국인", minSize: { w: 300, h: 240 }, defaultSize: { w: 640, h: 480 }, maxCount: MAX_WINDOWS, link: "follows", home: "side", collapsesSymbolRow: true },
  news: { name: "뉴스", keywords: "뉴스 기사 공시 news", minSize: { w: 280, h: 220 }, defaultSize: { w: 380, h: 480 }, maxCount: MAX_WINDOWS, link: "follows", home: "side", collapsesSymbolRow: true },
} as const satisfies Record<LayoutWindow["kind"], WindowKindSpec>);

export type WindowKind = keyof typeof WINDOW_KINDS;

export const kindSpec = (kind: WindowKind): WindowKindSpec => WINDOW_KINDS[kind];

export const WINDOW_KIND_LIST: readonly WindowKind[] = Object.freeze(Object.keys(WINDOW_KINDS) as WindowKind[]);
const UNCREATABLE_WINDOW_KINDS: ReadonlySet<WindowKind> = new Set<WindowKind>();
export const canCreateWindow = (kind: WindowKind): boolean => !UNCREATABLE_WINDOW_KINDS.has(kind);
export const CREATABLE_WINDOW_KINDS: readonly WindowKind[] = Object.freeze(WINDOW_KIND_LIST.filter(canCreateWindow));

export const WINDOW_FAMILIES = Object.freeze([
  { id: "chart", label: "차트·분석", kinds: ["chart", "similar", "index_intraday"] },
  { id: "tape", label: "호가·체결", kinds: ["book", "order", "normal_order", "trades", "tape_matrix", "premarket"] },
  { id: "flow", label: "수급", kinds: ["program", "brokers", "investors", "whale"] },
  { id: "find", label: "종목 찾기", kinds: ["watchlist", "screener", "ranking", "themes", "news"] },
] as const satisfies readonly { readonly id: string; readonly label: string; readonly kinds: readonly WindowKind[] }[]);

export type WindowFamily = (typeof WINDOW_FAMILIES)[number]["id"];

const LIST_WINDOW_KINDS: ReadonlySet<WindowKind> = new Set<WindowKind>(WINDOW_FAMILIES.find(({ id }) => id === "find")?.kinds);

export const isListWindowKind = (kind: WindowKind): boolean => LIST_WINDOW_KINDS.has(kind);

type SpecKinds<Facet extends keyof WindowKindSpec> = { [K in WindowKind]: (typeof WINDOW_KINDS)[K] extends Record<Facet, unknown> ? K : never }[WindowKind];

export type PinnedSymbolKind = SpecKinds<"pinsSymbol">;

export const carriesPinnedSymbol = (kind: WindowKind): kind is PinnedSymbolKind => kindSpec(kind).pinsSymbol === true;

export type WindowId = string & { readonly __brand: "WindowId" };

export const windowId = (raw: string): WindowId => raw as WindowId;

export interface WindowIdentity {
  id: WindowId;
  kind: WindowKind;
}

export interface WindowRef extends WindowIdentity {
  ladderDensity?: Density;
  minWidth?: number;
  outerMin?: { readonly w: number; readonly h: number };
}

export type LadderKind = SpecKinds<"minSizeByDensity">;

export const isLadderKind = (kind: WindowKind): kind is LadderKind => kindSpec(kind).minSizeByDensity !== undefined;

const LADDER_HEAD_HEIGHT: Readonly<Record<LadderKind, number>> = { book: BOOK_HEAD_HEIGHT, order: ORDER_HEAD_HEIGHT };

export const mergedHeadSaving = (kind: WindowKind): number =>
  isLadderKind(kind) ? WINDOW_HEAD_HEIGHT + LADDER_HEAD_HEIGHT[kind] - MERGED_HEAD_HEIGHT : 0;

export const floatHeadHeight = (tabs: number): number => (tabs > 1 ? TABBED_HEAD_HEIGHT : MERGED_HEAD_HEIGHT);

export const tabLineHeight = (kind: WindowKind): number => (isLadderKind(kind) ? TABBED_HEAD_HEIGHT - MERGED_HEAD_HEIGHT : 0);

export const contentMinSize = (kind: WindowKind, ladderDensity: Density = DEFAULT_DENSITY, minWidth?: number): WindowKindSpec["minSize"] => {
  const { minSize, minSizeByDensity } = kindSpec(kind);
  const base = minSizeByDensity?.[ladderDensity] ?? minSize;
  return minWidth !== undefined && minWidth > base.w ? { w: minWidth, h: base.h } : base;
};

export const dockWindowMinSize = (kind: WindowKind, ladderDensity: Density = DEFAULT_DENSITY, minWidth?: number): WindowKindSpec["minSize"] => {
  const content = contentMinSize(kind, ladderDensity, minWidth);
  return isLadderKind(kind) ? { w: content.w, h: content.h + Math.max(DOCK_TABS_HEIGHT, TABBED_HEAD_HEIGHT - LADDER_HEAD_HEIGHT[kind]) } : { w: content.w, h: DOCK_MIN_HEIGHT };
};

export const comfortableDockMinHeight = (kind: WindowKind, ladderDensity: Density = DEFAULT_DENSITY): number =>
  contentMinSize(kind, ladderDensity).h + DOCK_TABS_HEIGHT;

export const dockScrollContentHeight = (kind: WindowKind): number | null =>
  kind === "chart" || isLadderKind(kind) ? null : contentMinSize(kind).h;
