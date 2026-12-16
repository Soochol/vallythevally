import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SymbolLogo } from "../api/generated/SymbolLogo";
import { fetchSymbolLogos, LOGOS_MAX_SYMBOLS } from "../api/symbolLogos";
import { isStockCode } from "../lib/symbol";

const GATHER_MS = 50;
export const LOGO_RETRY_DELAYS_MS: readonly number[] = [5_000, 30_000, 120_000];

const imageAddress = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;

export class SymbolLogoBook {
  private readonly images = new Map<SymbolCode, string>();
  private readonly asked = new Set<SymbolCode>();
  private readonly waiting = new Set<SymbolCode>();
  private readonly listeners = new Set<() => void>();
  private gathering = false;

  constructor(private readonly fetchLogos: (symbols: readonly SymbolCode[]) => Promise<SymbolLogo[]>) {}

  image(code: SymbolCode): string | null {
    return this.images.get(code) ?? null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  want(code: SymbolCode): void {
    if (!isStockCode(code) || this.asked.has(code)) return;
    this.asked.add(code);
    this.waiting.add(code);
    if (this.gathering) return;
    this.gathering = true;
    setTimeout(() => this.sendGathered(), GATHER_MS);
  }

  private sendGathered(): void {
    this.gathering = false;
    const symbols = [...this.waiting];
    this.waiting.clear();
    for (let start = 0; start < symbols.length; start += LOGOS_MAX_SYMBOLS) void this.load(symbols.slice(start, start + LOGOS_MAX_SYMBOLS), 0);
  }

  private async load(symbols: readonly SymbolCode[], failures: number): Promise<void> {
    let logos: SymbolLogo[];
    try {
      logos = await this.fetchLogos(symbols);
    } catch {
      const delay = LOGO_RETRY_DELAYS_MS[failures];
      if (delay !== undefined) setTimeout(() => void this.load(symbols, failures + 1), delay);
      return;
    }
    if (logos.length === 0) return;
    for (const { symbol, svg } of logos) this.images.set(symbol, imageAddress(svg));
    this.listeners.forEach((listener) => listener());
  }
}

const symbolLogos = new SymbolLogoBook(fetchSymbolLogos);

export function useSymbolLogo(code: SymbolCode): string | null {
  useEffect(() => symbolLogos.want(code), [code]);
  const subscribe = useCallback((listener: () => void) => symbolLogos.subscribe(listener), []);
  const current = () => symbolLogos.image(code);
  return useSyncExternalStore(subscribe, current, current);
}
