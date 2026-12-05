import { create } from "zustand";
import { type FeedOrigin, type HubEvent, type StreamId, type StreamRef, streamId } from "../feed/protocol";

interface FeedOriginStore {
  secondary: ReadonlySet<StreamId>;
  apply(event: HubEvent): void;
  forget(ref: StreamRef): void;
}

const without = (set: ReadonlySet<StreamId>, id: StreamId): ReadonlySet<StreamId> => {
  if (!set.has(id)) return set;
  const next = new Set(set);
  next.delete(id);
  return next;
};

const withId = (set: ReadonlySet<StreamId>, id: StreamId): ReadonlySet<StreamId> => (set.has(id) ? set : new Set(set).add(id));

export const useFeedOriginStore = create<FeedOriginStore>()((set) => ({
  secondary: new Set(),
  apply: (event) => {
    switch (event.type) {
      case "link": {
        const id = streamId(event.stream);
        return set((s) => ({ secondary: event.live && event.origin === "secondary" ? withId(s.secondary, id) : without(s.secondary, id) }));
      }
      case "subscribed":
      case "rejected": {
        const id = streamId(event.stream);
        return set((s) => (s.secondary.has(id) ? { secondary: without(s.secondary, id) } : s));
      }
      case "frame":
        return;
    }
  },
  forget: (ref) => set((s) => (s.secondary.has(streamId(ref)) ? { secondary: without(s.secondary, streamId(ref)) } : s)),
}));

export const applyFeedOriginEvent = (event: HubEvent): void => useFeedOriginStore.getState().apply(event);
export const forgetFeedOrigin = (ref: StreamRef): void => useFeedOriginStore.getState().forget(ref);

export const feedOriginOf = (ref: StreamRef): FeedOrigin => (useFeedOriginStore.getState().secondary.has(streamId(ref)) ? "secondary" : "primary");
export const useFeedOrigin = (ref: StreamRef): FeedOrigin => useFeedOriginStore((s) => (s.secondary.has(streamId(ref)) ? "secondary" : "primary"));
export const useSecondaryStreamCount = (): number => useFeedOriginStore((s) => s.secondary.size);
