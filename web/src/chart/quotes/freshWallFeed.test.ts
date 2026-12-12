import { describe, expect, it, vi } from "vitest";
import type { FreshWallsPage } from "../../api/generated/FreshWallsPage";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { ApiRequestError } from "../../api/http";
import type { FeedRequest } from "../../feed/marketSocket";
import type { ScreenFeedEvent } from "../../feed/lossGate";
import type { ShownVenue } from "../../lib/venue";
import { FreshWallFeed } from "./freshWallFeed";

const dayUnix = (iso: string): UnixSeconds => (Date.parse(iso) / 1000) as UnixSeconds;

const barAt = (iso: string) => ({ t: dayUnix(iso) });

function wallPage(date: string, source: FreshWallsPage["source"], bornIso?: string): FreshWallsPage {
  const bornMs = bornIso ? Date.parse(bornIso) : Date.parse("2026-11-25T09:05:00+09:00");
  return {
    symbol: "005930",
    date,
    source,
    windowMs: 600_000,
    walls:
      source === "none"
        ? []
        : [
            {
              wall: {
                id: 1,
                side: "ask",
                lowWon: 70_100,
                highWon: 70_200,
                bornMs,
                addedFromMs: bornMs - 5_000,
                addedToMs: bornMs - 1_000,
                qty: 5_000,
                peakQty: 5_000,
                levelMedianQty: 400,
              },
              endedMs: null,
              points: [{ recvMs: bornMs, qty: 5_000 }],
            },
          ],
  };
}

