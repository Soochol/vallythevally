import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { rateFromLast } from "../../chart/priceLink";
import { formatPercent, formatPrice } from "../../lib/format";
import { addPriceAlert, removePriceAlert } from "../../stores/priceAlerts";
import { useSelectionStore } from "../../stores/selection";
import { passVisitorGate } from "../../stores/visitorGate";
import { Popover } from "../../ui/Popover";
import { MenuGlyph } from "../menu/MenuGlyph";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { DropDivider } from "../overlay/SettingsDrop";
import { NO_PRICE_TEXT, REFUSAL_TEXT } from "../price-alerts/alertText";
import { useCurrentPrice, useQuotesOf } from "../price-alerts/currentPrice";
import { useWaitingAlertId } from "../price-alerts/useWaitingAlerts";
import type { PriceRequest } from "./chartOrder";
import "./priceOrder.css";

interface Props {
  readonly code: SymbolCode;
  readonly name: string;
  readonly request: PriceRequest;
  readonly last: number | null;
  readonly onClose: () => void;
  readonly children?: ReactNode;
}

export function LadderPriceMenu({ code, name, request, last, onClose, children }: Props) {
  const { price } = request;
  const rate = rateFromLast(price, last);
  return createPortal(
    <Popover solid data-drop="" data-size="small" role="dialog" aria-label="호가 가격 메뉴" className="cpo-pop" data-alert-only={children === undefined ? "" : undefined} anchorRect={() => request.anchor} onClose={onClose}>
      <PopoverFrame
        head={{
          title: <strong className="cpo-price num" data-testid="ladder-menu-price">{formatPrice(price, false)}</strong>,
          aside: rate === null ? undefined : `현재가 대비 ${formatPercent(rate)}`,
        }}
      >
        {children !== undefined && (
          <>
            {children}
            <DropDivider />
          </>
        )}
        <AlertAct code={code} name={name} price={price} onClose={onClose} />
      </PopoverFrame>
    </Popover>,
    document.body,
  );
}

function AlertAct({ code, name, price, onClose }: Pick<Props, "code" | "name" | "onClose"> & { readonly price: number }) {
  useQuotesOf([code]);
  const last = useCurrentPrice(code);
  const waitingId = useWaitingAlertId(code, price);
  const block = waitingId !== null ? undefined : last === null ? NO_PRICE_TEXT : last === price ? REFUSAL_TEXT["same-price"] : undefined;
  const toggle = () => {
    if (waitingId !== null) {
      removePriceAlert(waitingId);
    } else {
      if (last === null || !passVisitorGate("settings")) return;
      const refusal = addPriceAlert({ code, name, price, last });
      if (refusal !== null) useSelectionStore.getState().showToast(REFUSAL_TEXT[refusal]);
    }
    onClose();
  };
  return (
    <button type="button" className="cpo-act" disabled={block !== undefined} title={block} onClick={toggle}>
      <MenuGlyph name="bell" />{waitingId === null ? "알림 걸기" : "알림 지우기"}
    </button>
  );
}
