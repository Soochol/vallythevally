import type { SymbolCode } from "../api/generated/SymbolCode";
import type { MarketSocketLike } from "../feed/marketSocket";
import { isIndexCode } from "../lib/symbol";
import { isIntraday } from "../lib/time";
import type { ShownVenue } from "../lib/venue";
import type { CellView } from "./chartTypes";
import { usesProgramNet } from "./indicators/custom";
import { isForeignBrokerFlow, isProgramFlow, isTapeVelocity, isTickCvd } from "./indicators/kinds";
import type { IndicatorLayer } from "./indicators/layer";
import { chartIndicators } from "./indicators/shown";

export class ChartMicroFeeds {
  private tradeFeedSub: { symbol: SymbolCode; venue: ShownVenue | null; stop: () => void } | null = null;
  private programFeedSub: { symbol: SymbolCode; stop: () => void } | null = null;
  private brokerFeedSub: { symbol: SymbolCode; stop: () => void } | null = null;

  constructor(
    private readonly socket: MarketSocketLike | undefined,
    private readonly indicators: IndicatorLayer,
    private readonly disposed: () => boolean,
  ) {}

  stop(): void {
    this.tradeFeedSub?.stop();
    this.tradeFeedSub = null;
    this.programFeedSub?.stop();
    this.programFeedSub = null;
    this.brokerFeedSub?.stop();
    this.brokerFeedSub = null;
  }

  sync(view: CellView | null, active: boolean, liveAllowed: boolean): void {
    const socket = this.socket;
    this.indicators.setMicroLive(liveAllowed);
    const eligible = active && liveAllowed && view !== null && socket !== undefined && !isIndexCode(view.symbol) && isIntraday(view.period);
    const wantTrades = eligible && view.settings.indicators.some(
      (c) => c.visible && (isTickCvd(c.spec) || isTapeVelocity(c.spec) || (isProgramFlow(c.spec) && c.spec.showShare)),
    );
    const wantProgram = eligible && chartIndicators(view.settings, view.period).some((c) => (isProgramFlow(c.spec) || usesProgramNet(c.spec)) && c.visible);
    const wantBrokers = eligible && view.settings.indicators.some((c) => isForeignBrokerFlow(c.spec) && c.visible);

    if (!wantTrades) {
      this.tradeFeedSub?.stop();
      this.tradeFeedSub = null;
    } else if (!this.tradeFeedSub || this.tradeFeedSub.symbol !== view.symbol || this.tradeFeedSub.venue !== view.venue) {
      this.tradeFeedSub?.stop();
      const symbol = view.symbol;
      const venue = view.venue;
      const stop = socket.subscribeFeed({ symbol, kind: "trades", venue: venue ?? "combined" }, (m) => {
        if (this.disposed() || m.type !== "feed_trades") return;
        this.indicators.applyLiveTrades(symbol, m.trades);
      });
      this.tradeFeedSub = { symbol, venue, stop };
    }

    if (!wantProgram) {
      this.programFeedSub?.stop();
      this.programFeedSub = null;
    } else if (!this.programFeedSub || this.programFeedSub.symbol !== view.symbol) {
      this.programFeedSub?.stop();
      const symbol = view.symbol;
      const stop = socket.subscribeFeed({ symbol, kind: "program" }, (m) => {
        if (this.disposed() || m.type !== "feed_program") return;
        this.indicators.applyLiveProgram(symbol, m.row);
      });
      this.programFeedSub = { symbol, stop };
    }

    if (!wantBrokers) {
      this.brokerFeedSub?.stop();
      this.brokerFeedSub = null;
    } else if (!this.brokerFeedSub || this.brokerFeedSub.symbol !== view.symbol) {
      this.brokerFeedSub?.stop();
      const symbol = view.symbol;
      const stop = socket.subscribeFeed({ symbol, kind: "brokers" }, (m) => {
        if (this.disposed() || m.type !== "feed_brokers") return;
        this.indicators.applyLiveBrokers(symbol, m.brokers);
      });
      this.brokerFeedSub = { symbol, stop };
    }
  }
}
