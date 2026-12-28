import { useCallback, useEffect, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { ListRowAction } from "../list/listKeys";

export const KEY_ORDER_HOLD_MS = 3_000;

export interface WhaleRowRef {
  readonly symbol: SymbolCode;
  readonly eventId: number | null;
}

export function whaleRowIndex(rows: readonly WhaleRowRef[], picked: WhaleRowRef | null, symbol: SymbolCode | null): number {
  if (symbol === null) return -1;
  const exact = picked?.symbol === symbol ? rows.findIndex((row) => row.symbol === symbol && row.eventId === picked.eventId) : -1;
  return exact >= 0 ? exact : rows.findIndex((row) => row.symbol === symbol);
}

export function nextWhaleRow(rows: readonly WhaleRowRef[], action: ListRowAction, at: number, singleSymbol = false): WhaleRowRef | null {
  const last = rows.length - 1;
  if (last < 0) return null;
  if (action === "home") return at === 0 ? null : rows[0]!;
  if (action === "end") return at === last ? null : rows[last]!;
  const step = action === "down" ? 1 : -1;
  const current = rows[at];
  if (current === undefined) return rows[step === 1 ? 0 : last]!;
  let next = at + step;
  while (!singleSymbol && rows[next]?.symbol === current.symbol) next += step;
  return rows[next] ?? null;
}

interface HeldOrder {
  readonly view: string;
  readonly symbols: readonly SymbolCode[];
}

export interface OrderHold {
  readonly symbols: readonly SymbolCode[] | null;
  holdForPointer(symbols: readonly SymbolCode[]): void;
  releasePointer(): void;
  holdForKeys(symbols: readonly SymbolCode[]): void;
  holdForMenu(symbols: readonly SymbolCode[]): void;
  releaseMenu(): void;
}

export function useOrderHold(view: string): OrderHold {
  const [pointer, setPointer] = useState<HeldOrder | null>(null);
  const [keys, setKeys] = useState<HeldOrder | null>(null);
  const [menu, setMenu] = useState<HeldOrder | null>(null);
  const keysTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(keysTimer.current), []);

  const holdForPointer = useCallback((symbols: readonly SymbolCode[]) => setPointer({ view, symbols }), [view]);
  const releasePointer = useCallback(() => setPointer(null), []);
  const holdForKeys = useCallback((symbols: readonly SymbolCode[]) => {
    setKeys({ view, symbols });
    clearTimeout(keysTimer.current);
    keysTimer.current = setTimeout(() => setKeys(null), KEY_ORDER_HOLD_MS);
  }, [view]);

  const holdForMenu = useCallback((symbols: readonly SymbolCode[]) => setMenu({ view, symbols }), [view]);
  const releaseMenu = useCallback(() => setMenu(null), []);

  const symbols = [menu, keys, pointer].find((held) => held?.view === view)?.symbols ?? null;
  return { symbols, holdForPointer, releasePointer, holdForKeys, holdForMenu, releaseMenu };
}
