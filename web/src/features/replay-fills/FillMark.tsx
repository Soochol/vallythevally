import { memo } from "react";
import type { OrderSide } from "../../api/generated/OrderSide";
import { SIDE_LABEL } from "../../lib/orderSide";
import { formatQuantity } from "../market-window/format";
import { fillTitle } from "./rowFills";

interface Props {
  readonly side: OrderSide;
  readonly price: number;
  readonly quantity: number;
  readonly note: string | null;
  readonly opacity?: number;
}

export const FillMark = memo(function FillMark({ side, price, quantity, note, opacity = 1 }: Props) {
  const title = fillTitle(side, quantity, note);
  const [lead, short] = SIDE_LABEL[side];
  return (
    <span className="fill-mark" role="img" data-testid="ladder-fill" data-side={side} data-price={price} data-quantity={quantity} style={{ opacity }} title={title} aria-label={title}>
      <i className="fill-lead">{lead}</i>
      <span className="fill-core"><i>{short}</i>{" "}<b>{formatQuantity(quantity)}</b></span>
    </span>
  );
});
