import { formatPrice } from "../../lib/format";
import type { AlertRefusal, AlertSide, PriceAlert } from "../../stores/priceAlerts";
import { MAX_WAITING_ALERTS } from "../../stores/priceAlerts";

export const WAITING_TEXT: Readonly<Record<AlertSide, string>> = { up: "위로 넘으면", down: "아래로 내려가면" };
export const RUNG_TEXT: Readonly<Record<AlertSide, string>> = { up: "넘음", down: "아래로" };

export const REFUSAL_TEXT: Readonly<Record<AlertRefusal, string>> = {
  "same-price": "현재가와 같은 가격에는 알림을 걸 수 없습니다",
  "not-saved": "이 브라우저에 저장할 수 없어 알림을 걸지 못했습니다. 저장 공간이나 비공개 창인지 확인해 주세요",
  already: "이 가격에 이미 알림이 있습니다",
  full: `알림은 ${MAX_WAITING_ALERTS}개까지 걸 수 있습니다. 가격 알림 목록에서 지운 뒤 다시 거세요`,
};

export const NO_PRICE_TEXT = "현재가를 받으면 알림을 걸 수 있습니다";

export const rungHeadline = ({ name, price, side }: Pick<PriceAlert, "name" | "price" | "side">): string => `${name} ${formatPrice(price, false)}원 ${RUNG_TEXT[side]}`;
export const rungTitle = ({ name, price, side }: Pick<PriceAlert, "name" | "price" | "side">): string => `${name} ${formatPrice(price, false)} ${RUNG_TEXT[side]}`;
