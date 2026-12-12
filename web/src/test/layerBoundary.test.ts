import { describe, expect, test } from "vitest";
import allowed from "./layerAllowlist.json";
import { LAYER_OF_FOLDER, UNLAYERED_FOLDERS, sourceFolders, upwardImports } from "./layers";

const SOURCES = import.meta.glob<string>(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}", "!/src/api/generated/**"], {
  query: "?raw",
  import: "default",
  eager: true,
});

const ALLOWED: readonly string[] = allowed;
const FOUND = upwardImports(SOURCES, LAYER_OF_FOLDER);

describe("아래 층은 위 층을 가져오지 않는다", () => {
  test("검사 대상 파일이 있다", () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(500);
  });

  test("src의 모든 폴더가 층 표에 있다", () => {
    const known = new Set([...Object.keys(LAYER_OF_FOLDER), ...UNLAYERED_FOLDERS]);
    expect(sourceFolders(SOURCES).filter((folder) => !known.has(folder))).toEqual([]);
  });

  test("허용 목록에 없는 위쪽 import가 없다", () => {
    const allowedSet = new Set(ALLOWED);
    expect(FOUND.filter((line) => !allowedSet.has(line))).toEqual([]);
  });

  test("허용 목록에 이미 없어진 줄이 남아 있지 않다", () => {
    const foundSet = new Set(FOUND);
    expect(ALLOWED.filter((line) => !foundSet.has(line))).toEqual([]);
  });

  test("허용 목록은 정렬돼 있고 겹치는 줄이 없다", () => {
    expect(ALLOWED).toEqual([...new Set(ALLOWED)].sort());
  });

  test("정적·동적 import와 다시 내보내기를 모두 잡고 같은 층과 아래쪽은 지나친다", () => {
    const layers = { lib: 0, stores: 1, features: 3 };
    expect(
      upwardImports(
        {
          "/src/lib/static.ts": 'import { a } from "../features/status/a";',
          "/src/lib/deep/dynamic.ts": 'const m = await import("../../stores/b");',
          "/src/stores/reexport.ts": 'export { c } from "../features/c";',
          "/src/stores/twice.ts": 'import { d } from "../features/d";\nimport { e } from "../features/e";',
          "/src/stores/down.ts": 'import { f } from "../lib/f";',
          "/src/stores/same.ts": 'import { g } from "./g";\nconst features = "../features/x";',
          "/src/features/down.ts": 'import { h } from "../stores/h";',
          "/src/App.tsx": 'import { i } from "./features/i";',
        },
        layers,
      ),
    ).toEqual(["lib/deep/dynamic.ts -> stores", "lib/static.ts -> features", "stores/reexport.ts -> features", "stores/twice.ts -> features"]);
  });
});
