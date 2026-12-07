import { describe, expect, test, vi } from "vitest";
import type { PresenceView } from "../router";
import { createLightMode, LIGHT_MODE_STORAGE, lightAwarePresence } from "./lightMode";

const memory = () => {
  const values = new Map<string, string>();
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key) };
};

describe("가벼운 모드 설정", () => {
  test("기본은 꺼짐이고 켜면 기기 저장소에 남고 끄면 지운다", () => {
    const storage = memory();
    const light = createLightMode(storage);
    expect(light.on()).toBe(false);
    light.set(true);
    expect(storage.values.get(LIGHT_MODE_STORAGE)).toBe("on");
    expect(createLightMode(storage).on()).toBe(true);
    light.set(false);
    expect(storage.values.has(LIGHT_MODE_STORAGE)).toBe(false);
  });

  test("바뀔 때만 구독자에게 알린다", () => {
    const light = createLightMode(memory());
    let calls = 0;
    const stop = light.subscribe(() => (calls += 1));
    light.set(false);
    light.set(true);
    light.set(true);
    expect(calls).toBe(1);
    stop();
    light.set(false);
    expect(calls).toBe(1);
  });

  test("저장소가 없거나 막혀도 메모리로 동작한다", () => {
    const light = createLightMode(null);
    light.set(true);
    expect(light.on()).toBe(true);
    const broken = createLightMode({ getItem: () => { throw new Error("막힘"); }, setItem: () => { throw new Error("막힘"); }, removeItem: () => undefined });
    expect(broken.on()).toBe(false);
    broken.set(true);
    expect(broken.on()).toBe(true);
  });

  test("저장소를 읽는 것부터 막힌 브라우저에서도 모듈이 읽히고 메모리로 동작한다", async () => {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => {
      throw new DOMException("denied", "SecurityError");
    } });
    try {
      vi.resetModules();
      const { lightMode } = await import("./lightMode");
      expect(lightMode.on()).toBe(false);
      lightMode.set(true);
      expect(lightMode.on()).toBe(true);
    } finally {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  test("켜진 동안 직결이 없다고 답하고, 바뀌면 구독자에게 알린다", () => {
    const light = createLightMode(memory());
    const inner: PresenceView = { direct: () => true, subscribe: () => () => undefined };
    const presence = lightAwarePresence(inner, light);
    let calls = 0;
    const stop = presence.subscribe(() => (calls += 1));
    expect(presence.direct("005930")).toBe(true);
    light.set(true);
    expect(presence.direct("005930")).toBe(false);
    expect(calls).toBe(1);
    stop();
    light.set(false);
    expect(calls).toBe(1);
  });
});
