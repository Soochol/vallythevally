import { toneClass } from "./journalEngine";
import type { JournalTrade } from "./journalTypes";
import {
  aggregateWhere,
  formatProfitRatio,
  formatWhereWon,
  WHERE_HOLDS,
  WHERE_SESSIONS,
  WHERE_STYLES,
  type WhereAgg,
  type WhereConclusionSegment,
} from "./journalWhereModel";

export interface WherePartRow<K> {
  readonly key: K;
  readonly label: string;
  readonly detail: string | null;
  readonly agg: WhereAgg;
}

const SESSION_ROW_LABELS: Readonly<Record<number, string>> = { 7: "15:40 뒤" };

export function timeRows(trades: readonly JournalTrade[], afterCost: boolean): readonly WherePartRow<number>[] {
  return WHERE_SESSIONS.map((session) => ({
    key: session.idx,
    label: SESSION_ROW_LABELS[session.idx] ?? session.short,
    detail: null,
    agg: aggregateWhere(trades.filter((trade) => trade.entrySlot === session.idx), afterCost),
  }));
}

export function styleRows(trades: readonly JournalTrade[], afterCost: boolean): readonly WherePartRow<0 | 1 | 2>[] {
  return WHERE_STYLES.map((style) => {
    const agg = aggregateWhere(trades.filter((trade) => trade.styleIdx === style.idx), afterCost);
    const share = trades.length === 0 ? 0 : Math.round((agg.n / trades.length) * 100);
    return {
      key: style.idx,
      label: style.name,
      detail: agg.n === 0
        ? style.sub
        : `${style.sub} · 비중 ${share}% · 평균 ${formatWhereWon(agg.aw)} / ${formatWhereWon(agg.al)} · 손익비 ${formatProfitRatio(agg.pf)}`,
      agg,
    };
  });
}

export function holdRows(trades: readonly JournalTrade[], afterCost: boolean): readonly WherePartRow<number>[] {
  return WHERE_HOLDS.map((hold) => ({
    key: hold.idx,
    label: hold.name,
    detail: null,
    agg: aggregateWhere(trades.filter((trade) => trade.holdBucket === hold.idx), afterCost),
  }));
}

export function tagRows(
  trades: readonly JournalTrade[],
  tagsOf: (trade: JournalTrade) => readonly string[],
  afterCost: boolean,
  selected: string | null,
): readonly WherePartRow<string>[] {
  const byTag = new Map<string, JournalTrade[]>(selected === null ? [] : [[selected, []]]);
  for (const trade of trades) {
    for (const tag of tagsOf(trade)) byTag.set(tag, [...(byTag.get(tag) ?? []), trade]);
  }
  return [...byTag]
    .map(([tag, tagged]) => ({ key: tag, label: `#${tag}`, detail: null, agg: aggregateWhere(tagged, afterCost) }))
    .sort((a, b) => b.agg.n - a.agg.n);
}

function amount(value: number): WhereConclusionSegment {
  const tone = toneClass(value);
  return { text: `${formatWhereWon(Math.abs(value)).replace(/^[+]/, "").replace(/원$/, "")}원`, emphasis: tone === "" ? "strong" : tone };
}

const verb = (value: number): string => (value > 0 ? "을 벌었습니다." : "을 잃었습니다.");

export function buildTagConclusion(rows: readonly WherePartRow<string>[]): readonly WhereConclusionSegment[] {
  const ranked = rows.filter((row) => row.agg.n > 0).sort((a, b) => b.agg.net - a.agg.net);
  const best = ranked[0];
  if (best === undefined) return [{ text: "태그를 붙인 매매가 없습니다." }];
  const worst = ranked[ranked.length - 1]!;
  return [
    { text: best.label, emphasis: "strong" },
    { text: " 매매로 " },
    amount(best.agg.net),
    { text: verb(best.agg.net) },
    ...(worst !== best && worst.agg.net < 0
      ? [{ text: " " }, { text: worst.label, emphasis: "strong" } as const, { text: " 매매로는 " }, amount(worst.agg.net), { text: verb(worst.agg.net) }]
      : []),
    { text: " 한 매매에 태그가 여럿이면 각각 셉니다." },
  ];
}
