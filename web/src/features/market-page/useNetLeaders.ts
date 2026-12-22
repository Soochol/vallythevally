import { useState } from "react";
import type { RankingInvestor } from "../../api/generated/RankingInvestor";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { usePublicMode } from "../../api/serverMode";
import { useMarketNetLeaders } from "../../session/marketOverview";
import { useMarketSource } from "../../stores/kiwoomLink";
import { useMarketDayState } from "../../stores/marketClosed";
import { feedBrokerOf } from "../status/marketFeed";

export function useNetLeaders(enabled: boolean) {
  const [investor, setInvestor] = useState<RankingInvestor>("foreign");
  const publicMode = usePublicMode();
  const source = useMarketSource();
  const supported = publicMode || feedBrokerOf(source) !== "kis";
  const active = enabled && supported;
  const query = useMarketNetLeaders(investor, { enabled: active });
  const nowSec = useMarketSessionSeconds(active, false);
  const { session } = useMarketDayState(nowSec);
  return { investor, setInvestor, supported, query, session };
}
