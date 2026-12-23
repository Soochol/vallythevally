import type { IndexSeries } from "../../api/generated/IndexSeries";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import type { ConsensusAxisPoint, PhoneDirection, SpoofingCostTier } from "../phone-ui";
export type { SpoofingCostTier };

export const HOME_MAX_LIVE_SUBSCRIPTIONS = 12;
export const HOME_WATCH_PREVIEW_LIMIT = 5;
export const HOME_MOVER_LIMIT = 3;
export const HOME_CANDIDATE_LIMIT = 24;

export const HOME_INDEX_SERIES = ["kospi", "kosdaq"] as const satisfies readonly IndexSeries[];
export const HOME_INDEX_SYMBOLS = ["IDX:001", "IDX:101"] as const satisfies readonly SymbolCode[];

export type HomePrimaryIndexId = "kospi" | "kosdaq";

export type HomeConnectionBadge =
  | { readonly kind: "live"; readonly label: string }
  | { readonly kind: "delayed"; readonly label: string }
  | { readonly kind: "offline"; readonly label: string };

export interface HomeIndexCardModel {
  readonly id: HomePrimaryIndexId;
  readonly symbol: SymbolCode;
  readonly name: string;
  readonly level: number | null;
  readonly changeRate: number | null;
  readonly direction: PhoneDirection;
}

export interface HomeWatchPreviewRow {
  readonly symbol: SymbolCode;
  readonly name: string;
  readonly kind?: SymbolKind;
  readonly quote: Quote | null;
  readonly tradedMillionWon: number | null;
  readonly signalText: string | null;
  readonly price: number | null;
  readonly changeRate: number | null;
  readonly direction: PhoneDirection;
  readonly crossConfirmed: boolean;
}

export interface HomeMoverCardModel {
  readonly symbol: SymbolCode;
  readonly name: string;
  readonly price: number | null;
  readonly changeRate: number | null;
  readonly direction: PhoneDirection;
  readonly axes: readonly ConsensusAxisPoint[];
  readonly evidenceText: string;
  readonly consensusSummary: string;
  readonly costTier: SpoofingCostTier;
  readonly crossConfirmed: boolean;
}

export interface HomeSnapshot {
  readonly version: 1;
  readonly savedAt: number;
  readonly indices: readonly HomeIndexCardModel[];
  readonly phase: MarketOverviewPhase | null;
  readonly movers: readonly HomeMoverCardModel[];
}
