import { useMemo } from "react";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { Venue } from "../../api/generated/Venue";
import { useFeedLink, useMarketSource } from "../../stores/kiwoomLink";
import { useVenue } from "../../stores/ui";
import { buildRankQuery } from "../phone-rank/rankModel";
import { type RankingFeed, useRankingFeed } from "../ranking/useRankingFeed";
import { rankingKindOn } from "../status/marketFeed";
import { HOME_RANKING_LIMIT, HOME_TAPE_LIMIT, type HomeRankingListKind } from "./homeModel";

export type HomeRankingKind = HomeRankingListKind;

export interface HomeRanking {
  readonly kind: HomeRankingKind;
  readonly connected: boolean;
  readonly kindOn: boolean;
  readonly feed: RankingFeed;
  readonly rows: readonly RankingRow[];
}

const NOOP = () => {};
const ROW_LIMIT = Math.max(HOME_RANKING_LIMIT, HOME_TAPE_LIMIT);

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
  const rows = useMemo(() => (feed.page?.rows ?? []).slice(0, ROW_LIMIT), [feed.page?.rows]);
  return { kind, connected, kindOn, feed, rows };
}
