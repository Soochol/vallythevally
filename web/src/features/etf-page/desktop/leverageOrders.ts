import type { EtfLeverageRow } from "../../../api/generated/EtfLeverageRow";
import type { EtfLeverageTarget } from "../../../api/generated/EtfLeverageTarget";
import { aboutWon } from "./etfText";
import { subject } from "../../../lib/josa";

const TARGET_NAME: Readonly<Record<EtfLeverageTarget, string>> = { kospi200: "코스피200", kosdaq150: "코스닥150", samsung_electronics: "삼성전자", sk_hynix: "SK하이닉스" };

export interface LeverageOrder {
  readonly target: EtfLeverageTarget;
  readonly won: number;
  readonly timesUsual: number | null;
}

export function leverageOrder({ target, exposures, usualWon }: EtfLeverageRow, ratePct: number, rateDay: string | null): LeverageOrder | null {
  const exposure = exposures.find(({ date }) => rateDay === null || date < rateDay) ?? exposures.at(-1);
  if (exposure === undefined) return null;
  const won = (exposure.fullMoveWon * ratePct) / 100;
  return { target, won, timesUsual: usualWon === null || usualWon === 0 ? null : Math.abs(won) / usualWon };
}

const NEARLY_NOTHING_WON = 1e8;
const UNUSUAL_TIMES = 1.5;

export function leverageHeadline(orders: readonly LeverageOrder[]): string | null {
  if (orders.length === 0) return null;
  const total = orders.reduce((sum, order) => sum + order.won, 0);
  const unusual = orders.filter((order) => (order.timesUsual ?? 0) >= UNUSUAL_TIMES).toSorted((a, b) => b.timesUsual! - a.timesUsual!)[0];
  const busiest = unusual === undefined ? "" : `. ${subject(TARGET_NAME[unusual.target])} 평소의 ${unusual.timesUsual!.toFixed(1)}배로 가장 큽니다`;
  if (Math.abs(total) < NEARLY_NOTHING_WON) return "지금 등락률로 마감하면 사고팔 금액이 거의 없습니다";
  return `지금 등락률로 마감하면 모두 더해 약 ${aboutWon(total)}어치를 ${total > 0 ? "사야" : "팔아야"} 합니다${busiest}`;
}
