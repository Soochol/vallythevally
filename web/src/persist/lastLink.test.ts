import { afterEach, expect, test, vi } from "vitest";
import { clearLastLink, LAST_LINK_STORAGE_KEY, readLastLink, writeLastLink } from "./lastLink";

const memoryStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

test("저장된 마지막 연동 그룹이 없으면 null, 유효한 색이면 왕복하고 clearLastLink로 비운다", () => {
  const store = memoryStorage();
  const get = () => store;
  expect(readLastLink(get)).toBeNull();
  writeLastLink("b", get);
  expect(store.getItem(LAST_LINK_STORAGE_KEY)).toBe("b");
  expect(readLastLink(get)).toBe("b");
  clearLastLink(get);
  expect(readLastLink(get)).toBeNull();
  store.setItem(LAST_LINK_STORAGE_KEY, "z");
  expect(readLastLink(get)).toBeNull();
  store.setItem(LAST_LINK_STORAGE_KEY, "");
  expect(readLastLink(get)).toBeNull();
});

test("브라우저 localStorage를 기본 저장소로 쓰고 예외가 나도 안전하게 무시한다", () => {
  const store = memoryStorage();
  vi.stubGlobal("localStorage", store);
  writeLastLink("d");
  expect(readLastLink()).toBe("d");

  const broken = () => {
    throw new Error("blocked");
  };
  expect(readLastLink(broken)).toBeNull();
  expect(() => writeLastLink("c", broken)).not.toThrow();
  expect(
    readLastLink(() => ({
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
    })),
  ).toBeNull();
  expect(() =>
    writeLastLink("c", () => ({
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    })),
  ).not.toThrow();
});
