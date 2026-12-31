import type { Ranking } from "./generated/Ranking";
import type { RankingFlowPage } from "./generated/RankingFlowPage";
import type { RankingFlowRequest } from "./generated/RankingFlowRequest";
import type { RankingPage } from "./generated/RankingPage";
import type { RankingRequest } from "./generated/RankingRequest";
import type { RankingTrigger } from "./generated/RankingTrigger";
import { sendJson } from "./http";

export const fetchRanking = (ranking: Ranking, pages: number, trigger: RankingTrigger) =>
  sendJson<RankingPage>("POST", "/api/rankings", JSON.stringify({ ranking, pages, trigger } satisfies RankingRequest));

export const fetchRankingFlow = (ranking: Ranking, signal?: AbortSignal) =>
  sendJson<RankingFlowPage>("POST", "/api/rankings/flow", JSON.stringify({ ranking } satisfies RankingFlowRequest), { signal });
