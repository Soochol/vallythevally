import { formatEok } from "./marketFormat";
import { receivedPeriodLabel, type FlowPeriod } from "./flowPeriod";
import type { FlowFigures } from "./flowFigures";
import type { FlowChart } from "./cumulativeLines";
import { subject } from "../../lib/josa";
import { joined } from "./river/riverStory";

const NEAR_PEAK = 0.97;
const RECENT_SECONDS = 30 * 60;
const RECENT_GROWTH = 0.03;

export function intradayHeadline(chart: FlowChart, trading: boolean): string | null {
  const points = chart.series.foreign.flat();
  const last = points.at(-1);
  if (last === undefined || Math.round(last.value) === 0) return null;
  const direction = Math.sign(last.value);
  const amount = Math.abs(last.value);
  const peak = Math.max(...points.map((point) => point.value * direction));
  if (amount < peak * NEAR_PEAK) return `외국인 ${direction < 0 ? "순매도" : "순매수"}가 장중에 가장 컸던 값에서 줄었습니다`;
  const before = points.findLast((point) => point.at <= last.at - RECENT_SECONDS);
  const growing = trading && before !== undefined && amount - before.value * direction >= amount * RECENT_GROWTH;
  if (growing) return `외국인이 코스피에서 ${direction < 0 ? "파는" : "사는"} 금액을 늘리고 있습니다`;
  return `외국인이 코스피에서 ${formatEok(Math.round(amount))} 원어치를 ${direction < 0 ? "팔았습니다" : "샀습니다"}`;
}

const PERIOD_WHO = [
  { key: "foreign", label: "외국인" },
  { key: "institution", label: "기관" },
  { key: "individual", label: "개인" },
] as const;

export function periodHeadline(figures: FlowFigures | null, period: FlowPeriod, receivedDays: number | null): string | null {
  const amounts = PERIOD_WHO.flatMap(({ key, label }) => {
    const value = figures?.[key] ?? null;
    return value === null ? [] : [{ label, value }];
  });
  const largest = amounts.toSorted((a, b) => Math.abs(b.value) - Math.abs(a.value))[0];
  if (largest === undefined || Math.round(largest.value) === 0) return null;
  return `${receivedPeriodLabel(period, receivedDays)} 동안 ${subject(largest.label)} 코스피에서 ${formatEok(Math.abs(Math.round(largest.value)))} 원어치를 ${largest.value < 0 ? "팔았습니다" : "샀습니다"}`;
}

export function pairHeadline(ranked: readonly { readonly label: string; readonly value: number }[]): string | null {
  const buyers = ranked.filter((entry) => entry.value > 0).toSorted((a, b) => b.value - a.value).slice(0, 2);
  const sellers = ranked.filter((entry) => entry.value < 0).toSorted((a, b) => a.value - b.value).slice(0, 2);
  const names = (entries: readonly { readonly label: string }[]) => (entries.length === 2 ? subject(`${joined(entries[0]!.label)} ${entries[1]!.label}`) : subject(entries[0]!.label));
  if (buyers.length === 0 && sellers.length === 0) return null;
  if (sellers.length === 0) return `코스피 기관 안에서는 ${names(buyers)} 많이 샀습니다`;
  if (buyers.length === 0) return `코스피 기관 안에서는 ${names(sellers)} 많이 팔았습니다`;
  return `코스피 기관 안에서는 ${names(buyers)} 사고 ${names(sellers)} 팔았습니다`;
}
