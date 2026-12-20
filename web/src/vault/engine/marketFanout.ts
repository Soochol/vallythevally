import { MarketBatcher, type BatcherDeps, type BatcherTiming } from "./batcher";
import { joinMarketItems, skimMarketBatch, type MarketItemRef } from "./marketWire";
import type { AppPort, AppPortState } from "./serviceTypes";
import type { EngineCommandWire } from "./types";

export class MarketFanout {
  private appliedWants = JSON.stringify({ symbols: [], held: [], bookSymbols: [] });
  private marketFaults = 0;
  private readonly batcher: MarketBatcher;

  constructor(
    deps: BatcherDeps,
    private readonly epochNow: () => number,
    private readonly appPorts: ReadonlyMap<AppPort, AppPortState>,
  ) {
    this.batcher = new MarketBatcher(deps, (data, timing) => this.broadcast(data, timing));
  }

  faults(): number {
    return this.marketFaults;
  }

  clear(): void {
    this.batcher.clear();
  }

  push(batch: Uint8Array, timing?: BatcherTiming): void {
    const items = skimMarketBatch(batch);
    if (items === null) {
      this.marketFaults += 1;
      return;
    }
    this.batcher.push(items, timing);
  }

  syncWants(send: (command: EngineCommandWire) => void): void {
    const states = [...this.appPorts.values()];
    const shownFirst = [...states.filter((state) => !state.hidden), ...states.filter((state) => state.hidden)];
    const wanted = new Set([...shownFirst.flatMap((state) => state.windows), ...states.flatMap((state) => state.wants)]);
    const symbols = [...wanted];
    const held = [...new Set(states.flatMap((state) => state.held))].filter((symbol) => !wanted.has(symbol));
    const bookSymbols = [...new Set(states.flatMap((state) => state.bookSymbols))].filter((symbol) => wanted.has(symbol));
    const encoded = JSON.stringify({ symbols, held, bookSymbols });
    if (encoded !== this.appliedWants) {
      this.appliedWants = encoded;
      send({
        type: "want_symbols",
        symbols,
        ...(held.length > 0 ? { held } : {}),
        ...(bookSymbols.length > 0 ? { bookSymbols } : {}),
      });
    }
  }

  private broadcast(data: readonly MarketItemRef[], timing?: BatcherTiming): void {
    if (this.appPorts.size === 0 || data.length === 0) return;
    const MAX_WIRE_ITEMS = 0xffff;
    if (data.length > MAX_WIRE_ITEMS) {
      for (let at = 0; at < data.length; at += MAX_WIRE_ITEMS) {
        this.broadcastChunk(data.slice(at, at + MAX_WIRE_ITEMS), timing);
      }
      return;
    }
    this.broadcastChunk(data, timing);
  }

  private broadcastChunk(data: readonly MarketItemRef[], timing?: BatcherTiming): void {
    if (data.length === 1) {
      const symbol = data[0]!.symbol;
      const ports: { readonly port: AppPort; readonly measure: boolean }[] = [];
      for (const [port, state] of this.appPorts) {
        if (state.wantSet.has(symbol)) ports.push({ port, measure: state.measure });
      }
      if (ports.length > 0) this.sendGroup(data, ports, timing);
      return;
    }
    const groups = new Map<string, { readonly items: readonly MarketItemRef[]; readonly ports: { readonly port: AppPort; readonly measure: boolean }[] }>();
    for (const [port, state] of this.appPorts) {
      if (state.wantSet.size === 0) continue;
      const matched: MarketItemRef[] = [];
      let key = "";
      for (let i = 0; i < data.length; i += 1) {
        const item = data[i]!;
        if (!state.wantSet.has(item.symbol)) continue;
        matched.push(item);
        key = key === "" ? String(i) : `${key},${i}`;
      }
      if (matched.length === 0) continue;
      const allMatched = matched.length === data.length;
      const groupKey = allMatched ? "*" : key;
      let group = groups.get(groupKey);
      if (!group) {
        group = { items: allMatched ? data : matched, ports: [] };
        groups.set(groupKey, group);
      }
      group.ports.push({ port, measure: state.measure });
    }
    for (const group of groups.values()) this.sendGroup(group.items, group.ports, timing);
  }

  private sendGroup(items: readonly MarketItemRef[], ports: readonly { readonly port: AppPort; readonly measure: boolean }[], timing?: BatcherTiming): void {
    const encoded = joinMarketItems(items);
    const t3 = timing !== undefined && ports.some((entry) => entry.measure) ? this.epochNow() : undefined;
    for (let i = 0; i < ports.length; i += 1) {
      const { port, measure } = ports[i]!;
      const buffer = i < ports.length - 1 ? encoded.slice(0) : encoded;
      if (measure && timing !== undefined && t3 !== undefined) {
        port.postMessage({ type: "market_bin", buffer, timing: { t1: timing.t1, t2: timing.t2, t3 } }, [buffer]);
      } else {
        port.postMessage({ type: "market_bin", buffer }, [buffer]);
      }
    }
  }
}
