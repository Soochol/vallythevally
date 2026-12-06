import type { Market } from "../../api/generated/Market";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import type { BreadthShares } from "../market-page/breadth";
import type { Subject } from "../market-page/cumulativeLines";
import type { ConsensusAxisKey, ConsensusAxisPoint, MiniMapTile, PhoneDirection } from "../phone-ui/types";
import {
  HOME_MOVER_LIMIT,
  HOME_SECTOR_TILE_LIMIT,
  type HomeBreadthModel,
  type HomeIndexCardModel,
  type HomeIndexId,
  type HomeMoverCardModel,
  type HomeSnapshot,
  type HomeSubjectFlowRow,
  type SpoofingCostTier,
} from "./types";

export const HOME_SNAPSHOT_KEY = "vally.phone.home.snapshot.v1";

const MAX_SPARK_POINTS = 48;
const MAX_INDEX_CARDS = 8;
const MAX_SUBJECT_ROWS = 4;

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

function isHomeIndexId(value: unknown): value is HomeIndexId {
  return value === "kospi" || value === "kosdaq" || value === "kospi200" || value === "vkospi";
}

function isMarket(value: unknown): value is Market {
  return value === "kospi" || value === "kosdaq";
}

function isMarketOverviewPhase(value: unknown): value is MarketOverviewPhase {
  return value === "closed" || value === "preMarket" || value === "regular" || value === "afterMarket";
}

function isSubject(value: unknown): value is Subject {
  return value === "individual" || value === "foreign" || value === "institution" || value === "program";
}

function isSpoofingCostTier(value: unknown): value is SpoofingCostTier {
  return value === "high" || value === "medium" || value === "low";
}

function isConsensusAxisKey(value: unknown): value is ConsensusAxisKey {
  return value === "whale" || value === "program" || value === "broker" || value === "etf" || value === "pressure";
}

function parseBreadthShares(raw: unknown): BreadthShares | null {
  if (raw === null) return null;
  if (!isRecord(raw)) return null;
  if (!isFiniteNumber(raw.up) || !isFiniteNumber(raw.flat) || !isFiniteNumber(raw.down)) return null;
  return { up: raw.up, flat: raw.flat, down: raw.down };
}

function parseIndexCard(raw: unknown): HomeIndexCardModel | null {
  if (!isRecord(raw)) return null;
  if (!isHomeIndexId(raw.id)) return null;
  if (raw.symbol !== null && typeof raw.symbol !== "string") return null;
  if (typeof raw.name !== "string" || raw.name.trim() === "") return null;
  if (!isNullableNumber(raw.level) || !isNullableNumber(raw.changeRate)) return null;
  if (!isPhoneDirection(raw.direction)) return null;
  if (!Array.isArray(raw.spark) || raw.spark.length > MAX_SPARK_POINTS) return null;
  const spark: number[] = [];
  for (const point of raw.spark) {
    if (!isFiniteNumber(point)) return null;
    spark.push(point);
  }
  const prevClose = raw.prevClose === undefined ? undefined : isFiniteNumber(raw.prevClose) ? raw.prevClose : null;
  if (prevClose === null) return null;
  return {
    id: raw.id,
    symbol: raw.symbol,
    name: raw.name,
    level: raw.level,
    changeRate: raw.changeRate,
    direction: raw.direction,
    spark,
    prevClose,
  };
}

function parseBreadth(raw: unknown): HomeBreadthModel | null {
  if (!isRecord(raw)) return null;
  if (!isMarket(raw.market)) return null;
  if (!isNullableNumber(raw.rising) || !isNullableNumber(raw.flat) || !isNullableNumber(raw.falling)) return null;
  if (!isNullableNumber(raw.receivedAt)) return null;
  if (raw.phase !== null && !isMarketOverviewPhase(raw.phase)) return null;
  const shares = raw.shares === null ? null : parseBreadthShares(raw.shares);
  if (raw.shares !== null && shares === null) return null;
  return {
    market: raw.market,
    rising: raw.rising,
    flat: raw.flat,
    falling: raw.falling,
    shares,
    receivedAt: raw.receivedAt,
    phase: raw.phase,
  };
}

function parseSubjectRow(raw: unknown): HomeSubjectFlowRow | null {
  if (!isRecord(raw)) return null;
  if (!isSubject(raw.subject)) return null;
  if (typeof raw.label !== "string" || raw.label.trim() === "") return null;
  if (!isNullableNumber(raw.valueEok)) return null;
  if (!isPhoneDirection(raw.direction)) return null;
  return {
    subject: raw.subject,
    label: raw.label,
    valueEok: raw.valueEok,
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

function parseMiniMapTile(raw: unknown): MiniMapTile | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || raw.id === "") return null;
  if (typeof raw.label !== "string" || raw.label === "") return null;
  if (raw.sublabel !== undefined && typeof raw.sublabel !== "string") return null;
  if (!isFiniteNumber(raw.weight) || !isFiniteNumber(raw.changeRate)) return null;
  if (raw.direction !== undefined && !isPhoneDirection(raw.direction)) return null;
  return {
    id: raw.id,
    label: raw.label,
    ...(raw.sublabel === undefined ? {} : { sublabel: raw.sublabel }),
    weight: raw.weight,
    changeRate: raw.changeRate,
    ...(raw.direction === undefined ? {} : { direction: raw.direction }),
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

  const breadth = parseBreadth(raw.breadth);
  if (breadth === null) return null;

  if (!Array.isArray(raw.subjects) || raw.subjects.length > MAX_SUBJECT_ROWS) return null;
  const subjects: HomeSubjectFlowRow[] = [];
  for (const item of raw.subjects) {
    const parsed = parseSubjectRow(item);
    if (parsed === null) return null;
    subjects.push(parsed);
  }

  if (!Array.isArray(raw.movers) || raw.movers.length > HOME_MOVER_LIMIT) return null;
  const movers: HomeMoverCardModel[] = [];
  for (const item of raw.movers) {
    const parsed = parseMoverCard(item);
    if (parsed === null) return null;
    movers.push(parsed);
  }

  if (!Array.isArray(raw.sectorTiles) || raw.sectorTiles.length > HOME_SECTOR_TILE_LIMIT) return null;
  const sectorTiles: MiniMapTile[] = [];
  for (const item of raw.sectorTiles) {
    const parsed = parseMiniMapTile(item);
    if (parsed === null) return null;
    sectorTiles.push(parsed);
  }

  return {
    version: 1,
    savedAt: raw.savedAt,
    indices,
    breadth,
    subjects,
    movers,
    sectorTiles,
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
