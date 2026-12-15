import type { HubFeed } from "./client";
import { CHANNEL_QUOTA_PRIORITY } from "./hub";
import type { HubEvent, SubscribeOptions } from "./protocol";
import { relayLimitReasonOf, useRelayLimitsStore } from "../stores/relayLimits";

type Subscribable = Pick<HubFeed, "subscribe"> & Partial<Pick<HubFeed, "batch">>;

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
  const subscribe: HubFeed["subscribe"] = (ref, handler, options?: SubscribeOptions) => {
    if (CHANNEL_QUOTA_PRIORITY[ref.channel] === null) {
      return options !== undefined ? feed.subscribe(ref, handler, options) : feed.subscribe(ref, handler);
    }
    holders.set(ref.symbol, (holders.get(ref.symbol) ?? 0) + 1);
    const wrapped = (event: HubEvent) => {
      observe(ref.symbol, event);
      handler(event);
    };
    const stop = options !== undefined ? feed.subscribe(ref, wrapped, options) : feed.subscribe(ref, wrapped);
    return () => {
      stop();
      const left = (holders.get(ref.symbol) ?? 1) - 1;
      if (left > 0) return holders.set(ref.symbol, left);
      holders.delete(ref.symbol);
      useRelayLimitsStore.getState().release(ref.symbol);
    };
  };
  const reported: Subscribable = feed.batch
    ? { subscribe, batch: (run) => feed.batch!(run) }
    : { subscribe };
  reporting.set(feed, reported);
  return reported;
}
