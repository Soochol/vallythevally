import type { EtfOwnership } from "../../../api/generated/EtfOwnership";
import type { EtfOwnershipCause } from "../../../api/generated/EtfOwnershipCause";
import { dayText } from "./etfText";

const NEARLY_SAME_POINTS = 0.05;

const CAUSE_TEXT: Readonly<Record<EtfOwnershipCause, { readonly up: string; readonly down: string }>> = {
  investors: { up: "ETF에 투자자 돈이 들어온 것", down: "ETF에서 투자자 돈이 나간 것" },
  managers: { up: "운용역이 더 담은 것", down: "운용역이 덜어낸 것" },
  index_change: { up: "지수를 따르는 ETF가 종목을 바꾸며 담은 것", down: "지수를 따르는 ETF가 종목을 바꾸며 덜어낸 것" },
};

export function ownershipStory({ since, heldPct, changePoints, cause }: EtfOwnership): string {
  const held = `ETF 전체가 쥔 몫은 ${heldPct.toFixed(1)}%`;
  if (Math.abs(changePoints) < NEARLY_SAME_POINTS) return `${held}이고, ${dayText(since)}과 거의 같습니다.`;
  const change = `${held}이고, ${dayText(since)}보다 ${Math.abs(changePoints).toFixed(1)}%p ${changePoints > 0 ? "늘었습니다" : "줄었습니다"}.`;
  return cause === null ? change : `${change} 가장 큰 원인은 ${CAUSE_TEXT[cause][changePoints > 0 ? "up" : "down"]}입니다.`;
}
