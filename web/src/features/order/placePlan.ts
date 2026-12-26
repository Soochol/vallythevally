import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { OrderPlaceInput } from "../../api/generated/OrderPlaceInput";
import type { OrderSide } from "../../api/generated/OrderSide";
import type { OrderType } from "../../api/generated/OrderType";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import type { Venue } from "../../api/generated/Venue";
import { formatPrice } from "../../lib/format";
import { afterHoursAcceptedText } from "./afterHoursOrder";
import { placeAction } from "./commandLedger";
import { orderSideLabel } from "./orderRules";
import { stopWord } from "./priceReach";
import { type OrderStatus, statusOfSending, statusOfSendingAfterHours, statusOfSendingStop } from "./statusText";
import type { PlaceRequest } from "./useOrderWrites";

export const openOrderOf = (orderNo: string, code: string, venue: Venue, side: OrderSide, price: number, quantity: number, credit = false, afterHours?: AfterHoursSession, stopPrice?: number): TradingOpenOrder =>
  ({ orderNo, code, name: "", side, quantity, price, openQuantity: quantity, status: "접수", orderedAt: "", originalOrderNo: null, venue, credit, ...(afterHours === undefined ? {} : { afterHours }), ...(stopPrice === undefined ? {} : { stopPrice }) });

export interface PlacePlan {
  readonly venue: Venue;
  readonly action: string;
  readonly flightPrice: number;
  readonly stopPrice?: number;
  readonly afterHours: AfterHoursSession | undefined;
  readonly starting: OrderStatus;
  readonly typeFields: Pick<OrderPlaceInput, "price" | "stopPrice" | "orderType" | "afterHours">;
  readonly accepted: (reported: OrderStatus) => OrderStatus;
  readonly listed: (orderNo: string) => TradingOpenOrder | null;
}

function afterHoursPlan(r: PlaceRequest, code: string): PlacePlan {
  const placement = r.afterHours!;
  const venue: Venue = "krx";
  return {
    venue,
    action: placeAction(code, r.side, r.price, r.quantity, venue, `after_hours_close:${placement.session}`),
    flightPrice: 0,
    afterHours: placement.session,
    starting: statusOfSendingAfterHours(r.side, r.quantity, placement.session),
    typeFields: { afterHours: placement.session },
    accepted: (reported) => ({ ...reported, text: afterHoursAcceptedText(orderSideLabel(r.side, r.funding === "credit"), r.quantity, placement) }),
    listed: (orderNo) => openOrderOf(orderNo, code, venue, r.side, 0, r.quantity, r.funding === "credit", placement.session),
  };
}

function regularPlan(r: PlaceRequest, code: string, venue: Venue): PlacePlan {
  const orderType: OrderType = r.orderType ?? "limit";
  const isLimit = orderType === "limit";
  const limitPrice = isLimit ? r.price : 0;
  return {
    venue,
    action: placeAction(code, r.side, r.price, r.quantity, venue, orderType),
    flightPrice: limitPrice,
    afterHours: undefined,
    starting: statusOfSending(r.side, r.quantity, r.price, orderType),
    typeFields: r.orderType === undefined ? { price: r.price } : isLimit ? { price: r.price, orderType: "limit" } : { orderType },
    accepted: (reported) => reported,
    listed: (orderNo) => (isLimit ? openOrderOf(orderNo, code, venue, r.side, r.price, r.quantity, r.funding === "credit") : null),
  };
}

function stopPlan(r: PlaceRequest, code: string, trigger: number): PlacePlan {
  const venue: Venue = "krx";
  const reached = `${stopWord(r.side)} ${formatPrice(trigger, false)}원`;
  return {
    venue,
    action: placeAction(code, r.side, r.price, r.quantity, venue, `stop_limit:${trigger}:${r.price}`),
    flightPrice: r.price,
    stopPrice: trigger,
    afterHours: undefined,
    starting: statusOfSendingStop(r.side, r.quantity, reached),
    typeFields: { price: r.price, stopPrice: trigger, orderType: "stop_limit" },
    accepted: (reported) => ({ ...reported, text: `접수 · ${orderSideLabel(r.side, r.funding === "credit")} ${r.quantity.toLocaleString("ko-KR")} · ${reached}` }),
    listed: (orderNo) => openOrderOf(orderNo, code, venue, r.side, r.price, r.quantity, r.funding === "credit", undefined, trigger),
  };
}

export function placePlanOf(r: PlaceRequest, code: string, venue: Venue): PlacePlan {
  if (r.afterHours !== undefined) return afterHoursPlan(r, code);
  return r.stopPrice === undefined ? regularPlan(r, code, venue) : stopPlan(r, code, r.stopPrice);
}
