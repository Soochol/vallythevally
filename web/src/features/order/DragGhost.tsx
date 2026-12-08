import { memo } from "react";
import { useStoreValue } from "../../lib/valueStore";
import { dragPill } from "./dragView";
import { dragSide } from "./orderRules";
import type { OrderDrag } from "./useOrderDrag";

export const DragGhost = memo(function DragGhost({ drag, bestAsk, bestBid }: { drag: OrderDrag; bestAsk: number | null; bestBid: number | null }) {
  const view = useStoreValue(drag.views, (current) => current);
  if (view === null) return null;
  const pill = dragPill(view, { ask: bestAsk, bid: bestBid });
  return (
    <div ref={drag.attachGhost} popover="manual" className="od-ghost" data-testid="order-ghost" data-side={dragSide(view.source)} data-tone={pill.tone}>
      <b>{pill.title}</b>
      {pill.detail !== null && <span>{pill.detail}</span>}
    </div>
  );
});
