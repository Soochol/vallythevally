import { type RefObject, useEffect, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import type { ChartController } from "../../chart/ChartController";
import { type ChartPricePoint, priceLinkExtension } from "../../chart/priceLink";
import type { WindowId } from "../../layout/kinds";
import { createValueStore, type ValueStore } from "../../lib/valueStore";
import { clearPointedPrice, pointPrice } from "../../stores/pointedPrice";

export function usePriceLink(ctl: RefObject<ChartController | null>, { cellId, symbol, kind, enabled }: { readonly cellId: WindowId; readonly symbol: SymbolCode; readonly kind: SymbolKind | null; readonly enabled: boolean }): ValueStore<ChartPricePoint | null> {
  const [points] = useState(() => createValueStore<ChartPricePoint | null>(null));
  const kindRef = useRef(kind);
  kindRef.current = kind;
  useEffect(() => {
    const controller = ctl.current;
    if (!controller) return;
    return controller.attach(priceLinkExtension({
      symbolKind: () => kindRef.current,
      onPoint: (point) => {
        points.set(point);
        if (point === null || !enabled) clearPointedPrice(cellId);
        else pointPrice(cellId, symbol, point.price);
      },
    }));
  }, [ctl, points, cellId, symbol, enabled]);
  return points;
}
