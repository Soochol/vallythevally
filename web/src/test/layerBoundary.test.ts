import { describe, expect, test } from "vitest";
import allowlist from "./layerAllowlist.json";
import { LAYER_OF_FOLDER, UNLAYERED_FOLDERS, sourceFolders, upwardImports } from "./layers";

const SOURCES = import.meta.glob<string>(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}", "!/src/api/generated/**"], {
  query: "?raw",
  import: "default",
  eager: true,
});

const EVERY_SOURCE_PATH = Object.keys(import.meta.glob("/src/**/*"));
const ALLOWED_UPWARD_IMPORTS: readonly string[] = allowlist;
const UPWARD_IMPORTS = upwardImports(SOURCES, LAYER_OF_FOLDER);

describe("아래 층은 위 층을 가져오지 않는다", () => {
  test("검사 대상 파일이 있다", () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(500);
  });

  test("src의 모든 폴더가 층 표에 있다(시험·스타일·자료 파일만 있는 폴더 포함)", () => {
    const known = new Set([...Object.keys(LAYER_OF_FOLDER), ...UNLAYERED_FOLDERS]);
    expect(sourceFolders(EVERY_SOURCE_PATH).filter((folder) => !known.has(folder)), "새 폴더는 src/test/layers.ts의 층 표에 넣는다").toEqual([]);
  });

  test("허용 목록에 없는 위쪽 import가 없다", () => {
    const allowed = new Set(ALLOWED_UPWARD_IMPORTS);
    expect(UPWARD_IMPORTS.filter((line) => !allowed.has(line)), "위 층을 가져오지 않게 고친다. 가져오는 모듈을 아래 층으로 내리거나 구독 방향을 뒤집는다").toEqual([]);
  });

  test("허용 목록에 이미 없어진 줄이 남아 있지 않다", () => {
    const found = new Set(UPWARD_IMPORTS);
    expect(ALLOWED_UPWARD_IMPORTS.filter((line) => !found.has(line)), "고쳐진 줄은 src/test/layerAllowlist.json에서 지운다").toEqual([]);
  });

  test("허용 목록은 정렬돼 있고 겹치는 줄이 없다", () => {
    expect(ALLOWED_UPWARD_IMPORTS).toEqual([...new Set(ALLOWED_UPWARD_IMPORTS)].sort());
  });

  test("정적·동적·부수효과·타입 import와 다시 내보내기를 모두 잡고 같은 층과 아래쪽은 지나친다", () => {
    const layers = { lib: 0, stores: 1, features: 3 };
    expect(
      upwardImports(
        {
          "/src/lib/static.ts": 'import { a } from "../features/status/a";',
          "/src/lib/deep/dynamic.ts": 'const m = await import("../../stores/b");',
          "/src/stores/reexport.ts": 'export { c } from "../features/c";',
          "/src/stores/star.ts": 'export * from "../features/star";',
          "/src/stores/effect.ts": 'import "../features/effect";',
          "/src/lib/typed.ts": 'import type { T } from "../features/typed";',
          "/src/stores/twice.ts": 'import { d } from "../features/d";\nimport { e } from "../features/e";',
          "/src/stores/down.ts": 'import { f } from "../lib/f";',
          "/src/stores/same.ts": 'import { g } from "./g";\nconst features = "../features/x";',
          "/src/features/down.ts": 'import { h } from "../stores/h";',
          "/src/App.tsx": 'import { i } from "./features/i";',
        },
        layers,
      ),
    ).toEqual([
      "lib/deep/dynamic.ts -> stores",
      "lib/static.ts -> features",
      "lib/typed.ts -> features",
      "stores/effect.ts -> features",
      "stores/reexport.ts -> features",
      "stores/star.ts -> features",
      "stores/twice.ts -> features",
    ]);
  });
});
