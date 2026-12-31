import { createContext } from "react";
import type { RankingFlow } from "./rankingFlow";

export const RankingFlowContext = createContext<RankingFlow | null>(null);
