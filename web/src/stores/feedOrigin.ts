import { create } from "zustand";
import { type FeedOrigin, type HubEvent, type StreamId, type StreamRef, streamId } from "../feed/protocol";

type SecondaryStreams = ReadonlyMap<StreamId, StreamRef>;

interface FeedOriginStore {
  secondary: SecondaryStreams;
  restSecondary: boolean;
  dismissed: boolean;
  apply(event: HubEvent): void;
  forget(ref: StreamRef): void;
  setRestSecondary(active: boolean): void;
  dismiss(): void;
}

const without = (streams: SecondaryStreams, id: StreamId): SecondaryStreams => {
  if (!streams.has(id)) return streams;
  const next = new Map(streams);
  next.delete(id);
  return next;
};

const withStream = (streams: SecondaryStreams, ref: StreamRef): SecondaryStreams => (streams.has(streamId(ref)) ? streams : new Map(streams).set(streamId(ref), ref));

const isActive = (state: Pick<FeedOriginStore, "secondary" | "restSecondary">): boolean => state.restSecondary || state.secondary.size > 0;

const settled = (state: FeedOriginStore, patch: Partial<Pick<FeedOriginStore, "secondary" | "restSecondary">>): Partial<FeedOriginStore> => {
  const next = { ...state, ...patch };
  return isActive(next) ? patch : { ...patch, dismissed: false };
};

export const useFeedOriginStore = create<FeedOriginStore>()((set) => ({
  secondary: new Map(),
  restSecondary: false,
  dismissed: false,
  apply: (event) => {
    switch (event.type) {
      case "link": {
        const id = streamId(event.stream);
        return set((s) => settled(s, { secondary: event.live && event.origin === "secondary" ? withStream(s.secondary, event.stream) : without(s.secondary, id) }));
      }
      case "subscribed":
      case "rejected": {
        const id = streamId(event.stream);
        return set((s) => (s.secondary.has(id) ? settled(s, { secondary: without(s.secondary, id) }) : s));
      }
      case "frame":
        return;
    }
  },
  forget: (ref) => set((s) => (s.secondary.has(streamId(ref)) ? settled(s, { secondary: without(s.secondary, streamId(ref)) }) : s)),
  setRestSecondary: (active) => set((s) => (s.restSecondary === active ? s : settled(s, { restSecondary: active }))),
  dismiss: () => set((s) => (s.dismissed || !isActive(s) ? s : { dismissed: true })),
}));

export const applyFeedOriginEvent = (event: HubEvent): void => useFeedOriginStore.getState().apply(event);
export const forgetFeedOrigin = (ref: StreamRef): void => useFeedOriginStore.getState().forget(ref);
export const noteRestSecondary = (active: boolean): void => useFeedOriginStore.getState().setRestSecondary(active);

const symbolIsSecondary = (streams: SecondaryStreams, symbol: string): boolean => {
  for (const ref of streams.values()) if (ref.symbol === symbol) return true;
  return false;
};

export const feedOriginOf = (ref: StreamRef): FeedOrigin => (useFeedOriginStore.getState().secondary.has(streamId(ref)) ? "secondary" : "primary");
export const useFeedOrigin = (ref: StreamRef): FeedOrigin => useFeedOriginStore((s) => (s.secondary.has(streamId(ref)) ? "secondary" : "primary"));
export const useSymbolSecondary = (symbol: string): boolean => useFeedOriginStore((s) => symbolIsSecondary(s.secondary, symbol));
export const useSecondaryActive = (): boolean => useFeedOriginStore(isActive);
