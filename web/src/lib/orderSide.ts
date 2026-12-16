import type { OrderSide } from "../api/generated/OrderSide";

export const SIDE_LABEL: Readonly<Record<OrderSide, string>> = { buy: "매수", sell: "매도" };
