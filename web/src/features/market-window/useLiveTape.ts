import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SubErrorCode } from "../../api/generated/SubErrorCode";
import type { ScreenFeedEvent } from "../../feed/lossGate";
import type { FeedRequest, MarketSocketLike } from "../../feed/marketSocket";
import { useFrameFold } from "../../lib/useFrameFold";

export type LiveTapeSocket = Pick<MarketSocketLike, "subscribeFeed">;

export interface LiveTapeSource<S> {
  readonly socket: LiveTapeSocket;
  readonly request: FeedRequest;
  readonly sourceKey: string;
  readonly active: boolean;
  readonly empty: S;
  readonly resumed: (live: S) => S;
  readonly received: (event: ScreenFeedEvent, live: S) => S;
  readonly shownWhileHeld?: (held: S, live: S) => S;
  readonly reloadHistory?: () => Promise<unknown>;
}

export interface LiveTape<S> {
  readonly shown: S;
  readonly rejected: SubErrorCode | null;
  readonly fold: (change: (live: S) => S) => void;
  readonly settle: (change?: (live: S) => S) => void;
}

interface Held<S> {
  readonly sourceKey: string;
  readonly live: S;
  readonly shownUntilHistory: S | null;
}

interface Rejection {
  readonly sourceKey: string;
  readonly code: SubErrorCode;
}

const unchanged = <S,>(live: S): S => live;

export function useLiveTape<S>(source: LiveTapeSource<S>): LiveTape<S> {
  const { socket, sourceKey, active } = source;
  const latest = useRef(source);
  latest.current = source;
  const [held, foldHeld] = useFrameFold<Held<S>>(() => ({ sourceKey, live: source.empty, shownUntilHistory: null }));
  const [rejection, setRejection] = useState<Rejection | null>(null);
  const wasActive = useRef(active);
  const resumeRun = useRef(0);
  const resumedKey = useRef(sourceKey);

  const change = useCallback(
    (next: (live: S) => S, settles: boolean) =>
      foldHeld((previous) => {
        const same = previous.sourceKey === sourceKey;
        const live = next(same ? previous.live : latest.current.empty);
        const shownUntilHistory = same && !settles ? previous.shownUntilHistory : null;
        if (same && live === previous.live && shownUntilHistory === previous.shownUntilHistory) return previous;
        return { sourceKey, live, shownUntilHistory };
      }),
    [foldHeld, sourceKey],
  );
  const fold = useCallback((next: (live: S) => S) => change(next, false), [change]);
  const settle = useCallback((next: (live: S) => S = unchanged) => change(next, true), [change]);

  useEffect(() => {
    if (resumedKey.current !== sourceKey) {
      resumedKey.current = sourceKey;
      resumeRun.current += 1;
    }
    if (!active) {
      wasActive.current = false;
      resumeRun.current += 1;
      return;
    }
    if (!wasActive.current) {
      wasActive.current = true;
      foldHeld((previous) =>
        previous.sourceKey === sourceKey
          ? { sourceKey, live: latest.current.resumed(previous.live), shownUntilHistory: previous.shownUntilHistory ?? previous.live }
          : { sourceKey, live: latest.current.empty, shownUntilHistory: null },
      );
      setRejection(null);
      const reloadHistory = latest.current.reloadHistory;
      if (reloadHistory !== undefined) {
        const run = ++resumeRun.current;
        void reloadHistory().finally(() => {
          if (resumeRun.current === run) settle();
        });
      }
    }
    const stopFeed = socket.subscribeFeed(latest.current.request, (event) => {
      if (event.type === "sub_error") {
        setRejection({ sourceKey, code: event.code });
        return;
      }
      if (event.type === "feed_subscribed" || event.type === "resync") setRejection(null);
      fold((live) => latest.current.received(event, live));
    });
    return stopFeed;
  }, [socket, sourceKey, active, fold, foldHeld, settle]);

  const shown = useMemo(() => {
    if (held.sourceKey !== sourceKey) return source.empty;
    if (held.shownUntilHistory === null) return held.live;
    return source.shownWhileHeld === undefined ? held.shownUntilHistory : source.shownWhileHeld(held.shownUntilHistory, held.live);
  }, [held, sourceKey, source.empty, source.shownWhileHeld]);

  return { shown, rejected: rejection !== null && rejection.sourceKey === sourceKey ? rejection.code : null, fold, settle };
}
