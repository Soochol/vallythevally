import { deviceStorage } from "../../lib/deviceStorage";
import type { PresenceView } from "../router";

export const LIGHT_MODE_STORAGE = "tikk.directLight";

export interface LightMode {
  on(): boolean;
  set(on: boolean): void;
  subscribe(listener: () => void): () => void;
}

type LightStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function createLightMode(storage: LightStorage | null): LightMode {
  const listeners = new Set<() => void>();
  let current: boolean | null = null;
  const read = (): boolean => {
    try {
      return storage?.getItem(LIGHT_MODE_STORAGE) === "on";
    } catch {
      return false;
    }
  };
  return {
    on: () => (current ??= read()),
    set: (on) => {
      if ((current ??= read()) === on) return;
      current = on;
      try {
        if (on) storage?.setItem(LIGHT_MODE_STORAGE, "on");
        else storage?.removeItem(LIGHT_MODE_STORAGE);
      } catch {
        current = on;
      }
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export const lightMode: LightMode = createLightMode(deviceStorage());

export function lightAwarePresence(presence: PresenceView, light: Pick<LightMode, "on" | "subscribe">): PresenceView {
  return {
    direct: (symbol) => !light.on() && presence.direct(symbol),
    subscribe: (listener) => {
      const stopPresence = presence.subscribe(listener);
      const stopLight = light.subscribe(listener);
      return () => {
        stopPresence();
        stopLight();
      };
    },
  };
}
