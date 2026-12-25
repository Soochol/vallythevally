import type { EtfPremiumRow } from "../../../api/generated/EtfPremiumRow";
import { flowGroupNameOf } from "./flowGroups";

export type PremiumScope = "all" | "domestic" | "abroad";

const PLOT_LIMIT_BPS = 200;
export const NOTABLE_BPS = 30;
const SIDE_ROOM = 30;
const SMALLEST_RADIUS = 1.7;
const LARGEST_RADIUS = 22;
const DOT_GAP = 0.6;
const SHRINK_STEP = 0.88;
const SMALLEST_SHRINK = 0.05;
const STEP = 1.4;
const BUCKET = LARGEST_RADIUS * 2 + 1;

export const tradesAbroad = (name: string): boolean => /합성|\(H\)|\bH\)/.test(name) || flowGroupNameOf(name) === "해외 주식";

export const inScope = (rows: readonly EtfPremiumRow[], scope: PremiumScope): EtfPremiumRow[] => rows.filter((row) => scope === "all" || tradesAbroad(row.name) === (scope === "abroad"));

export interface PremiumDot {
  readonly row: EtfPremiumRow;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

export const premiumX = (bps: number, width: number): number => width / 2 + (Math.max(-PLOT_LIMIT_BPS, Math.min(PLOT_LIMIT_BPS, bps)) / PLOT_LIMIT_BPS) * (width / 2 - SIDE_ROOM);

function placeDots(rows: readonly EtfPremiumRow[], width: number, height: number, shrink: number): PremiumDot[] | null {
  const largestCap = Math.max(1, ...rows.map((row) => row.marketCapWon));
  const buckets = new Map<number, PremiumDot[]>();
  const dots: PremiumDot[] = [];
  for (const row of rows.toSorted((a, b) => b.marketCapWon - a.marketCapWon)) {
    const radius = Math.max(SMALLEST_RADIUS, Math.sqrt(row.marketCapWon / largestCap) * LARGEST_RADIUS) * shrink;
    const x = premiumX(row.premiumBps, width);
    const bucket = Math.floor(x / BUCKET);
    const near = [bucket - 1, bucket, bucket + 1].flatMap((key) => buckets.get(key) ?? []);
    const reach = height / 2 - radius;
    const free = (y: number) => near.every((dot) => (dot.x - x) ** 2 + (dot.y - y) ** 2 >= (dot.radius + radius + DOT_GAP) ** 2);
    const y = Array.from({ length: Math.floor(reach / STEP) * 2 + 1 }, (_, step) => (step % 2 === 0 ? -1 : 1) * Math.ceil(step / 2) * STEP).find(free);
    if (y === undefined) return null;
    const dot = { row, x, y, radius };
    buckets.set(bucket, [...(buckets.get(bucket) ?? []), dot]);
    dots.push(dot);
  }
  return dots;
}

export function placePremiumDots(rows: readonly EtfPremiumRow[], width: number, height: number): PremiumDot[] {
  for (let shrink = 1; shrink > SMALLEST_SHRINK; shrink *= SHRINK_STEP) {
    const dots = placeDots(rows, width, height, shrink);
    if (dots !== null) return dots;
  }
  return [];
}

export const premiumText = (bps: number): string => (bps === 0 ? "순자산가치와 같음" : `순자산가치보다 ${(Math.abs(bps) / 100).toFixed(2)}% ${bps > 0 ? "비쌈" : "쌈"}`);
