import { createPortal } from "react-dom";
import { useMarketIndex } from "../../session/marketOverview";
import { useTopbarSlotStore } from "../../stores/topbarSlot";
import { MARKET_LABEL } from "../market-page/derivedFormat";
import { formatLevel, signedRate, toneOf } from "../market-page/marketFormat";

export function TopbarIndex({ shown }: { readonly shown: boolean }) {
  const slot = useTopbarSlotStore((s) => s.slot);
  const part = useMarketIndex("kospi", { enabled: shown }).data?.index;
  if (!shown || slot === null || part?.status !== "ok") return null;
  const tone = toneOf(part.value.changeRate);
  return createPortal(
    <span className="topbar-index num" data-testid="topbar-index">
      <span>{MARKET_LABEL.kospi}</span>
      <b data-tone={tone}>{formatLevel(part.value.level)}</b>
      <span data-tone={tone}>{signedRate(part.value.changeRate)}</span>
    </span>,
    slot,
  );
}
