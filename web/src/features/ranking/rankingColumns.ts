import type { Ranking } from "../../api/generated/Ranking";
import type { RankingFigures } from "../../api/generated/RankingFigures";
import type { RankingRow } from "../../api/generated/RankingRow";
import { LIST_COLUMN_GAP, LIST_EDGE, LIST_MARK_WIDTH, LIST_PRICE_WIDTH } from "../list/listRow";
import { LIST_LINE_WIDTH } from "../../layout/listMetrics";
import {
  type Cell,
  DASH,
  eokCell,
  percentCell,
  priceCell,
  rateCell,
  sharesCell,
  signedEokCell,
  signedSharesCell,
  signedWonCell,
} from "./rankingFormat";

export interface Column {
  key: string;
  label: string;
  rate: boolean;
  cell(row: RankingRow): Cell;
}

interface ColumnWidth {
  readonly tight: number;
  readonly roomy: number;
}

const GAP_WIDTH: ColumnWidth = { tight: 6, roomy: LIST_COLUMN_GAP };
const RANK_WIDTH: ColumnWidth = { tight: 24, roomy: 28 };
const LINE_WIDTH: ColumnWidth = { tight: 40, roomy: LIST_LINE_WIDTH };
const QUOTE_WIDTH: ColumnWidth = { tight: 70, roomy: LIST_PRICE_WIDTH };
const TIGHT_TABLE_PX = 266;
const ROOMY_TABLE_PX = 306;

const fluidWidth = ({ tight, roomy }: ColumnWidth): string =>
  `${tight}px + ${(roomy - tight) / (ROOMY_TABLE_PX - TIGHT_TABLE_PX)} * clamp(0px, 100cqw - ${TIGHT_TABLE_PX}px, ${ROOMY_TABLE_PX - TIGHT_TABLE_PX}px)`;

export const RANKING_GAP = `calc(${fluidWidth(GAP_WIDTH)})`;
export const RANKING_COLUMN = Object.freeze({
  rank: fluidWidth(RANK_WIDTH),
  mark: `${LIST_MARK_WIDTH}px`,
  line: fluidWidth(LINE_WIDTH),
  extra: `${LIST_PRICE_WIDTH}px`,
  quote: fluidWidth(QUOTE_WIDTH),
});

type FiguresOf<K extends RankingFigures["kind"]> = Extract<RankingFigures, { kind: K }>;

type Shape = "rate" | "figure";

function figure<K extends RankingFigures["kind"]>(kind: K, key: string, label: string, cell: (figures: FiguresOf<K>) => Cell, shape: Shape = "figure"): Column {
  return { key, label, rate: shape === "rate", cell: (row) => (row.figures.kind === kind ? cell(row.figures as FiguresOf<K>) : DASH) };
}

const PRICE: Column = { key: "price", label: "현재가", rate: false, cell: (row) => priceCell(row.price) };
const RATE: Column = { key: "changeRate", label: "등락률", rate: true, cell: (row) => rateCell(row.changeRate) };

const NET_AMOUNTS = [
  figure("netAmounts", "net", "순매수", (f) => signedEokCell(f.net)),
  figure("netAmounts", "buy", "매수", (f) => eokCell(f.buy)),
  figure("netAmounts", "sell", "매도", (f) => eokCell(f.sell)),
];
const NET_QUANTITIES = [
  figure("netQuantities", "net", "순매수", (f) => signedSharesCell(f.net)),
  figure("netQuantities", "buy", "매수", (f) => sharesCell(f.buy)),
  figure("netQuantities", "sell", "매도", (f) => sharesCell(f.sell)),
];

