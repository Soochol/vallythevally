import { describe, expect, test } from "vitest";
import {
  appliedTheme,
  appliedThemeKey,
  appliedThemeMode,
  appliedThemeStyle,
  applyTheme,
  parseTheme,
  readStoredThemeMigrating,
  readTheme,
  subscribeTheme,
  THEME_KEYS,
  THEME_MODE_OPTIONS,
  THEME_MODES,
  THEME_STORAGE_KEY,
  THEME_STYLE_OPTIONS,
  THEME_STYLES,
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
    expect(readTheme(() => memory())).toEqual({ style: "editorial", mode: "dark" });
  });

  test("알 수 없는 값이면 에디토리얼 다크로 동작한다", () => {
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "sepia" }))).toEqual({ style: "editorial", mode: "dark" });
    expect(parseTheme(null)).toEqual({ style: "editorial", mode: "dark" });
    expect(parseTheme(1)).toEqual({ style: "editorial", mode: "dark" });
  });

  test("기존 단일 테마 저장값을 스타일과 모드로 하위 호환 매핑한다", () => {
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "dark" }))).toEqual({ style: "editorial", mode: "dark" });
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "light" }))).toEqual({ style: "editorial", mode: "light" });
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "bento" }))).toEqual({ style: "bento", mode: "dark" });
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "carbon" }))).toEqual({ style: "editorial", mode: "dark" });
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "glass" }))).toEqual({ style: "editorial", mode: "dark" });
    expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: "forest" }))).toEqual({ style: "editorial", mode: "dark" });
  });

  test("없앤 스타일의 저장값은 같은 모드의 잉크 원장으로 읽는다", () => {
    for (const style of ["carbon", "glass", "forest"]) {
      expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: `${style}-dark` }))).toEqual({ style: "editorial", mode: "dark" });
      expect(readTheme(() => memory({ [THEME_STORAGE_KEY]: `${style}-light` }))).toEqual({ style: "editorial", mode: "light" });
    }
    expect(parseTheme("bento-light")).toEqual({ style: "bento", mode: "light" });
  });

  test("없앤 스타일의 저장값은 읽을 때 새 값으로 다시 저장하고 유효한 값은 건드리지 않는다", () => {
    const retired = memory({ [THEME_STORAGE_KEY]: "forest-light" });
    expect(readStoredThemeMigrating(() => retired)).toEqual({ style: "editorial", mode: "light" });
    expect(retired.values.get(THEME_STORAGE_KEY)).toBe("editorial-light");
    const bare = memory({ [THEME_STORAGE_KEY]: "glass" });
    readStoredThemeMigrating(() => bare);
    expect(bare.values.get(THEME_STORAGE_KEY)).toBe("editorial-dark");
    const current = memory({ [THEME_STORAGE_KEY]: "bento-dark" });
    readStoredThemeMigrating(() => current);
    expect(current.values.get(THEME_STORAGE_KEY)).toBe("bento-dark");
    const empty = memory();
    readStoredThemeMigrating(() => empty);
    expect(empty.values.has(THEME_STORAGE_KEY)).toBe(false);
    expect(() => readStoredThemeMigrating(blocked)).not.toThrow();
  });

  test("저장소를 쓸 수 없으면 에디토리얼 다크로 동작한다", () => {
    expect(readTheme(blocked)).toEqual({ style: "editorial", mode: "dark" });
    expect(readTheme(() => ({ getItem: blocked, setItem: blocked }))).toEqual({ style: "editorial", mode: "dark" });
    expect(() => writeTheme({ style: "bento", mode: "light" }, blocked)).not.toThrow();
    expect(() => writeTheme({ style: "editorial", mode: "light" }, () => ({ getItem: blocked, setItem: blocked }))).not.toThrow();
  });

  test("네 가지 스타일·모드 조합을 모두 저장하고 다시 읽는다", () => {
    const storage = memory();
    expect(THEME_KEYS).toHaveLength(4);
    for (const key of THEME_KEYS) {
      const theme = themeFromKey(key);
      writeTheme(theme, () => storage);
      expect(storage.values.get(THEME_STORAGE_KEY)).toBe(key);
      expect(readTheme(() => storage)).toEqual(theme);
      expect(themeKeyOf(theme)).toBe(key);
    }
    expect(THEME_STYLE_OPTIONS.map((option) => option.value)).toEqual([...THEME_STYLES]);
    expect(THEME_MODE_OPTIONS.map((option) => option.value)).toEqual([...THEME_MODES]);
  });

  test("문서 뿌리 속성으로 스타일과 모드를 반영하고 구독자에게 알린다", () => {
    const root = { dataset: {} } as HTMLElement;
    expect(appliedTheme(root)).toEqual({ style: "editorial", mode: "dark" });
    const seen: string[] = [];
    const unsubscribe = subscribeTheme(() => seen.push(appliedThemeKey(root)));
    applyTheme({ style: "editorial", mode: "light" }, root);
    applyTheme({ style: "bento", mode: "light" }, root);
    applyTheme({ style: "bento", mode: "dark" }, root);
    expect(root.dataset.style).toBe("bento");
    expect(root.dataset.theme).toBe("dark");
    expect(appliedThemeStyle(root)).toBe("bento");
    expect(appliedThemeMode(root)).toBe("dark");
    expect(seen).toEqual(["editorial-light", "bento-light", "bento-dark"]);
    unsubscribe();
    applyTheme({ style: "editorial", mode: "dark" }, root);
    expect(seen).toEqual(["editorial-light", "bento-light", "bento-dark"]);
  });

  test("문서 뿌리에 data-style 없이 기존 data-theme만 있어도 올바르게 읽는다", () => {
    expect(appliedTheme({ dataset: { theme: "bento" } } as unknown as HTMLElement)).toEqual({ style: "bento", mode: "dark" });
    expect(appliedTheme({ dataset: { theme: "light" } } as unknown as HTMLElement)).toEqual({ style: "editorial", mode: "light" });
  });
});
