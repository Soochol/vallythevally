import { rearmPriceAlert, type RungAlert } from "../../stores/priceAlerts";
import { useSelectionStore } from "../../stores/selection";
import { NO_PRICE_TEXT, REFUSAL_TEXT } from "./alertText";
import { useCurrentPrice } from "./currentPrice";

export function RearmButton({ alert, className }: { readonly alert: RungAlert; readonly className: string }) {
  const last = useCurrentPrice(alert.code);
  const rearm = () => {
    if (last === null) return;
    const refusal = rearmPriceAlert(alert, last);
    if (refusal !== null) useSelectionStore.getState().showToast(REFUSAL_TEXT[refusal]);
  };
  return (
    <button type="button" className={className} disabled={last === null} title={last === null ? NO_PRICE_TEXT : undefined} onPointerDown={(event) => event.stopPropagation()} onClick={rearm}>
      다시 걸기
    </button>
  );
}
