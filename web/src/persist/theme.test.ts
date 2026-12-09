import { describe, expect, test } from "vitest";
import {
  appliedTheme,
  appliedThemeKey,
  appliedThemeMode,
  applyTheme,
  parseTheme,
  readStoredThemeMigrating,
  readTheme,
  subscribeTheme,
  THEME_KEYS,
  THEME_MODE_OPTIONS,
  THEME_MODES,
  THEME_STORAGE_KEY,
  themeFromKey,
  themeKeyOf,
  writeTheme,
} from "./theme";

const memory = (initial: Record<string, string> = {}) => {
  const values = new Map(Object.entries(initial));
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), values };
};

const blocked = () => {
  throw new DOMException("denied", "SecurityError");
};

describe("화면 테마 저장", () => {
  test("저장된 값이 없으면 에디토리얼 다크로 동작한다", () => {
    expect(readTheme(() => memory())).toEqual({ mode: "dark" });
  });

  test("알 수 없는 값이면 에디토리얼 다크로 동작한다", () => {
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "sepia" }))).toEqual({ mode: "dark" });
    expect(parseTheme(null)).toEqual({ mode: "dark" });
    expect(parseTheme(1)).toEqual({ mode: "dark" });
  });

  test("기존 단일 테마 저장값을 스타일과 모드로 하위 호환 매핑한다", () => {
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "dark" }))).toEqual({ mode: "dark" });
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "light" }))).toEqual({ mode: "light" });
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "bento" }))).toEqual({ mode: "dark" });
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "carbon" }))).toEqual({ mode: "dark" });
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "glass" }))).toEqual({ mode: "dark" });
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "forest" }))).toEqual({ mode: "dark" });
  });

  test("없앤 스타일의 저장값은 같은 모드의 잉크 원장으로 읽는다", () => {
    for (const style of ["carbon", "glass", "forest"]) {
      expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: `${style}-dark` }))).toEqual({ mode: "dark" });
      expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: `${style}-light` }))).toEqual({ mode: "light" });
    }
  });

  test("합친 소프트 카드 저장값은 같은 모드로 옮겨 다시 저장한다", () => {
    for (const mode of ["dark", "light"] as const) {
      const stored = memory({ [THEME_STORAGE_KEY]: `bento-${mode}` });
      expect(readStoredThemeMigrating(() => stored)).toEqual({ mode });
      expect(stored.values.get(THEME_STORAGE_KEY)).toBe(`editorial-${mode}`);
    }
  });

  test("없앤 스타일의 저장값은 읽을 때 새 값으로 다시 저장하고 유효한 값은 건드리지 않는다", () => {
    const retired = memory({ [THEME_STORAGE_KEY]: "forest-light" });
    expect(readStoredThemeMigrating(() => retired)).toEqual({ mode: "light" });
    expect(retired.values.get(THEME_STORAGE_KEY)).toBe("editorial-light");
    const bare = memory({ [THEME_STORAGE_KEY]: "glass" });
    readStoredThemeMigrating(() => bare);
    expect(bare.values.get(THEME_STORAGE_KEY)).toBe("editorial-dark");
    const current = memory({ [THEME_STORAGE_KEY]: "editorial-light" });
    readStoredThemeMigrating(() => current);
    expect(current.values.get(THEME_STORAGE_KEY)).toBe("editorial-light");
    const empty = memory();
    readStoredThemeMigrating(() => empty);
    expect(empty.values.has(THEME_STORAGE_KEY)).toBe(false);
    expect(() => readStoredThemeMigrating(blocked)).not.toThrow();
  });

  test("저장소를 쓸 수 없으면 에디토리얼 다크로 동작한다", () => {
    expect(readTheme(blocked)).toEqual({ mode: "dark" });
    expect(readTheme(() => ({ getItem: blocked, setItem: blocked }))).toEqual({ mode: "dark" });
    expect(() => writeTheme({ mode: "light" }, blocked)).not.toThrow();
    expect(() => writeTheme({ mode: "light" }, () => ({ getItem: blocked, setItem: blocked }))).not.toThrow();
  });

  test("다크·화이트를 모두 저장하고 다시 읽는다", () => {
    const storage = memory();
    expect(THEME_KEYS).toHaveLength(2);
    for (const key of THEME_KEYS) {
      const theme = themeFromKey(key);
      writeTheme(theme, () => storage);
      expect(storage.values.get(THEME_STORAGE_KEY)).toBe(key);
      expect(readTheme(() => storage)).toEqual(theme);
      expect(themeKeyOf(theme)).toBe(key);
    }
    expect(THEME_MODE_OPTIONS.map((option) => option.value)).toEqual([...THEME_MODES]);
  });

  test("문서 뿌리 속성으로 모드를 반영하고 구독자에게 알린다", () => {
    const root = { dataset: {} } as HTMLElement;
    expect(appliedTheme(root)).toEqual({ mode: "dark" });
    const seen: string[] = [];
    const unsubscribe = subscribeTheme(() => seen.push(appliedThemeKey(root)));
    applyTheme({ mode: "light" }, root);
    expect(root.dataset.theme).toBe("light");
    expect(appliedThemeMode(root)).toBe("light");
    applyTheme({ mode: "dark" }, root);
    expect(seen).toEqual(["editorial-light", "editorial-dark"]);
    unsubscribe();
    applyTheme({ mode: "light" }, root);
    expect(seen).toEqual(["editorial-light", "editorial-dark"]);
  });
});
