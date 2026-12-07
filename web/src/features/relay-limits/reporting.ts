import type { FeedChannel } from "../../api/generated/contract/FeedChannel";
import type { HubFeed } from "../../feed/client";
import type { HubEvent } from "../../feed/protocol";
import { relayLimitReasonOf, useRelayLimitsStore } from "../../stores/relayLimits";

const QUOTA_CHANNELS: ReadonlySet<FeedChannel> = new Set<FeedChannel>(["trades", "book", "bars", "program", "brokers", "after_hours"]);

type Subscribable = Pick<HubFeed, "subscribe">;

const reporting = new WeakMap<Subscribable, Subscribable>();

function observe(symbol: string, event: HubEvent): void {
  const limits = useRelayLimitsStore.getState();
  if (event.type === "subscribed") return limits.release(symbol);
  if (event.type !== "rejected") return;
  const reason = relayLimitReasonOf(event.reason);
  if (reason !== null) limits.limit(symbol, reason);
}

export function reportRelayLimits(feed: Subscribable): Subscribable {
  const known = reporting.get(feed);
  if (known) return known;
  const holders = new Map<string, number>();
  const reported: Subscribable = {
    subscribe: (ref, handler) => {
      if (!QUOTA_CHANNELS.has(ref.channel)) return feed.subscribe(ref, handler);
      holders.set(ref.symbol, (holders.get(ref.symbol) ?? 0) + 1);
      const stop = feed.subscribe(ref, (event) => {
        observe(ref.symbol, event);
        handler(event);
      });
      return () => {
        stop();
        const left = (holders.get(ref.symbol) ?? 1) - 1;
        if (left > 0) return holders.set(ref.symbol, left);
        holders.delete(ref.symbol);
        useRelayLimitsStore.getState().release(ref.symbol);
      };
    },
  };
  reporting.set(feed, reported);
  return reported;
}
