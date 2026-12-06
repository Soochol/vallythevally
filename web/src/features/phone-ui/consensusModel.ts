import type { ConsensusAxisKey, ConsensusAxisPoint, PhoneDirection } from "./types";

export type SpoofingCostTier = "high" | "medium" | "low";

export const SPOOFING_COST_WORD: Readonly<Record<SpoofingCostTier, string>> = {
  high: "높음",
  medium: "중간",
  low: "낮음",
};

export const SPOOFING_COST_SHORT_LABEL: Readonly<Record<SpoofingCostTier, string>> = {
  high: "비용 높음",
  medium: "비용 중간",
  low: "비용 낮음",
};

export const SPOOFING_COST_LABEL: Readonly<Record<SpoofingCostTier, string>> = {
  high: "속이기 비용 높음",
  medium: "속이기 비용 중간",
  low: "속이기 비용 낮음",
};

export interface ConsensusAxisMeta {
  readonly key: ConsensusAxisKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly colorVar: string;
  readonly cost: SpoofingCostTier;
  readonly weight: number;
}

export const CONSENSUS_AXIS_META: Readonly<Record<ConsensusAxisKey, ConsensusAxisMeta>> = {
  whale: {
    key: "whale",
    label: "고래",
    shortLabel: "고래",
    colorVar: "--series-1",
    cost: "high",
    weight: 3,
  },
  program: {
    key: "program",
    label: "프로그램",
    shortLabel: "프로그",
    colorVar: "--series-2",
    cost: "high",
    weight: 3,
  },
  broker: {
    key: "broker",
    label: "외국계 창구",
    shortLabel: "외국계",
    colorVar: "--series-3",
    cost: "medium",
    weight: 2,
  },
  etf: {
    key: "etf",
    label: "ETF",
    shortLabel: "ETF",
    colorVar: "--series-4",
    cost: "medium",
    weight: 2,
  },
  pressure: {
    key: "pressure",
    label: "체결 압력",
    shortLabel: "체결",
    colorVar: "--series-5",
    cost: "low",
    weight: 1,
  },
};

export function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value >= 1 ? 1 : value;
}

export function scaleSignalStrength(absValue: number, saturation: number, minActive = 0.25): number {
  if (!Number.isFinite(absValue) || absValue <= 0) return 0;
  return Math.max(minActive, clamp01(absValue / saturation));
}

export function resolveConsensusCostTier(aligned: readonly ConsensusAxisPoint[]): SpoofingCostTier {
  if (aligned.some((axis) => CONSENSUS_AXIS_META[axis.key].cost === "high")) return "high";
  if (aligned.some((axis) => CONSENSUS_AXIS_META[axis.key].cost === "medium")) return "medium";
  return "low";
}

export function formatConsensusSummary(
  dominant: PhoneDirection,
  alignedCount: number,
  crossConfirmed: boolean,
  costTier: SpoofingCostTier,
): string {
  if (crossConfirmed && dominant !== "flat") {
    const verb = dominant === "up" ? "매수" : "매도";
    return `5축 중 ${alignedCount} ${verb} · ${SPOOFING_COST_SHORT_LABEL[costTier]}`;
  }
  if (alignedCount === 1) {
    return `단일 축 · ${SPOOFING_COST_SHORT_LABEL[costTier]}`;
  }
  return "교차 대기";
}
