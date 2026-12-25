import type { EtfLeverageFund } from "../../../api/generated/EtfLeverageFund";
import type { EtfLeverageRow } from "../../../api/generated/EtfLeverageRow";
import type { EtfLeverageTarget } from "../../../api/generated/EtfLeverageTarget";
import { aboutWon } from "./etfText";
import { subject } from "../../../lib/josa";

export const TARGET_NAME: Readonly<Record<EtfLeverageTarget, string>> = { kospi200: "코스피200", kosdaq150: "코스닥150", samsung_electronics: "삼성전자", sk_hynix: "SK하이닉스" };

export interface LeverageOrder {
  readonly target: EtfLeverageTarget;
  readonly sizedOn: string;
  readonly funds: readonly EtfLeverageFund[];
  readonly won: number;
  readonly timesUsual: number | null;
}

export function leverageOrder({ target, exposures, usualWon }: EtfLeverageRow, ratePct: number, rateDay: string | null): LeverageOrder | null {
  const exposure = exposures.find(({ date }) => rateDay === null || date < rateDay) ?? exposures.at(-1);
  if (exposure === undefined) return null;
  const won = (exposure.fullMoveWon * ratePct) / 100;
  return { target, sizedOn: exposure.date, funds: exposure.funds, won, timesUsual: usualWon === null || usualWon === 0 ? null : Math.abs(won) / usualWon };
}

const NEARLY_NOTHING_WON = 1e8;
const UNUSUAL_TIMES = 1.5;
const QUIET_TIMES = 0.5;

export function timesText(times: number): string {
  if (times >= UNUSUAL_TIMES) return `평소의 ${times.toFixed(1)}배`;
  return times < QUIET_TIMES ? "평소보다 적음" : "평소 수준";
}

export function orderText({ won }: LeverageOrder): string {
  if (Math.abs(won) < NEARLY_NOTHING_WON) return "거의 없음";
  return `약 ${aboutWon(won)} ${won > 0 ? "사야 함" : "팔아야 함"}`;
}

export function leverageHeadline(orders: readonly LeverageOrder[], asked: boolean): string | null {
  if (orders.length === 0) return null;
  const total = orders.reduce((sum, order) => sum + order.won, 0);
  const when = asked ? "이대로 마감하면" : "지금 등락률로 마감하면";
  const unusual = orders.filter((order) => (order.timesUsual ?? 0) >= UNUSUAL_TIMES).toSorted((a, b) => b.timesUsual! - a.timesUsual!)[0];
  const busiest = unusual === undefined ? "" : `. ${subject(TARGET_NAME[unusual.target])} ${timesText(unusual.timesUsual!)}로 가장 큽니다`;
  if (Math.abs(total) < NEARLY_NOTHING_WON) return `${when} 사고팔 금액이 거의 없습니다`;
  return `${when} 모두 더해 약 ${aboutWon(total)}어치를 ${total > 0 ? "사야" : "팔아야"} 합니다${busiest}`;
}
