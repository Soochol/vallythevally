import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SymbolLogo } from "../api/generated/SymbolLogo";
import { ApiRequestError } from "../api/http";
import { isTerminalError } from "../api/retry";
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
  private gatherTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly retryTimers = new Set<ReturnType<typeof setTimeout>>();
  private generation = 0;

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
    if (this.gatherTimer !== null) return;
    this.gatherTimer = setTimeout(() => {
      this.gatherTimer = null;
      this.sendGathered();
    }, GATHER_MS);
  }

  clear(): void {
    this.generation += 1;
    if (this.gatherTimer !== null) {
      clearTimeout(this.gatherTimer);
      this.gatherTimer = null;
    }
    for (const timer of this.retryTimers) clearTimeout(timer);
    this.retryTimers.clear();
    this.images.clear();
    this.asked.clear();
    this.waiting.clear();
  }

  private sendGathered(): void {
    const symbols = [...this.waiting];
    this.waiting.clear();
    const generation = this.generation;
    for (let start = 0; start < symbols.length; start += LOGOS_MAX_SYMBOLS) void this.load(symbols.slice(start, start + LOGOS_MAX_SYMBOLS), 0, generation);
  }

  private async load(symbols: readonly SymbolCode[], failures: number, generation: number): Promise<void> {
    let logos: SymbolLogo[];
    try {
      logos = await this.fetchLogos(symbols);
    } catch (error) {
      if (generation !== this.generation) return;
      if (error instanceof ApiRequestError && error.code === "signed_out") for (const symbol of symbols) this.asked.delete(symbol);
      if (isTerminalError(error)) return;
      const delay = LOGO_RETRY_DELAYS_MS[failures];
      if (delay !== undefined) {
        const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
          this.retryTimers.delete(timer);
          void this.load(symbols, failures + 1, generation);
        }, delay);
        this.retryTimers.add(timer);
      }
      return;
    }
    if (generation !== this.generation) return;
    if (logos.length === 0) return;
    for (const { symbol, svg } of logos) this.images.set(symbol, imageAddress(svg));
    this.listeners.forEach((listener) => listener());
  }
}

export const symbolLogos = new SymbolLogoBook(fetchSymbolLogos);

export function useSymbolLogo(code: SymbolCode): string | null {
  useEffect(() => symbolLogos.want(code), [code]);
  const subscribe = useCallback((listener: () => void) => symbolLogos.subscribe(listener), []);
  const current = () => symbolLogos.image(code);
  return useSyncExternalStore(subscribe, current, current);
}
