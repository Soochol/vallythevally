import type { ReactNode, RefObject } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { surfaceFor } from "../../chart/drawings/DrawingSurface";
import { rateFromLast } from "../../chart/priceLink";
import type { WindowId } from "../../layout/kinds";
import { formatPercent, formatPrice } from "../../lib/format";
import { clampPrice, stepPrice } from "../../lib/tick";
import { addPriceAlert, sideFrom } from "../../stores/priceAlerts";
import { useSelectionStore } from "../../stores/selection";
import { passVisitorGate } from "../../stores/visitorGate";
import { MenuGlyph } from "../menu/MenuGlyph";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { DropDivider } from "../overlay/SettingsDrop";
import { NO_PRICE_TEXT, REFUSAL_TEXT } from "../price-alerts/alertText";
import type { PriceDraft, PriceRequest } from "./chartOrder";
import { PriceStepper } from "./PriceStepper";
import type { ChartQuote } from "./useChartQuote";

interface Props {
  readonly cellId: WindowId;
  readonly code: SymbolCode;
  readonly name: string;
  readonly request: PriceRequest;
  readonly draft: PriceDraft;
  readonly quote: ChartQuote;
  readonly linesRoot: RefObject<HTMLDivElement | null>;
  readonly plusRoot: RefObject<HTMLDivElement | null>;
  readonly onPrice: (price: number) => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export function PricePopover({ cellId, code, name, request, draft, quote, linesRoot, plusRoot, onPrice, onClose, children }: Props) {
  const { price } = draft;
  const { last, bounds, rule } = quote;
  const rate = rateFromLast(price, last);
  const side = last === null ? null : sideFrom(price, last);
  const alertBlock = last === null ? NO_PRICE_TEXT : side === null ? REFUSAL_TEXT["same-price"] : undefined;
  const addAlert = () => {
    if (last === null || !passVisitorGate("settings")) return;
    const refusal = addPriceAlert({ code, name, price, last });
    if (refusal !== null) useSelectionStore.getState().showToast(REFUSAL_TEXT[refusal]);
    onClose();
  };
  const addLine = () => {
    if (passVisitorGate("drawing")) surfaceFor(cellId)?.placeHorizontalLineAtPrice(price);
    onClose();
  };
  return (
    <Popover
      solid
      data-drop=""
      data-size="small"
      role="dialog"
      aria-label="이 가격 주문"
      className="cpo-pop"
      anchorRect={() => request.anchor}
      isInside={(target) => (linesRoot.current?.contains(target) ?? false) || (plusRoot.current?.contains(target) ?? false)}
      onClose={onClose}
    >
      <PopoverFrame
        head={{
          title: (
            <span className="cpo-price">
              <strong className="num" data-testid="chart-order-price">{formatPrice(price, false)}</strong>
              <PriceStepper lower="가격 내리기" raise="가격 올리기" onStep={(direction) => onPrice(clampPrice(stepPrice(price, direction, rule), bounds))} />
            </span>
          ),
          aside: rate === null ? undefined : `현재가 대비 ${formatPercent(rate)}`,
        }}
      >
        {children}
        <DropDivider />
        <div className="cpo-acts">
          <button type="button" className="cpo-act" disabled={alertBlock !== undefined} title={alertBlock} onClick={addAlert}><MenuGlyph name="bell" />알림만 걸기</button>
          <button type="button" className="cpo-act" onClick={addLine}><MenuGlyph name="priceLine" />이 가격에 수평선</button>
        </div>
      </PopoverFrame>
    </Popover>
  );
}
