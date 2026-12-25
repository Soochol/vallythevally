import { type RefObject, useEffect, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import type { ChartController } from "../../chart/ChartController";
import { type ChartPricePoint, priceLinkExtension, type PriceLinkHandle } from "../../chart/priceLink";
import type { WindowId } from "../../layout/kinds";
import { createValueStore, type ValueStore } from "../../lib/valueStore";
import { clearPointedPrice, pointedPrice, pointPrice, priceFromOtherWindow } from "../../stores/pointedPrice";

export function usePriceLink(ctl: RefObject<ChartController | null>, { cellId, symbol, kind, enabled }: { readonly cellId: WindowId; readonly symbol: SymbolCode; readonly kind: SymbolKind | null; readonly enabled: boolean }): ValueStore<ChartPricePoint | null> {
  const [points] = useState(() => createValueStore<ChartPricePoint | null>(null));
  const kindRef = useRef(kind);
  kindRef.current = kind;
  useEffect(() => {
    const controller = ctl.current;
    if (!controller) return;
    let handle: PriceLinkHandle | null = null;
    const detach = controller.attach(priceLinkExtension({
      symbolKind: () => kindRef.current,
      onPoint: (point) => {
        points.set(point);
        if (point === null || !enabled) clearPointedPrice(cellId);
        else pointPrice(cellId, symbol, point.price);
      },
    }, (ready) => { handle = ready; }));
    if (!enabled) return detach;
    let shown: number | null = null;
    const show = () => {
      const price = priceFromOtherWindow(pointedPrice.get(), cellId, symbol);
      if (price === shown) return;
      shown = price;
      handle?.show(price);
    };
    show();
    const stop = pointedPrice.subscribe(show);
    return () => {
      stop();
      detach();
    };
  }, [ctl, points, cellId, symbol, enabled]);
  return points;
}
