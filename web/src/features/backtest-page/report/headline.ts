import type { BacktestResult } from "../../../api/generated/BacktestResult";
import { percentText } from "./wording";
import { partner } from "../../../lib/josa";

export interface Headline {
  title: string;
  lead: string;
}

const DAY_MS = 86_400_000;

export function spanText(firstDay: string | null, lastDay: string | null): string | null {
  if (firstDay === null || lastDay === null) return null;
  const days = Math.round((Date.parse(lastDay.slice(0, 10)) - Date.parse(firstDay.slice(0, 10))) / DAY_MS);
  if (!Number.isFinite(days) || days <= 0) return null;
  if (days >= 350) return `${Number((days / 365.25).toFixed(1))}년`;
  if (days >= 45) return `${Math.round(days / 30.44)}개월`;
  return `${days}일`;
}

export const hasNoTrades = (result: BacktestResult) => result.tradeCount === 0;

function gapClause(result: BacktestResult): string | null {
  const bench = result.benchmark;
  if (!bench || !Number.isFinite(bench.excessReturn)) return null;
  const points = Number((Math.abs(bench.excessReturn) * 100).toFixed(1));
  if (points === 0) return `${partner(bench.name)} 비슷했습니다`;
  return `${bench.name}보다 ${points.toLocaleString("ko-KR")}%p ${bench.excessReturn > 0 ? "앞섰습니다" : "뒤졌습니다"}`;
}

function titleOf(result: BacktestResult): string {
  const total = result.metrics.totalReturn;
  const span = spanText(result.firstDay, result.lastDay);
  const during = span === null ? "" : `${span} 동안 `;
  const flat = Number((total * 100).toFixed(1)) === 0;
  const gap = gapClause(result);
  if (flat) return gap === null ? `${during}벌지도 잃지도 않았습니다` : `${during}벌지도 잃지도 않아 ${gap}`;
  const amount = percentText(total);
  if (gap === null) return `${during}${amount} ${total > 0 ? "벌었습니다" : "잃었습니다"}`;
  return `${during}${amount} ${total > 0 ? "벌어" : "잃어"} ${gap}`;
}

function yearlyClause(cagr: number | null): string {
  if (cagr === null || !Number.isFinite(cagr)) return "";
  if (Number((cagr * 100).toFixed(1)) === 0) return "한 해로 치면 제자리였고, ";
  return `한 해에 ${percentText(cagr)}씩 ${cagr > 0 ? "번" : "잃은"} 셈이고, `;
}

function leadOf(result: BacktestResult): string {
  const { cagr, maxDrawdown, positions, positionWinRate } = result.metrics;
  const drop = maxDrawdown > 0 ? `가장 크게 줄었을 때는 ${percentText(maxDrawdown)}였습니다.` : "자산이 줄어든 적은 없습니다.";
  const traded = positions === 0 ? "아직 판 거래가 없습니다." : positionWinRate === null ? `${positions.toLocaleString("ko-KR")}번 사고팔았습니다.` : `${positions.toLocaleString("ko-KR")}번 사고팔아 ${Math.round(positionWinRate * 100)}%를 이겼습니다.`;
  return `${yearlyClause(cagr)}${drop} ${traded}`;
}

export function headlineOf(result: BacktestResult): Headline {
  if (hasNoTrades(result)) return { title: "살 조건이 한 번도 맞지 않았습니다", lead: "조건을 하나씩 빼거나 숫자를 느슨하게 바꿔 보세요." };
  return { title: titleOf(result), lead: leadOf(result) };
}

export function monthlyTitle(months: ReadonlyArray<{ value: number | null }>): string {
  const known = months.filter((month): month is { value: number } => month.value !== null);
  if (known.length === 0) return "월별 수익률";
  const earned = known.filter((month) => month.value > 0).length;
  return `${known.length}달 가운데 ${earned}달을 벌었습니다`;
}
