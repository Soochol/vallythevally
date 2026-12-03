import type { ViState } from "../api/generated/ViState";
import type { ViRow } from "../api/generated/contract/ViRow";
import type { ViRoute } from "../api/socket";
import type { HubFeed } from "./client";
import { VI_STREAM_SYMBOL } from "./frame";

const optionalSeconds = (atMs: number | null): number | null => (atMs === null ? null : Math.floor(atMs / 1000));

export function legacyViState(row: ViRow): ViState {
  return {
    symbol: row.code,
    market: row.market,
    active: row.active,
    direction: row.direction,
    triggerPrice: row.triggerPrice,
    base: row.base,
    triggeredAt: optionalSeconds(row.triggeredAtMs),
    releasedAt: optionalSeconds(row.releasedAtMs),
  };
}

export function hubViRoute(feed: Pick<HubFeed, "subscribe">): ViRoute {
  return {
    subscribe: (emit) =>
      feed.subscribe({ channel: "vi", venue: "combined", symbol: VI_STREAM_SYMBOL }, (event) => {
        if (event.type === "rejected" || (event.type === "link" && !event.live)) {
          emit({ type: "vi_reset" });
          return;
        }
        if ((event.type !== "frame" && event.type !== "cache") || event.frame.body.channel !== "vi") return;
        const { reset, rows } = event.frame.body.data;
        if (reset) {
          emit({ type: "vi_snapshot", states: rows.map(legacyViState) });
          return;
        }
        for (const row of rows) emit({ type: "vi_update", state: legacyViState(row) });
      }),
  };
}
