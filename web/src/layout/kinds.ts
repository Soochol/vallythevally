import type { LayoutWindow } from "../api/generated/LayoutWindow";
import type { Density } from "../persist/density";

export const WINDOW_HEAD_HEIGHT = 34;
export const WINDOW_BORDER_X = 2;
export const MAX_WINDOWS = 50;

export type LinkRole = "follows" | "sends" | "none";
export type HomeSpot = "wide" | "side";

export interface WindowKindSpec {
  readonly name: string;
  readonly minSize: { readonly w: number; readonly h: number };
  readonly maxCount: number;
  readonly link: LinkRole;
  readonly home: HomeSpot;
}

export const WINDOW_KINDS = Object.freeze({
  chart: { name: "차트", minSize: { w: 280, h: 160 }, maxCount: 8, link: "follows", home: "wide" },
  watchlist: { name: "관심종목", minSize: { w: 220, h: 180 }, maxCount: MAX_WINDOWS, link: "sends", home: "side" },
  screener: { name: "스크리너", minSize: { w: 280, h: 240 }, maxCount: MAX_WINDOWS, link: "sends", home: "side" },
  indicators: { name: "지표", minSize: { w: 300, h: 200 }, maxCount: 1, link: "none", home: "side" },
  trades: { name: "체결", minSize: { w: 220, h: 200 }, maxCount: MAX_WINDOWS, link: "follows", home: "side" },
  book: { name: "10호가", minSize: { w: 280, h: 300 }, maxCount: MAX_WINDOWS, link: "follows", home: "side" },
  program: { name: "프로그램 체결", minSize: { w: 260, h: 240 }, maxCount: MAX_WINDOWS, link: "follows", home: "side" },
  brokers: { name: "거래원 입체분석", minSize: { w: 360, h: 300 }, maxCount: MAX_WINDOWS, link: "follows", home: "wide" },
  order: { name: "호가주문", minSize: { w: 280, h: 360 }, maxCount: MAX_WINDOWS, link: "follows", home: "side" },
  ranking: { name: "순위", minSize: { w: 320, h: 240 }, maxCount: MAX_WINDOWS, link: "sends", home: "side" },
  premarket: { name: "장전 동시호가", minSize: { w: 420, h: 320 }, maxCount: MAX_WINDOWS, link: "follows", home: "wide" },
  scanner: { name: "실시간 스캐너", minSize: { w: 300, h: 240 }, maxCount: MAX_WINDOWS, link: "sends", home: "side" },
  themes: { name: "테마 리더보드", minSize: { w: 300, h: 240 }, maxCount: MAX_WINDOWS, link: "sends", home: "side" },
  tape_matrix: { name: "호가 미니 그리드", minSize: { w: 360, h: 260 }, maxCount: MAX_WINDOWS, link: "sends", home: "wide" },
  whale: { name: "고래 체결", minSize: { w: 340, h: 240 }, maxCount: MAX_WINDOWS, link: "sends", home: "side" },
} as const satisfies Record<LayoutWindow["kind"], WindowKindSpec>);

export type WindowKind = keyof typeof WINDOW_KINDS;

export const WINDOW_KIND_LIST: readonly WindowKind[] = Object.freeze(Object.keys(WINDOW_KINDS) as WindowKind[]);

export const allowsMany = (kind: WindowKind): boolean => WINDOW_KINDS[kind].maxCount > 1;
export const isSingleton = (kind: WindowKind): boolean => WINDOW_KINDS[kind].maxCount === 1;

export type WindowId = string & { readonly __brand: "WindowId" };

export const windowId = (raw: string): WindowId => raw as WindowId;

export interface WindowIdentity {
  id: WindowId;
  kind: WindowKind;
}

export interface WindowRef extends WindowIdentity {
  rateHidden: boolean;
  ladderDensity?: Density;
}

export const LADDER_RATE_WIDTH = 48;

export const isLadderKind = (kind: WindowKind): boolean => kind === "book" || kind === "order";

type LadderKind = "book" | "order";
type DensityMinSizes = Readonly<Record<Density, WindowKindSpec["minSize"]>>;

const withoutRate = ({ w, h }: WindowKindSpec["minSize"]): WindowKindSpec["minSize"] => Object.freeze({ w: w - LADDER_RATE_WIDTH, h });

const LADDER_DENSITY_MIN_SIZES: Readonly<Record<LadderKind, DensityMinSizes>> = Object.freeze({
  book: Object.freeze({
    micro: Object.freeze({ w: 232, h: 180 }),
    ultra: Object.freeze({ w: 240, h: 204 }),
    compact: Object.freeze({ w: 260, h: 252 }),
    normal: WINDOW_KINDS.book.minSize,
    spacious: WINDOW_KINDS.book.minSize,
    relaxed: WINDOW_KINDS.book.minSize,
    max: WINDOW_KINDS.book.minSize,
  }),
  order: Object.freeze({
    micro: Object.freeze({ w: 280, h: 320 }),
    ultra: WINDOW_KINDS.order.minSize,
    compact: WINDOW_KINDS.order.minSize,
    normal: WINDOW_KINDS.order.minSize,
    spacious: WINDOW_KINDS.order.minSize,
    relaxed: WINDOW_KINDS.order.minSize,
    max: WINDOW_KINDS.order.minSize,
  }),
});

const withoutRateTable = (table: DensityMinSizes): DensityMinSizes => Object.freeze({
  micro: withoutRate(table.micro),
  ultra: withoutRate(table.ultra),
  compact: withoutRate(table.compact),
  normal: withoutRate(table.normal),
  spacious: withoutRate(table.spacious),
  relaxed: withoutRate(table.relaxed),
  max: withoutRate(table.max),
});

const LADDER_RATE_HIDDEN_MIN_SIZES: Readonly<Record<LadderKind, DensityMinSizes>> = Object.freeze({
  book: withoutRateTable(LADDER_DENSITY_MIN_SIZES.book),
  order: LADDER_DENSITY_MIN_SIZES.order,
});

export const contentMinSize = (kind: WindowKind, rateHidden = false, ladderDensity: Density = "normal"): WindowKindSpec["minSize"] => {
  if (kind === "book" || kind === "order") {
    return (rateHidden ? LADDER_RATE_HIDDEN_MIN_SIZES : LADDER_DENSITY_MIN_SIZES)[kind][ladderDensity];
  }
  return WINDOW_KINDS[kind].minSize;
};
