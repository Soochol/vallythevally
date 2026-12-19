import type { ScreenFeedEvent } from "../feed/lossGate";
import type { FeedRequest } from "../feed/marketSocket";
import type { LiveTapeSocket } from "../features/market-window/useLiveTape";

interface FakeSubscription {
  readonly request: FeedRequest;
  readonly handler: (event: ScreenFeedEvent) => void;
  open: boolean;
}

export interface FakeFeedSocket {
  readonly socket: LiveTapeSocket;
  readonly emit: (event: ScreenFeedEvent) => void;
  readonly openRequests: () => FeedRequest[];
  readonly subscribeCount: () => number;
}

export function fakeFeedSocket(): FakeFeedSocket {
  const subscriptions: FakeSubscription[] = [];
  return {
    socket: {
      subscribeFeed: (request, handler) => {
        const subscription: FakeSubscription = { request, handler, open: true };
        subscriptions.push(subscription);
        return () => {
          subscription.open = false;
        };
      },
    },
    emit: (event) => {
      for (const subscription of subscriptions) if (subscription.open) subscription.handler(event);
    },
    openRequests: () => subscriptions.filter((subscription) => subscription.open).map((subscription) => subscription.request),
    subscribeCount: () => subscriptions.length,
  };
}

export interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