export function columnsFor(ranking: Ranking): readonly Column[] {
  switch (ranking.kind) {
    case "tradeAmount":
      return [PRICE, RATE, figure("tradeAmount", "tradeAmount", "거래대금", (f) => eokCell(f.tradeAmount)), figure("tradeAmount", "volume", "거래량", (f) => sharesCell(f.volume))];
    case "tradeVolume":
      return [
        PRICE,
        RATE,
        figure("tradeVolume", "volume", "거래량", (f) => sharesCell(f.volume)),
        figure("tradeVolume", "previousDayVolumeRate", "전일비", (f) => (f.previousDayVolumeRate === null ? DASH : percentCell(f.previousDayVolumeRate))),
      ];
    case "turnover":
      return [PRICE, RATE, figure("turnover", "turnoverRate", "회전율", (f) => percentCell(f.turnoverRate)), figure("turnover", "volume", "거래량", (f) => sharesCell(f.volume))];
    case "volumeSurge":
      return [
        PRICE,
        RATE,
        figure("volumeSurge", "surgeRate", "급증률", (f) => percentCell(f.surgeRate)),
        figure("volumeSurge", "surgeVolume", "급증량", (f) => sharesCell(f.surgeVolume)),
        figure("volumeSurge", "volume", "현재 거래량", (f) => sharesCell(f.volume)),
      ];
    case "gainers":
    case "losers":
      return [PRICE, RATE, figure("movers", "priceChange", "전일대비", (f) => signedWonCell(f.priceChange)), figure("movers", "volume", "거래량", (f) => sharesCell(f.volume))];
    case "expected":
      return [
        figure("expected", "expectedPrice", "예상체결가", (f) => priceCell(f.expectedPrice)),
        figure("expected", "expectedChangeRate", "예상 등락률", (f) => rateCell(f.expectedChangeRate), "rate"),
        figure("expected", "expectedVolume", "예상체결량", (f) => sharesCell(f.expectedVolume)),
      ];
    case "investorNetBuy":
      return [PRICE, RATE, ...(ranking.unit === "quantity" ? NET_QUANTITIES : NET_AMOUNTS)];
    case "foreignStreak":
      return [
        PRICE,
        figure("foreignStreak", "netD1", "D-1", (f) => signedSharesCell(f.netD1)),
        figure("foreignStreak", "netD2", "D-2", (f) => signedSharesCell(f.netD2)),
        figure("foreignStreak", "netD3", "D-3", (f) => signedSharesCell(f.netD3)),
        figure("foreignStreak", "netTotal", "합계", (f) => signedSharesCell(f.netTotal)),
        figure("foreignStreak", "limitExhaustionRate", "한도소진율", (f) => percentCell(f.limitExhaustionRate)),
      ];
    case "program":
      return [PRICE, RATE, ...NET_AMOUNTS];
    case "bidAskBalance":
      return [
        PRICE,
        figure("bidAskBalance", "totalSellRemaining", "총매도잔량", (f) => sharesCell(f.totalSellRemaining)),
        figure("bidAskBalance", "totalBuyRemaining", "총매수잔량", (f) => sharesCell(f.totalBuyRemaining)),
        figure("bidAskBalance", "netBuyRemaining", "순매수잔량", (f) => signedSharesCell(f.netBuyRemaining)),
        figure("bidAskBalance", "buyRatio", "매도 대비 매수", (f) => percentCell(f.buyRatio)),
      ];
    case "creditRatio":
      return [PRICE, RATE, figure("creditRatio", "creditRatio", "신용비율", (f) => percentCell(f.creditRatio)), figure("creditRatio", "volume", "거래량", (f) => sharesCell(f.volume))];
    case "mostViewed":
      return [
        figure("mostViewed", "referencePrice", "기준 시점 가격", (f) => priceCell(f.referencePrice)),
        figure("mostViewed", "changeFromReferenceRate", "기준가 대비", (f) => rateCell(f.changeFromReferenceRate), "rate"),
      ];
  }
}

const PRIMARY: Readonly<Record<Ranking["kind"], string>> = Object.freeze({
  tradeAmount: "tradeAmount",
  tradeVolume: "volume",
  turnover: "turnoverRate",
  volumeSurge: "surgeRate",
  gainers: "changeRate",
  losers: "changeRate",
  expected: "expectedChangeRate",
  investorNetBuy: "net",
  foreignStreak: "netTotal",
  program: "net",
  bidAskBalance: "netBuyRemaining",
  creditRatio: "creditRatio",
  mostViewed: "changeFromReferenceRate",
});

const CHANGE_KEY = "priceChange";

export interface RankingLine {
  readonly price: Column;
  readonly basis: Column;
  readonly support: Column | null;
  readonly rest: readonly Column[];
}

export function rankingLine(ranking: Ranking): RankingLine {
  const [price, ...others] = columnsFor(ranking) as readonly [Column, ...Column[]];
  const basis = others.find((column) => column.key === PRIMARY[ranking.kind]) ?? price;
  const support = others.find((column) => column !== basis && (basis.rate ? column.key === CHANGE_KEY : column.rate)) ?? null;
  return { price, basis, support, rest: others.filter((column) => column !== basis && column !== support) };
}

export type RankingPart = "rank" | "mark" | "line" | "extra" | "quote";

const NAME_FLOOR = 56;
const EXTRA_SHOWN_FROM = 480;
const DROP_ORDER: readonly RankingPart[] = ["extra", "mark", "line", "rank", "quote"];

export const extraColumn = ({ rest }: RankingLine): Column | null => rest.find((column) => column.key === "volume") ?? rest[0] ?? null;

function rankingRowWidth(parts: readonly RankingPart[], edgePx: number): number {
  const sides = [
    ...(parts.includes("mark") ? [LIST_MARK_WIDTH] : []),
    ...(parts.includes("rank") ? [RANK_WIDTH.tight] : []),
    ...(parts.includes("line") ? [LINE_WIDTH.tight] : []),
    ...(parts.includes("extra") ? [LIST_PRICE_WIDTH] : []),
    ...(parts.includes("quote") ? [QUOTE_WIDTH.tight] : []),
  ];
  return edgePx * 2 + NAME_FLOOR + sides.reduce((sum, width) => sum + width + GAP_WIDTH.tight, 0);
}

export function fitRankingParts(chosen: readonly RankingPart[], width: number, edgePx = LIST_EDGE): readonly RankingPart[] {
  let kept = chosen.filter((part) => part !== "extra" || width >= EXTRA_SHOWN_FROM);
  for (const part of DROP_ORDER) {
    if (rankingRowWidth(kept, edgePx) <= width) return kept;
    kept = kept.filter((candidate) => candidate !== part);
  }
  return kept;
}
