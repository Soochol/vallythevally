import type { BrokerProfile } from "../../api/generated/contract/profile/BrokerProfile";

export interface BrokerChips {
  readonly support: readonly string[];
  readonly caution: readonly string[];
}

const PLACEMENT_CHIP = {
  direct: "웹에서 주문 가능",
  app_only: "앱에서 주문",
} as const;

const IP_CAUTION = {
  must_register: "IP 등록 필요",
  unconfirmed: "IP 등록 여부 미확인",
  not_required: null,
} as const;

export function brokerChips(profile: BrokerProfile): BrokerChips {
  const { trading, egress, secretRetention, token, placement } = profile;
  const support: string[] = [PLACEMENT_CHIP[placement.web], `주문 유형 ${trading.prices.length}종`];
  if (trading.fillNotice !== "polling") support.push("체결 통보");
  if (trading.venues.includes("nxt")) support.push("NXT");
  if (trading.amend !== "none") support.push("정정");
  const caution: string[] = [];
  const ip = IP_CAUTION[egress];
  if (ip !== null) caution.push(ip);
  if (secretRetention === "per_call") caution.push("연결 중 시크릿 보관");
  if (token.singleLive) caution.push("토큰 하나만 유효");
  return { support, caution };
}
