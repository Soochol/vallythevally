import { usePublicMode } from "../../api/serverMode";
import { useMarketSource } from "../../stores/kiwoomLink";
import { feedBrokerOf } from "../status/marketFeed";
import { FeedUnavailable } from "./CardPart";

export type StockListSupport = "supported" | "public" | "noFeed";

export const PUBLIC_STOCK_LIST_TEXT = "공개 서버는 이 목록을 제공하지 않습니다";

export function useStockListSupport(): StockListSupport {
  const publicMode = usePublicMode();
  const kiwoomFeed = feedBrokerOf(useMarketSource()) !== "kis";
  if (publicMode) return "public";
  return kiwoomFeed ? "supported" : "noFeed";
}

export function StockListUnavailable({ support }: { support: Exclude<StockListSupport, "supported"> }) {
  if (support === "noFeed") return <FeedUnavailable />;
  return (
    <div className="mk-unavailable" data-testid="public-unsupported">
      <p className="mk-empty">{PUBLIC_STOCK_LIST_TEXT}</p>
    </div>
  );
}
