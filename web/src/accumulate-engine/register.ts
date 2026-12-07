import type { AccumulateHook, AccumulateHookFactory, AccumulateHost } from "../vault/engine/accumulateHook";
import type { DeskEvent } from "../vault/engine/types";
import type { EngineKeyListing, EnginePlace } from "../vault/protocol";

export const createAccumulateHook: AccumulateHookFactory = (host: AccumulateHost): AccumulateHook => {
  let inner: AccumulateHook | null = null;
  let loading: Promise<AccumulateHook | null> | null = null;
  let ready = false;
  let disposed = false;
  let epoch = 0;

  const ensureLoaded = (): Promise<AccumulateHook | null> => {
    if (disposed || host.place() !== "app") return Promise.resolve(null);
    if (inner !== null) return Promise.resolve(inner);
    if (loading !== null) return loading;
    loading = Promise.all([import("./scheduler"), host.loadWasm ? host.loadWasm() : Promise.resolve(null)])
      .then(async ([mod, bytes]) => {
        if (bytes !== null) await mod.initAccumulateWasm(bytes);
        if (disposed || host.place() !== "app") return null;
        const created = mod.createAccumulateScheduler(host);
        inner = created;
        return created;
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  };

  return {
    onReady: () => {
      ready = true;
      const myEpoch = ++epoch;
      if (host.place() !== "app") return;
      if (inner !== null) {
        inner.onReady?.();
        return;
      }
      void ensureLoaded().then(
        (hook) => {
          if (hook && ready && !disposed && epoch === myEpoch && host.place() === "app") {
            hook.onReady?.();
          }
        },
        () => undefined,
      );
    },
    onLocked: () => {
      ready = false;
      epoch += 1;
      inner?.onLocked?.();
    },
    onKeysChanged: (keys: readonly EngineKeyListing[]) => {
      inner?.onKeysChanged?.(keys);
    },
    onKeyOwnerChanged: (id: string, owned: boolean) => {
      inner?.onKeyOwnerChanged?.(id, owned);
    },
    onOrderEvent: (event: DeskEvent) => {
      inner?.onOrderEvent?.(event);
    },
    onPlaceChanged: (place: EnginePlace) => {
      if (place === "app") {
        const myEpoch = epoch;
        if (inner !== null) {
          inner.onPlaceChanged?.(place);
          if (ready) inner.onReady?.();
          return;
        }
        void ensureLoaded().then(
          (hook) => {
            if (!hook || disposed || host.place() !== "app") return;
            hook.onPlaceChanged?.(place);
            if (ready && epoch === myEpoch) hook.onReady?.();
          },
          () => undefined,
        );
      } else {
        inner?.onPlaceChanged?.(place);
      }
    },
    onMessage: async (action: string, payload: unknown) => {
      if (host.place() !== "app") throw new Error("desktop app only");
      const hook = await ensureLoaded();
      if (!hook?.onMessage) throw new Error("accumulate unavailable");
      return hook.onMessage(action, payload);
    },
    replay: () => inner?.replay?.() ?? [],
    dispose: () => {
      disposed = true;
      ready = false;
      epoch += 1;
      inner?.dispose?.();
      inner = null;
    },
  };
};
