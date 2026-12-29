import type { Ranking } from "../api/generated/Ranking";

export const defaultRanking = (): Ranking => ({
  kind: "tradeAmount",
  market: "all",
  venue: "combined",
  excludes: { etfEtn: true, preferred: false },
  excludeManaged: false,
});
