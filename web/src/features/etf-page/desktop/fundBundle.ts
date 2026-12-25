import type { EtfHolding } from "../../../api/generated/EtfHolding";
import { deviceStorage } from "../../../lib/deviceStorage";

const STORAGE_KEY = "vally.etfBundle";
export const MAX_BUNDLE_FUNDS = 4;
export const MAX_BUNDLE_MANWON = 1_000_000;
const FULL_WEIGHT_BPS = 10_000;

export interface BundledFund {
  readonly code: string;
  readonly manwon: number;
}

const isBundled = (value: unknown): value is BundledFund => {
  if (typeof value !== "object" || value === null || !("code" in value) || !("manwon" in value)) return false;
  return typeof value.code === "string" && typeof value.manwon === "number" && value.manwon >= 0 && value.manwon <= MAX_BUNDLE_MANWON;
};

export function parseBundle(text: string | null): readonly BundledFund[] {
  if (text === null) return [];
  try {
    const raw: unknown = JSON.parse(text);
    return Array.isArray(raw) ? raw.filter(isBundled).slice(0, MAX_BUNDLE_FUNDS) : [];
  } catch {
    return [];
  }
}

export const readBundle = (): readonly BundledFund[] => parseBundle(deviceStorage()?.getItem(STORAGE_KEY) ?? null);

export function keepBundle(bundle: readonly BundledFund[]): boolean {
  const storage = deviceStorage();
  if (storage === null) return false;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(bundle));
    return true;
  } catch {
    return false;
  }
}

export interface HeldStock {
  readonly code: string;
  readonly name: string;
  readonly manwon: number;
  readonly byFund: readonly number[];
}

export function heldStocks(bundle: readonly BundledFund[], holdingsOf: ReadonlyMap<string, readonly EtfHolding[]>): HeldStock[] {
  const stocks = new Map<string, { name: string; byFund: number[] }>();
  bundle.forEach(({ code, manwon }, index) => {
    for (const holding of holdingsOf.get(code) ?? []) {
      const stock = stocks.get(holding.code) ?? { name: holding.name, byFund: bundle.map(() => 0) };
      stock.byFund[index]! += (manwon * holding.weightBps) / FULL_WEIGHT_BPS;
      stocks.set(holding.code, stock);
    }
  });
  return [...stocks]
    .map(([code, { name, byFund }]) => ({ code, name, byFund, manwon: byFund.reduce((sum, won) => sum + won, 0) }))
    .filter((stock) => stock.manwon > 0)
    .toSorted((a, b) => b.manwon - a.manwon || a.code.localeCompare(b.code));
}
