import { useMemo } from "react";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingRow } from "../../api/generated/RankingRow";
import { useFeedLink, useMarketSource } from "../../stores/kiwoomLink";
import { useVenue } from "../../stores/ui";
import { buildRankQuery } from "../phone-rank/rankModel";
import { type RankingFeed, useRankingFeed } from "../ranking/useRankingFeed";
import { rankingKindOn } from "../status/marketFeed";
import { HOME_RANKING_LIMIT, HOME_TAPE_LIMIT } from "./homeModel";

export type HomeRankingKind = "tradeAmount" | "gainers" | "losers";

export interface HomeRanking {
  readonly kind: HomeRankingKind;
  readonly connected: boolean;
  readonly kindOn: boolean;
  readonly feed: RankingFeed;
  readonly rows: readonly RankingRow[];
}

const NOOP = () => {};
const ROW_LIMIT = Math.max(HOME_RANKING_LIMIT, HOME_TAPE_LIMIT);

export function useHomeRanking(kind: HomeRankingKind, paused: boolean): HomeRanking {
  const venue = useVenue();
  const link = useFeedLink();
  const source = useMarketSource();
  const connected = link === null || link.state === "connected";
  const ranking = useMemo<Ranking>(() => buildRankQuery(kind, venue, "all"), [kind, venue]);
  const kindOn = rankingKindOn(source, ranking.kind);
  const feed = useRankingFeed(ranking, connected && kindOn, true, NOOP, paused);
  const rows = useMemo(() => (feed.page?.rows ?? []).slice(0, ROW_LIMIT), [feed.page?.rows]);
  return { kind, connected, kindOn, feed, rows };
}
