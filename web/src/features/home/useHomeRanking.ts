import { useMemo } from "react";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { Venue } from "../../api/generated/Venue";
import { useFeedLink, useMarketSource } from "../../stores/kiwoomLink";
import { useVenue } from "../../stores/ui";
import { buildRankQuery } from "../phone-rank/rankModel";
import { type RankingFeed, useRankingFeed } from "../ranking/useRankingFeed";
import { rankingKindOn } from "../status/marketFeed";
import type { HomeRankingListKind } from "./homeModel";

export type HomeRankingKind = HomeRankingListKind;

export interface HomeRanking {
  readonly kind: HomeRankingKind;
  readonly connected: boolean;
  readonly kindOn: boolean;
  readonly feed: RankingFeed;
  readonly rows: readonly RankingRow[];
}

const NOOP = () => {};
const NO_ROWS: readonly RankingRow[] = Object.freeze([]);

function homeRankingQuery(kind: HomeRankingKind, venue: Venue): Ranking {
  if (kind === "foreignNetBuy" || kind === "institutionNetBuy") {
    return {
      kind: "investorNetBuy",
      market: "all",
      investor: kind === "foreignNetBuy" ? "foreign" : "institution",
      direction: "netBuy",
      unit: "amount",
      excludes: { etfEtn: true, preferred: false },
    };
  }
  return buildRankQuery(kind, venue, "all");
}

export function useHomeRanking(kind: HomeRankingKind, paused: boolean): HomeRanking {
  const venue = useVenue();
  const link = useFeedLink();
  const source = useMarketSource();
  const connected = link === null || link.state === "connected";
  const ranking = useMemo(() => homeRankingQuery(kind, venue), [kind, venue]);
  const kindOn = rankingKindOn(source, ranking.kind);
  const feed = useRankingFeed(ranking, connected && kindOn, true, NOOP, paused);
  return { kind, connected, kindOn, feed, rows: feed.page?.rows ?? NO_ROWS };
}
