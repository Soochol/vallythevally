import type { FeedBroker } from "../../api/generated/FeedBroker";
import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import type { KstDate } from "../../api/generated/KstDate";
import type { MarketInstitutionDetailEok } from "../../api/generated/MarketInstitutionDetailEok";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import { LINE_LABEL, SUBJECT_LABEL, SUBJECTS, type Subject } from "../market-page/cumulativeLines";
import { investorTotals } from "../market-page/investorTotals";
import type { PhoneDirection } from "../phone-ui/types";

export interface MarketActorTotal {
  readonly subject: Subject;
  readonly label: string;
  readonly eok: number | null;
  readonly direction: PhoneDirection;
}

export function buildMarketActorTotals(
  flowCard: MarketOverviewFlowCard | undefined,
): readonly MarketActorTotal[] {
  if (flowCard === undefined) return [];
  const investors = flowCard.investors.status === "ok" ? flowCard.investors.value : null;
  const program = flowCard.program.status === "ok" ? flowCard.program.value : null;
  const totals = investorTotals(investors, program);
  return SUBJECTS.map((subject) => {
    const eok = totals[subject];
    const direction: PhoneDirection = eok === null || eok === 0 ? "flat" : eok > 0 ? "up" : "down";
    return {
      subject,
      label: SUBJECT_LABEL[subject],
      eok,
      direction,
    };
  });
}

export type MarketActorSubjectKey =
  | "foreign"
  | "program"
  | "institution"
  | "individual"
  | keyof MarketInstitutionDetailEok;

export interface MarketTodayActorBar {
  readonly subject: MarketActorSubjectKey;
  readonly label: string;
  readonly eok: number;
  readonly direction: PhoneDirection;
}

export interface MarketTodayModel {
  readonly date: KstDate | null;
  readonly bars: readonly MarketTodayActorBar[];
}

const CORE_DETAIL_KEYS: readonly (keyof MarketInstitutionDetailEok)[] = [
  "pensionFund",
  "privateFund",
  "investmentTrust",
  "financialInvestment",
];

const EXTRA_DETAIL_KEYS: readonly (keyof MarketInstitutionDetailEok)[] = [
  "insurance",
  "bank",
  "otherFinancial",
  "state",
  "otherCorporation",
];

function directionOf(value: number): PhoneDirection {
  return value > 0 ? "up" : value < 0 ? "down" : "flat";
}

export function buildMarketTodayActorBars(
  flowCard: MarketOverviewFlowCard | undefined,
): MarketTodayModel {
  if (flowCard === undefined) return { date: null, bars: [] };
  const investors =
    flowCard.investors.status === "ok"
      ? [...flowCard.investors.value].sort((a, b) => a.date.localeCompare(b.date))
      : [];
  const programs =
    flowCard.program.status === "ok"
      ? [...flowCard.program.value].sort((a, b) => a.date.localeCompare(b.date))
      : [];

  const latestInvestor = investors.at(-1);
  const matchingProgram =
    latestInvestor !== undefined
      ? (programs.find((day) => day.date === latestInvestor.date) ?? programs.at(-1))
      : programs.at(-1);

  if (latestInvestor === undefined) {
    if (matchingProgram === undefined) return { date: null, bars: [] };
    return {
      date: matchingProgram.date,
      bars: [
        {
          subject: "program",
          label: SUBJECT_LABEL.program,
          eok: matchingProgram.totalEok,
          direction: directionOf(matchingProgram.totalEok),
        },
      ],
    };
  }

  const bars: MarketTodayActorBar[] = [];
  const foreignEok = Number(latestInvestor.foreignEok);
  bars.push({
    subject: "foreign",
    label: LINE_LABEL.foreign,
    eok: foreignEok,
    direction: directionOf(foreignEok),
  });

  if (matchingProgram !== undefined) {
    bars.push({
      subject: "program",
      label: SUBJECT_LABEL.program,
      eok: matchingProgram.totalEok,
      direction: directionOf(matchingProgram.totalEok),
    });
  }

  const detail = latestInvestor.institutionDetailEok;
  if (detail !== undefined) {
    for (const key of CORE_DETAIL_KEYS) {
      const value = detail[key];
      bars.push({
        subject: key,
        label: LINE_LABEL[key],
        eok: value,
        direction: directionOf(value),
      });
    }
    for (const key of EXTRA_DETAIL_KEYS) {
      const value = detail[key];
      if (value === 0) continue;
      bars.push({
        subject: key,
        label: LINE_LABEL[key],
        eok: value,
        direction: directionOf(value),
      });
    }
  } else {
    const institutionEok = Number(latestInvestor.institutionEok);
    bars.push({
      subject: "institution",
      label: LINE_LABEL.institution,
      eok: institutionEok,
      direction: directionOf(institutionEok),
    });
  }

  const individualEok = Number(latestInvestor.individualEok);
  bars.push({
    subject: "individual",
    label: LINE_LABEL.individual,
    eok: individualEok,
    direction: directionOf(individualEok),
  });

  return {
    date: latestInvestor.date,
    bars,
  };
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