describe("FreshWallFeed", () => {
  it("computes state from currentDates and tracks per-date empty and failed states independently", async () => {
    const fetch = vi.fn(async (_symbol: string, date: string): Promise<FreshWallsPage> => {
      if (date === "20261125") return wallPage(date, "store", "2026-11-25T09:05:00+09:00");
      if (date === "20261124") return wallPage(date, "none");
      throw new Error("network");
    });
    const feed = new FreshWallFeed("005930", "combined" as ShownVenue, 10, {
      fetch,
      subscribe: () => () => {},
      now: () => dayUnix("2026-11-25T10:00:00+09:00"),
      changed: () => {},
    });

    feed.cover([barAt("2026-11-25T09:00:00+09:00")]);
    await vi.waitFor(() => expect(feed.state).toBe("ready"));
    expect(feed.stateForDate("20261125")).toBe("ready");

    feed.cover([barAt("2026-11-24T09:00:00+09:00")]);
    expect(feed.state).toBe("loading");
    await vi.waitFor(() => expect(feed.state).toBe("empty"));
    expect(feed.stateForDate("20261124")).toBe("empty");

    feed.cover([barAt("2026-11-23T09:00:00+09:00")]);
    expect(feed.state).toBe("loading");
    await vi.waitFor(() => expect(feed.state).toBe("failed"));
    expect(feed.stateForDate("20261123")).toBe("failed");

    feed.cover([barAt("2026-11-24T09:00:00+09:00"), barAt("2026-11-25T09:00:00+09:00")]);
    expect(feed.state).toBe("ready");
    expect(feed.stateForDate("20261124")).toBe("empty");
    expect(feed.stateForDate("20261125")).toBe("ready");

    feed.dispose();
  });

  it("evicts least-recently-used dates past maxCachedDates while keeping currently covered dates", async () => {
    const fetch = vi.fn(async (_symbol: string, date: string): Promise<FreshWallsPage> => {
      const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T09:05:00+09:00`;
      return wallPage(date, "store", iso);
    });
    const feed = new FreshWallFeed("005930", "combined" as ShownVenue, 10, {
      fetch,
      subscribe: () => () => {},
      now: () => dayUnix("2026-11-30T10:00:00+09:00"),
      changed: () => {},
      maxCachedDates: 2,
    });

    feed.cover([barAt("2026-11-25T09:00:00+09:00")]);
    await vi.waitFor(() => expect(feed.stateForDate("20261125")).toBe("ready"));
    feed.cover([barAt("2026-11-26T09:00:00+09:00")]);
    await vi.waitFor(() => expect(feed.stateForDate("20261126")).toBe("ready"));
    feed.cover([barAt("2026-11-25T09:00:00+09:00")]);
    feed.cover([barAt("2026-11-27T09:00:00+09:00")]);
    await vi.waitFor(() => expect(feed.stateForDate("20261127")).toBe("ready"));

    expect(feed.stateForDate("20261125")).toBe("ready");
    expect(feed.stateForDate("20261126")).toBe("loading");
    expect(feed.book.bands()).toHaveLength(2);

    feed.cover([barAt("2026-11-26T09:00:00+09:00")]);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    feed.dispose();
  });

  it("stops live micro subscriptions when liveEnabled is false and subscribes to combined venue", async () => {
    const unsub = vi.fn();
    const requests: FeedRequest[] = [];
    const subscribe = vi.fn((req: FeedRequest, _handler: (m: ScreenFeedEvent) => void) => {
      requests.push(req);
      return unsub;
    });
    const feed = new FreshWallFeed("005930", "krx" as ShownVenue, 10, {
      fetch: async (_s, date) => wallPage(date, "flow"),
      subscribe,
      now: () => dayUnix("2026-11-25T10:00:00+09:00"),
      changed: () => {},
    });

    feed.cover([barAt("2026-11-25T09:00:00+09:00")]);
    expect(requests).toEqual([{ symbol: "005930", kind: "micro", venue: "combined" }]);

    feed.setLiveEnabled(false);
    expect(unsub).toHaveBeenCalledTimes(1);

    feed.setLiveEnabled(true);
    expect(subscribe).toHaveBeenCalledTimes(2);
    feed.dispose();
  });

  it("drops evicted dates from fetched when live applyChange prunes the book", async () => {
    const callbacks: {
      handler: ((m: ScreenFeedEvent) => void) | null;
      resolveToday: ((page: FreshWallsPage) => void) | null;
    } = { handler: null, resolveToday: null };
    const fetch = vi.fn(async (_symbol: string, date: string): Promise<FreshWallsPage> => {
      if (date === "20261127") {
        return new Promise<FreshWallsPage>((resolve) => {
          callbacks.resolveToday = resolve;
        });
      }
      const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T09:05:00+09:00`;
      return wallPage(date, "store", iso);
    });
    const feed = new FreshWallFeed("005930", "combined" as ShownVenue, 10, {
      fetch,
      subscribe: (_req, fn) => {
        callbacks.handler = fn;
        return () => {
          callbacks.handler = null;
        };
      },
      now: () => dayUnix("2026-11-27T10:00:00+09:00"),
      changed: () => {},
      maxCachedDates: 2,
    });

    feed.cover([barAt("2026-11-25T09:00:00+09:00")]);
    await vi.waitFor(() => expect(feed.stateForDate("20261125")).toBe("ready"));
    feed.cover([barAt("2026-11-26T09:00:00+09:00")]);
    await vi.waitFor(() => expect(feed.stateForDate("20261126")).toBe("ready"));

    feed.cover([barAt("2026-11-27T09:00:00+09:00")]);
    const liveBornMs = Date.parse("2026-11-27T09:10:00+09:00");
    callbacks.handler?.({
      type: "feed_fresh_wall",
      sub: "micro",
      change: {
        kind: "appeared",
        recvMs: liveBornMs,
        wall: {
          id: 9,
          side: "bid",
          lowWon: 70_000,
          highWon: 70_100,
          bornMs: liveBornMs,
          addedFromMs: liveBornMs - 2_000,
          addedToMs: liveBornMs - 1_000,
          qty: 6_000,
          peakQty: 6_000,
          levelMedianQty: 500,
        },
      },
    });
    expect(feed.stateForDate("20261125")).toBe("loading");

    callbacks.resolveToday?.(wallPage("20261127", "flow", "2026-11-27T09:05:00+09:00"));
    await vi.waitFor(() => expect(feed.stateForDate("20261127")).toBe("ready"));

    feed.cover([barAt("2026-11-25T09:00:00+09:00")]);
    await vi.waitFor(() => expect(feed.stateForDate("20261125")).toBe("ready"));
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(feed.book.bands().some((b) => b.bornMs === Date.parse("2026-11-25T09:05:00+09:00"))).toBe(true);
    feed.dispose();
  });

  it("retries transient 429 and 503 failures after retryAt or re-entry without sticking permanently", async () => {
    vi.useFakeTimers();
    try {
      let currentNow = dayUnix("2026-11-25T10:00:00+09:00");
      let attempts429 = 0;
      let attempts503 = 0;
      const fetch = vi.fn(async (_symbol: string, date: string): Promise<FreshWallsPage> => {
        if (date === "20261124") {
          attempts429++;
          if (attempts429 === 1) {
            throw new ApiRequestError("kiwoom_unavailable", "too many", {
              reason: "rate_limited",
              retryAt: currentNow + 10,
            });
          }
          return wallPage(date, "store", "2026-11-24T09:05:00+09:00");
        }
        if (date === "20261123") {
          attempts503++;
          if (attempts503 === 1) {
            throw new ApiRequestError("collector_unavailable", "서버 응답을 읽지 못했습니다 (HTTP 503)");
          }
          return wallPage(date, "store", "2026-11-23T09:05:00+09:00");
        }
        return wallPage(date, "store", "2026-11-25T09:05:00+09:00");
      });

      const feed = new FreshWallFeed("005930", "combined" as ShownVenue, 10, {
        fetch,
        subscribe: () => () => {},
        now: () => currentNow,
        changed: () => {},
      });

      feed.cover([barAt("2026-11-24T09:00:00+09:00")]);
      await vi.waitFor(() => expect(feed.stateForDate("20261124")).toBe("failed"));
      expect(attempts429).toBe(1);

      currentNow += 5;
      feed.cover([barAt("2026-11-24T09:00:00+09:00")]);
      expect(attempts429).toBe(1);

      currentNow += 5;
      feed.cover([barAt("2026-11-24T09:00:00+09:00")]);
      await vi.waitFor(() => expect(feed.stateForDate("20261124")).toBe("ready"));
      expect(attempts429).toBe(2);

      feed.cover([barAt("2026-11-23T09:00:00+09:00")]);
      await vi.waitFor(() => expect(feed.stateForDate("20261123")).toBe("failed"));
      expect(attempts503).toBe(1);

      currentNow += 5;
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.waitFor(() => expect(feed.stateForDate("20261123")).toBe("ready"));
      expect(attempts503).toBe(2);

      feed.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
