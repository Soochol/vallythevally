import type { ChangeDirection } from "../list/listRow";

export type PhoneDensity = "compact" | "normal" | "spacious";

export const PHONE_DENSITY_HEIGHT: Readonly<Record<PhoneDensity, number>> = {
  compact: 44,
  normal: 52,
  spacious: 60,
};

export const PHONE_DENSITY_LABELS: Readonly<Record<PhoneDensity, string>> = {
  compact: "촘촘",
  normal: "보통",
  spacious: "여유",
};

export type PhoneDirection = ChangeDirection;

export type SortDirection = "asc" | "desc";

export interface PhoneTableSort<K extends string = string> {
  readonly key: K;
  readonly direction: SortDirection;
}

export type ConsensusAxisKey = "whale" | "program" | "broker" | "etf" | "pressure";

export interface ConsensusAxisPoint {
  readonly key: ConsensusAxisKey;
  readonly label: string;
  readonly direction: PhoneDirection;
  readonly strength: number;
}

export interface MiniMapTile {
  readonly id: string;
  readonly label: string;
  readonly sublabel?: string;
  readonly weight: number;
  readonly changeRate: number;
  readonly direction?: PhoneDirection;
}

export const PHONE_MAX_QUOTE_SUBSCRIPTIONS = 24;
export const PHONE_VIRTUAL_OVERSCAN = 6;
export const PHONE_VIRTUAL_MAX_ROWS = 30;
export const PHONE_SPARKLINE_REFRESH_MS = 60_000;
