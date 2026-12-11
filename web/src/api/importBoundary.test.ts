import { describe, expect, test } from "vitest";

const LOWER_LAYER_SOURCES = import.meta.glob<string>(
  ["/src/api/**/*.{ts,tsx}", "/src/lib/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}", "!/src/api/generated/**"],
  { query: "?raw", import: "default", eager: true },
);

const FEATURE_SPECIFIER = /(?:from|import)\s*\(?\s*["'](?:\.\.?\/)+(?:\.\.\/)*features\//;

function featureImportersOf(sources: Readonly<Record<string, string>>): string[] {
  return Object.entries(sources)
    .filter(([, text]) => FEATURE_SPECIFIER.test(text))
    .map(([path]) => path)
    .sort();
}

describe("api와 lib는 features를 가져오지 않는다", () => {
  test("검사 대상 파일이 있다", () => {
    expect(Object.keys(LOWER_LAYER_SOURCES).length).toBeGreaterThan(50);
  });

  test("api와 lib의 실행 코드에 features import가 없다", () => {
    expect(featureImportersOf(LOWER_LAYER_SOURCES)).toEqual([]);
  });

  test("features를 가져오는 정적·동적 import를 모두 잡는다", () => {
    expect(
      featureImportersOf({
        "/src/api/static.ts": 'import { a } from "../features/status/a";',
        "/src/api/deep/dynamic.ts": 'const m = await import("../../features/grid/b");',
        "/src/lib/reexport.ts": 'export { c } from "../features/c";',
        "/src/lib/clean.ts": 'import { d } from "./d";\nconst features = "../features/x";',
      }),
    ).toEqual(["/src/api/deep/dynamic.ts", "/src/api/static.ts", "/src/lib/reexport.ts"]);
  });
});
