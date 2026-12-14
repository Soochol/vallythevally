import { create as rawCreate } from "zustand/react";
import { createStore as rawCreateStore, type StoreApi } from "zustand/vanilla";
import { registerStateResetter } from "./sharedReset";

export * from "zustand/vanilla";
export * from "zustand/react";

function trackStore<S extends StoreApi<unknown>>(store: S): S {
  registerStateResetter(() => {
    store.setState(store.getInitialState(), true);
  });
  return store;
}

export const createStore: typeof rawCreateStore = ((initializer?: unknown) => {
  if (initializer === undefined) {
    return (nextInitializer: unknown) => trackStore((rawCreateStore as () => (fn: unknown) => StoreApi<unknown>)()(nextInitializer));
  }
  return trackStore((rawCreateStore as (fn: unknown) => StoreApi<unknown>)(initializer));
}) as typeof rawCreateStore;

export const create: typeof rawCreate = ((initializer?: unknown) => {
  if (initializer === undefined) {
    return (nextInitializer: unknown) => trackStore((rawCreate as () => (fn: unknown) => StoreApi<unknown>)()(nextInitializer));
  }
  return trackStore((rawCreate as (fn: unknown) => StoreApi<unknown>)(initializer));
}) as typeof rawCreate;
