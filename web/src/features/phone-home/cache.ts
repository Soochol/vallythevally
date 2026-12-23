import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import type { ConsensusAxisKey, ConsensusAxisPoint, PhoneDirection } from "../phone-ui/types";
import {
  HOME_MOVER_LIMIT,
  type HomeIndexCardModel,
  type HomeMoverCardModel,
  type HomePrimaryIndexId,
  type HomeSnapshot,
  type SpoofingCostTier,
} from "./types";

export const HOME_SNAPSHOT_KEY = "vally.phone.home.snapshot.v1";

const MAX_INDEX_CARDS = 2;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

function isPhoneDirection(value: unknown): value is PhoneDirection {
  return value === "up" || value === "down" || value === "flat";
}

function isHomeIndexId(value: unknown): value is HomePrimaryIndexId {
  return value === "kospi" || value === "kosdaq";
}

function isMarketOverviewPhase(value: unknown): value is MarketOverviewPhase {
  return value === "closed" || value === "preMarket" || value === "regular" || value === "afterMarket";
}

function isSpoofingCostTier(value: unknown): value is SpoofingCostTier {
  return value === "high" || value === "medium" || value === "low";
}

function isConsensusAxisKey(value: unknown): value is ConsensusAxisKey {
  return value === "whale" || value === "program" || value === "broker" || value === "etf" || value === "pressure";
}

function parseIndexCard(raw: unknown): HomeIndexCardModel | null {
  if (!isRecord(raw)) return null;
  if (!isHomeIndexId(raw.id)) return null;
  if (typeof raw.symbol !== "string") return null;
  if (typeof raw.name !== "string" || raw.name.trim() === "") return null;
  if (!isNullableNumber(raw.level) || !isNullableNumber(raw.changeRate)) return null;
  if (!isPhoneDirection(raw.direction)) return null;
  return {
    id: raw.id,
    symbol: raw.symbol,
    name: raw.name,
    level: raw.level,
    changeRate: raw.changeRate,
    direction: raw.direction,
  };
}

function parseAxisPoint(raw: unknown): ConsensusAxisPoint | null {
  if (!isRecord(raw)) return null;
  if (!isConsensusAxisKey(raw.key)) return null;
  if (typeof raw.label !== "string" || raw.label.trim() === "") return null;
  if (!isPhoneDirection(raw.direction)) return null;
  if (!isFiniteNumber(raw.strength)) return null;
  return {
    key: raw.key,
    label: raw.label,
    direction: raw.direction,
    strength: Math.max(0, Math.min(1, raw.strength)),
  };
}

function parseMoverCard(raw: unknown): HomeMoverCardModel | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.symbol !== "string" || raw.symbol.trim() === "") return null;
  if (typeof raw.name !== "string" || raw.name.trim() === "") return null;
  if (!isNullableNumber(raw.price) || !isNullableNumber(raw.changeRate)) return null;
  if (!isPhoneDirection(raw.direction)) return null;
  if (!Array.isArray(raw.axes) || raw.axes.length > 5) return null;
  const axes: ConsensusAxisPoint[] = [];
  for (const item of raw.axes) {
    const parsed = parseAxisPoint(item);
    if (parsed === null) return null;
    axes.push(parsed);
  }
  if (typeof raw.evidenceText !== "string") return null;
  if (typeof raw.consensusSummary !== "string") return null;
  if (!isSpoofingCostTier(raw.costTier)) return null;
  if (typeof raw.crossConfirmed !== "boolean") return null;
  return {
    symbol: raw.symbol,
    name: raw.name,
    price: raw.price,
    changeRate: raw.changeRate,
    direction: raw.direction,
    axes,
    evidenceText: raw.evidenceText,
    consensusSummary: raw.consensusSummary,
    costTier: raw.costTier,
    crossConfirmed: raw.crossConfirmed,
  };
}

export function parseHomeSnapshot(raw: unknown): HomeSnapshot | null {
  if (!isRecord(raw)) return null;
  if (raw.version !== 1 || !isFiniteNumber(raw.savedAt)) return null;
  if (!Array.isArray(raw.indices) || raw.indices.length === 0 || raw.indices.length > MAX_INDEX_CARDS) return null;
  const indices: HomeIndexCardModel[] = [];
  for (const item of raw.indices) {
    const parsed = parseIndexCard(item);
    if (parsed === null) return null;
    indices.push(parsed);
  }

  if (raw.phase !== null && !isMarketOverviewPhase(raw.phase)) return null;

  if (!Array.isArray(raw.movers) || raw.movers.length > HOME_MOVER_LIMIT) return null;
  const movers: HomeMoverCardModel[] = [];
  for (const item of raw.movers) {
    const parsed = parseMoverCard(item);
    if (parsed === null) return null;
    movers.push(parsed);
  }

  return {
    version: 1,
    savedAt: raw.savedAt,
    indices,
    phase: raw.phase,
    movers,
  };
}

export function readHomeSnapshot(): HomeSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const text = window.localStorage.getItem(HOME_SNAPSHOT_KEY);
    if (!text) return null;
    return parseHomeSnapshot(JSON.parse(text));
  } catch {
    return null;
  }
}

export function writeHomeSnapshot(snapshot: HomeSnapshot): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(HOME_SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    return;
  }
}
