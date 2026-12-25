import type { EtfFlowRankRow } from "../../../api/generated/EtfFlowRankRow";
import { plainWon } from "./etfText";
import { subject } from "../../../lib/josa";

export const SUMMED_DAYS = 5;
const DEFAULT_GROUP = "국내 업종과 테마";
const GROUP_PATTERNS: readonly (readonly [name: string, pattern: RegExp])[] = [
  ["인버스", /인버스/],
  ["레버리지", /레버리지|2X/],
  ["머니마켓과 단기채", /머니마켓|CD금리|KOFR|단기채|단기자금|초단기|전단채|단기특수|단기국공채|단기통안|CD1년|파킹/],
  ["채권", /채권|국고채|금융채|회사채|국채|종합채|특수채|은행채|통안|국공채/],
  ["금과 원자재", /금현물|골드|국제금|은선물|원유|구리|원자재/],
  ["해외 주식", /미국|나스닥|S&P|차이나|중국|일본|인도|글로벌|유로|베트남|독일|테슬라|엔비디아|대만|항셍|아시아|구글|팔란티어/],
  ["배당과 커버드콜", /배당|커버드콜|주주환원/],
  ["국내 지수", /200(?! ?(중공업|IT|에너지|건설|금융|철강|헬스|산업|경기|생활|커뮤))|코스닥150(?!바이오)|코스피|밸류업|MSCI Korea|KRX300|코리아TOP/],
];

export const flowGroupNameOf = (fundName: string): string => GROUP_PATTERNS.find(([, pattern]) => pattern.test(fundName))?.[0] ?? DEFAULT_GROUP;

export interface FlowGroup {
  readonly name: string;
  readonly inflows: readonly EtfFlowRankRow[];
  readonly outflows: readonly EtfFlowRankRow[];
  readonly inflowWon: number;
  readonly outflowWon: number;
  readonly netWon: number;
}

export function flowGroupsOf(rows: readonly EtfFlowRankRow[]): FlowGroup[] {
  const rowsByGroup = new Map<string, EtfFlowRankRow[]>();
  for (const row of rows) {
    const name = flowGroupNameOf(row.name);
    rowsByGroup.set(name, [...(rowsByGroup.get(name) ?? []), row]);
  }
  const totalOf = (list: readonly EtfFlowRankRow[]) => list.reduce((sum, row) => sum + Math.abs(row.netFlowWon), 0);
  const largestFirst = (a: EtfFlowRankRow, b: EtfFlowRankRow) => Math.abs(b.netFlowWon) - Math.abs(a.netFlowWon);
  return [...rowsByGroup]
    .map(([name, members]): FlowGroup => {
      const inflows = members.filter((row) => row.netFlowWon > 0).toSorted(largestFirst);
      const outflows = members.filter((row) => row.netFlowWon < 0).toSorted(largestFirst);
      const inflowWon = totalOf(inflows);
      const outflowWon = totalOf(outflows);
      return { name, inflows, outflows, inflowWon, outflowWon, netWon: inflowWon - outflowWon };
    })
    .filter((group) => group.inflows.length + group.outflows.length > 0)
    .toSorted((a, b) => b.netWon - a.netWon);
}

export interface DailyFlowGroup {
  readonly name: string;
  readonly days: readonly number[];
  readonly netWon: number;
}

export function dailyFlowGroupsOf(rows: readonly EtfFlowRankRow[], dayCount: number): DailyFlowGroup[] {
  const daysByGroup = new Map<string, number[]>();
  for (const row of rows) {
    const name = flowGroupNameOf(row.name);
    const days = daysByGroup.get(name) ?? Array.from({ length: dayCount }, () => 0);
    const recent = row.sparklineFlow.slice(-dayCount);
    recent.forEach((won, index) => {
      days[dayCount - recent.length + index]! += won;
    });
    daysByGroup.set(name, days);
  }
  const summed = [...daysByGroup].map(([name, days]) => ({ name, days, netWon: days.slice(-SUMMED_DAYS).reduce((sum, won) => sum + won, 0) }));
  return summed.filter((group) => group.days.some((won) => won !== 0)).toSorted((a, b) => b.netWon - a.netWon);
}

export function flowHeadline(groups: readonly Pick<FlowGroup, "name" | "netWon">[], days: number): string | null {
  const gained = groups[0];
  const lost = groups.at(-1);
  if (gained === undefined || lost === undefined) return null;
  const period = days === 1 ? "하루" : `${days}일`;
  const inflow = gained.netWon > 0 ? `${gained.name}에 ${subject(plainWon(gained.netWon))} 들어왔습니다` : null;
  if (lost.netWon < 0) {
    const outflow = `${period} 사이 ${lost.name}에서 ${subject(plainWon(lost.netWon))}`;
    return inflow === null ? `${outflow} 빠졌습니다` : `${outflow} 빠지고 ${inflow}`;
  }
  return inflow === null ? null : `${period} 사이 ${inflow}`;
}

export interface FlowSegments {
  readonly shown: readonly { readonly row: EtfFlowRankRow; readonly width: number }[];
  readonly restWon: number;
  readonly restWidth: number;
}

const MIN_SEGMENT_WIDTH = 16;
const MIN_REST_WIDTH = 3;

export function flowSegments(rows: readonly EtfFlowRankRow[], widthPerWon: number): FlowSegments {
  const sized = rows.map((row) => ({ row, width: Math.abs(row.netFlowWon) * widthPerWon }));
  const shown = sized.filter((segment) => segment.width >= MIN_SEGMENT_WIDTH);
  const restWon = sized.filter((segment) => segment.width < MIN_SEGMENT_WIDTH).reduce((sum, segment) => sum + Math.abs(segment.row.netFlowWon), 0);
  const restWidth = restWon * widthPerWon;
  return { shown, restWon, restWidth: restWidth >= MIN_REST_WIDTH ? restWidth : 0 };
}
