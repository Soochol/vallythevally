import { memo } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import { formatQuantity } from "../market-window/format";
import { SIDE_LABEL } from "../order/orderRules";
import { compactQuantity, fillTitle } from "./rowFills";

const SHORT_SIDE: Readonly<Record<OrderSide, string>> = { buy: "수", sell: "도" };

const LONG_QUANTITY_CHARS = 6;

interface Props {
  readonly side: OrderSide;
  readonly price: number;
  readonly quantity: number;
  readonly note: string | null;
}

export const FillMark = memo(function FillMark({ side, price, quantity, note }: Props) {
  const quantityText = formatQuantity(quantity);
  const title = fillTitle(side, quantity, note);
  const compact = compactQuantity(quantity);
  return (
    <span className="fill-mark" role="img" data-testid="ladder-fill" data-side={side} data-price={price} data-quantity={quantity} data-long={quantityText.length >= LONG_QUANTITY_CHARS ? "" : undefined} title={title} aria-label={title}>
      <span className="fill-mark-side" data-short={SHORT_SIDE[side]}><i>{SIDE_LABEL[side]}</i></span>{" "}
      <b className="fill-mark-quantity" data-short={compact ?? undefined}><i>{quantityText}</i></b>
    </span>
  );
});
