import type { AccumulateHook, AccumulateHookFactory, AccumulateHost } from "../vault/engine/accumulateHook";
import type { DeskEvent } from "../vault/engine/types";
import type { EngineKeyListing, EnginePlace } from "../vault/protocol";

export const createAccumulateHook: AccumulateHookFactory = (host: AccumulateHost): AccumulateHook => {
  let inner: AccumulateHook | null = null;
  let loading: Promise<AccumulateHook | null> | null = null;
  let ready = false;
  let disposed = false;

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
        if (ready) created.onReady?.();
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
      if (host.place() === "app") void ensureLoaded().then((hook) => hook?.onReady?.(), () => undefined);
    },
    onLocked: () => {
      ready = false;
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
        void ensureLoaded().then((hook) => hook?.onPlaceChanged?.(place), () => undefined);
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
      inner?.dispose?.();
      inner = null;
    },
  };
};
