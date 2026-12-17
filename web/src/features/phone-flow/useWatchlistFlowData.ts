import { useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { displayOrder } from "../../lib/watchlist";
import { quoteBook } from "../../stores/realtime";
import { useWatchlists } from "../../stores/watchlist";
import { type WatchMicroEntry, watchMicroBook } from "../../stores/watchMicro";
import { capFlowSymbols } from "./flowModel";

export interface WatchlistFlowData {
  readonly symbols: readonly SymbolCode[];
  readonly microBySymbol: ReadonlyMap<SymbolCode, WatchMicroEntry>;
  readonly turnoverBySymbol: ReadonlyMap<SymbolCode, number>;
}

interface WatchlistFlowMaps {
  readonly microBySymbol: ReadonlyMap<SymbolCode, WatchMicroEntry>;
  readonly turnoverBySymbol: ReadonlyMap<SymbolCode, number>;
}

const EMPTY_MAPS: WatchlistFlowMaps = {
  microBySymbol: new Map(),
  turnoverBySymbol: new Map(),
};

function snapshotFlowMaps(symbols: readonly SymbolCode[], leaseQuotes: boolean): WatchlistFlowMaps {
  const microBySymbol = new Map<SymbolCode, WatchMicroEntry>();
  const turnoverBySymbol = new Map<SymbolCode, number>();
  for (const code of symbols) {
    const entry = watchMicroBook.get(code);
    if (entry.programNetMillionWon !== undefined || entry.whaleNetMillionWon !== undefined) {
      microBySymbol.set(code, entry);
    }
    if (leaseQuotes) {
      const traded = quoteBook.get(code).quote?.tradedMillionWon;
      if (traded !== undefined) turnoverBySymbol.set(code, traded);
    }
  }
  return { microBySymbol, turnoverBySymbol };
}

export function useWatchlistFlowData(options: {
  readonly live: boolean;
  readonly leaseQuotes: boolean;
}): WatchlistFlowData {
  const { live, leaseQuotes } = options;
  const lists = useWatchlists();
  const ordered = useMemo(() => [...new Set(lists.flatMap((list) => displayOrder(list)))], [lists]);
  const symbols = useMemo(() => capFlowSymbols(ordered), [ordered]);

  const [maps, setMaps] = useState<WatchlistFlowMaps>(() => snapshotFlowMaps(symbols, leaseQuotes));
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!live || symbols.length === 0) {
      setMaps(EMPTY_MAPS);
      return;
    }

    const flush = () => {
      rafRef.current = null;
      setMaps(snapshotFlowMaps(symbols, leaseQuotes));
    };

    const schedule = () => {
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(flush);
    };

    const releaseMicro = watchMicroBook.lease(symbols);
    const releaseQuotes = leaseQuotes ? quoteBook.lease(symbols) : null;
    const unsubs: (() => void)[] = [];
    for (const code of symbols) {
      unsubs.push(watchMicroBook.subscribe(code, schedule));
      if (leaseQuotes) unsubs.push(quoteBook.subscribe(code, schedule));
    }
    flush();

    return () => {
      releaseMicro();
      releaseQuotes?.();
      for (const stop of unsubs) stop();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [live, leaseQuotes, symbols]);

  return {
    symbols,
    microBySymbol: maps.microBySymbol,
    turnoverBySymbol: maps.turnoverBySymbol,
  };
}
