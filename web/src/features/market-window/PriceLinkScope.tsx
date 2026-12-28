import { createContext, type PointerEvent, type ReactNode, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { clearPointedPrice, pointedPrice, pointPrice, priceFromOtherWindow } from "../../stores/pointedPrice";

interface PriceLink {
  readonly windowId: WindowId;
  readonly code: SymbolCode;
}

const PriceLinkContext = createContext<PriceLink | null>(null);

export function PriceLinkScope({ windowId, code, children }: PriceLink & { readonly children: ReactNode }) {
  const link = useMemo<PriceLink>(() => ({ windowId, code }), [windowId, code]);
  useEffect(() => () => clearPointedPrice(windowId), [windowId, code]);
  return <PriceLinkContext.Provider value={link}>{children}</PriceLinkContext.Provider>;
}

export function usePriceLinked(price: number | null): boolean {
  const link = useContext(PriceLinkContext);
  return useSyncExternalStore(
    pointedPrice.subscribe,
    () => link !== null && price !== null && priceFromOtherWindow(pointedPrice.get(), link.windowId, link.code) === price,
    () => false,
  );
}

export interface PriceLinkSource {
  readonly onPointerOver: (event: PointerEvent<HTMLElement>) => void;
  readonly onPointerLeave: () => void;
}

function rowPriceOf(target: EventTarget): number | null {
  const row = target instanceof Element ? target.closest<HTMLElement>("[data-price]") : null;
  const price = Number(row?.dataset.price);
  return row !== null && Number.isFinite(price) && price > 0 ? price : null;
}

export function usePriceLinkSource(): PriceLinkSource | undefined {
  const link = useContext(PriceLinkContext);
  return useMemo(() => {
    if (link === null) return undefined;
    return {
      onPointerOver: (event) => {
        if (event.pointerType === "touch") return;
        const price = rowPriceOf(event.target);
        if (price === null) clearPointedPrice(link.windowId);
        else pointPrice(link.windowId, link.code, price, "quotes");
      },
      onPointerLeave: () => clearPointedPrice(link.windowId),
    };
  }, [link]);
}
