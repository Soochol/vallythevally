import type { FeedBroker } from "../../api/generated/FeedBroker";
import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import type { KstDate } from "../../api/generated/KstDate";
import type { MarketInstitutionDetailEok } from "../../api/generated/MarketInstitutionDetailEok";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import { LINE_LABEL, SUBJECT_LABEL } from "../market-page/cumulativeLines";

export type MarketActorSubjectKey =
  | "individual"
  | "foreign"
  | "institution"
  | "program"
  | keyof MarketInstitutionDetailEok;

export interface MarketActorRow {
  readonly subject: MarketActorSubjectKey;
  readonly label: string;
  readonly kospiEok: number | null;
  readonly kosdaqEok: number | null;
  readonly sumEok: number | null;
  readonly partOfInstitution: boolean;
}

const INSTITUTION_DETAIL_KEYS: readonly (keyof MarketInstitutionDetailEok)[] = [
  "financialInvestment",
  "investmentTrust",
  "privateFund",
  "pensionFund",
  "insurance",
  "bank",
  "otherFinancial",
  "state",
];

const OPTIONAL_KEYS: ReadonlySet<MarketActorSubjectKey> = new Set([
  "insurance",
  "bank",
  "otherFinancial",
  "state",
  "otherCorporation",
]);

function todayValuesOf(flowCard: MarketOverviewFlowCard | undefined): ReadonlyMap<MarketActorSubjectKey, number> {
  const values = new Map<MarketActorSubjectKey, number>();
  if (flowCard === undefined) return values;
  const investors =
    flowCard.investors.status === "ok" ? [...flowCard.investors.value].sort((a, b) => a.date.localeCompare(b.date)) : [];
  const programs =
    flowCard.program.status === "ok" ? [...flowCard.program.value].sort((a, b) => a.date.localeCompare(b.date)) : [];
  const latestInvestor = investors.at(-1);
  const matchingProgram =
    latestInvestor !== undefined
      ? (programs.find((day) => day.date === latestInvestor.date) ?? programs.at(-1))
      : programs.at(-1);

  if (latestInvestor !== undefined) {
    values.set("individual", Number(latestInvestor.individualEok));
    values.set("foreign", Number(latestInvestor.foreignEok));
    values.set("institution", Number(latestInvestor.institutionEok));
    const detail = latestInvestor.institutionDetailEok;
    if (detail !== undefined) {
      for (const key of INSTITUTION_DETAIL_KEYS) values.set(key, detail[key]);
      values.set("otherCorporation", detail.otherCorporation);
    }
  }
  if (matchingProgram !== undefined) values.set("program", matchingProgram.totalEok);
  return values;
}

const ACTOR_ORDER: readonly MarketActorSubjectKey[] = [
  "individual",
  "foreign",
  "institution",
  ...INSTITUTION_DETAIL_KEYS,
  "otherCorporation",
  "program",
];

function actorLabel(subject: MarketActorSubjectKey): string {
  return subject === "individual" || subject === "foreign" || subject === "institution" || subject === "program"
    ? SUBJECT_LABEL[subject]
    : LINE_LABEL[subject];
}

export function buildMarketActorRows(
  kospi: MarketOverviewFlowCard | undefined,
  kosdaq: MarketOverviewFlowCard | undefined,
): readonly MarketActorRow[] {
  const first = todayValuesOf(kospi);
  const second = todayValuesOf(kosdaq);
  return ACTOR_ORDER.flatMap((subject) => {
    const kospiEok = first.get(subject) ?? null;
    const kosdaqEok = second.get(subject) ?? null;
    if (kospiEok === null && kosdaqEok === null) return [];
    if (OPTIONAL_KEYS.has(subject) && (kospiEok ?? 0) === 0 && (kosdaqEok ?? 0) === 0) return [];
    return [
      {
        subject,
        label: actorLabel(subject),
        kospiEok,
        kosdaqEok,
        sumEok: kospiEok === null || kosdaqEok === null ? null : kospiEok + kosdaqEok,
        partOfInstitution: INSTITUTION_DETAIL_KEYS.some((key) => key === subject),
      },
    ];
  });
}

export interface MarketRecentInvestorRow {
  readonly date: KstDate;
  readonly dateLabel: string;
  readonly foreignEok: number;
  readonly institutionEok: number;
  readonly individualEok: number;
}

export function formatMarketDayShort(date: KstDate): string {
  const parts = date.split("-");
  if (parts.length === 3) {
    return `${parts[1]}/${parts[2]}`;
  }
  if (date.length === 8) {
    return `${date.slice(4, 6)}/${date.slice(6, 8)}`;
  }
  return date;
}

export function buildMarketRecentDays(
  flowCard: MarketOverviewFlowCard | undefined,
  limit = 5,
): readonly MarketRecentInvestorRow[] {
  if (flowCard === undefined || flowCard.investors.status !== "ok") return [];
  return [...flowCard.investors.value]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, limit)
    .map((day) => ({
      date: day.date,
      dateLabel: formatMarketDayShort(day.date),
      foreignEok: Number(day.foreignEok),
      institutionEok: Number(day.institutionEok),
      individualEok: Number(day.individualEok),
    }));
}

export interface BrokerMirrorPair {
  readonly rank: number;
  readonly sell: FeedBroker | null;
  readonly buy: FeedBroker | null;
  readonly sellPct: number;
  readonly buyPct: number;
}

export function buildBrokerMirrorRows(
  snapshot: FeedBrokers | null,
  limit = 5,
): readonly BrokerMirrorPair[] {
  if (snapshot === null) return [];
  const sells = snapshot.sells.slice(0, limit);
  const buys = snapshot.buys.slice(0, limit);
  const rowCount = Math.max(sells.length, buys.length);
  if (rowCount === 0) return [];

  let maxQty = 1;
  for (const item of sells) if (item.qty > maxQty) maxQty = item.qty;
  for (const item of buys) if (item.qty > maxQty) maxQty = item.qty;

  const pairs: BrokerMirrorPair[] = [];
  for (let i = 0; i < rowCount; i += 1) {
    const sell = sells[i] ?? null;
    const buy = buys[i] ?? null;
    pairs.push({
      rank: i + 1,
      sell,
      buy,
      sellPct: sell === null ? 0 : Math.round((sell.qty / maxQty) * 100),
      buyPct: buy === null ? 0 : Math.round((buy.qty / maxQty) * 100),
    });
  }
  return pairs;
}
