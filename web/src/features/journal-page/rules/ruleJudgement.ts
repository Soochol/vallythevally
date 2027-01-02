import { tradePnl } from "../journalEngine";
import type { JournalTrade } from "../journalTypes";
import { minuteStamp, type SimulatedTrade } from "./ruleEngine";
import { judgedTogether, type JournalRule } from "./ruleModel";

const KST_OFFSET_MINUTES = 9 * 60;

export interface Judgement {
  readonly broken: readonly JournalRule[];
  readonly pending: boolean;
  readonly unknown: boolean;
  readonly kept: number;
}

export type Judgements = ReadonlyMap<string, Judgement>;

export const NOT_JUDGED: Judgements = new Map();

const boughtAt = ({ entryDay, entryMin }: JournalTrade): number => (minuteStamp(entryDay, entryMin) - KST_OFFSET_MINUTES) * 60_000;

export const rulesInForce = (trade: JournalTrade, rules: readonly JournalRule[]): readonly JournalRule[] =>
  rules.filter(({ since }) => since !== null && since <= boughtAt(trade));

export function judgeTrade(
  trade: JournalTrade,
  inForce: readonly JournalRule[],
  resultOf: (rules: readonly JournalRule[]) => SimulatedTrade | undefined,
  afterCost: boolean,
): Judgement {
  const alone = inForce.map((rule) => ({ rule, result: resultOf(judgedTogether(rule, inForce)) }));
  return {
    broken: alone.filter(({ result }) => result?.changed === true).map(({ rule }) => rule),
    pending: alone.some(({ result }) => result?.unjudged === "pending"),
    unknown: alone.some(({ result }) => result === undefined || result.unjudged !== null),
    kept: (resultOf(inForce)?.pnl ?? 0) - tradePnl(trade, afterCost),
  };
}

export const isBroken = (judged: Judgements, trade: JournalTrade): boolean => (judged.get(trade.id)?.broken.length ?? 0) > 0;
