import type { EtfDataStatus } from "../../api/generated/EtfDataStatus";
import type { EtfFundSummary } from "../../api/generated/EtfFundSummary";

export interface HoldingsFreshness {
  readonly asOf: string;
  readonly updatedAt: number | null;
  readonly failed: boolean;
  readonly olderFunds: number;
}

export const fundFreshness = ({ holdingsAsOf, holdingsUpdatedAt, refreshFailed }: EtfDataStatus): HoldingsFreshness => ({
  asOf: holdingsAsOf,
  updatedAt: holdingsUpdatedAt,
  failed: refreshFailed,
  olderFunds: 0,
});

export function catalogFreshness(funds: readonly Pick<EtfFundSummary, "status">[]): HoldingsFreshness | null {
  if (funds.length === 0) return null;
  const asOf = funds.reduce((latest, { status }) => (status.holdingsAsOf > latest ? status.holdingsAsOf : latest), "");
  const newest = funds.filter(({ status }) => status.holdingsAsOf === asOf);
  const updates = newest.flatMap(({ status }) => status.holdingsUpdatedAt ?? []);
  return {
    asOf,
    updatedAt: updates.length === 0 ? null : Math.max(...updates),
    failed: funds.every(({ status }) => status.refreshFailed),
    olderFunds: funds.length - newest.length,
  };
}
