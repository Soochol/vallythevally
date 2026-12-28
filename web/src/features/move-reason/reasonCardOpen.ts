import { type Dispatch, type SetStateAction, useCallback, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";

export type ReasonCardOpen = "closed" | "hovered" | "pinned";

export function useReasonCardOpen(symbol: SymbolCode): readonly [ReasonCardOpen, Dispatch<SetStateAction<ReasonCardOpen>>] {
  const [held, setHeld] = useState<{ readonly symbol: SymbolCode; readonly open: ReasonCardOpen }>({ symbol, open: "closed" });
  if (held.symbol !== symbol) setHeld({ symbol, open: "closed" });
  const setOpen = useCallback((next: SetStateAction<ReasonCardOpen>) => {
    setHeld((current) => {
      const open = typeof next === "function" ? next(current.open) : next;
      return open === current.open ? current : { ...current, open };
    });
  }, []);
  return [held.symbol === symbol ? held.open : "closed", setOpen];
}
