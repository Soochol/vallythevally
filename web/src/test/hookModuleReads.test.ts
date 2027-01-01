import { expect, test } from "vitest";
import { moduleReadingHooks } from "./hookModuleReads";

const TEST_FILES = import.meta.glob<string>(["/src/**/*.test.{ts,tsx}", "!/src/test/hookModuleReads.test.ts"], {
  query: "?raw",
  import: "default",
  eager: true,
});

test("beforeAll에서 모듈을 처음 읽는 시험 파일이 없다", () => {
  expect(Object.keys(TEST_FILES).length).toBeGreaterThan(500);
  expect(moduleReadingHooks(TEST_FILES), "훅에는 제한 시간이 있어 부하에서 넘긴다. 파일 머리에서 import하거나 await preload…()로 읽는다").toEqual([]);
});

test("훅 안의 import()와 preload만 잡고 파일 머리의 읽기와 훅의 다른 일은 지나친다", () => {
  expect(moduleReadingHooks({
    "a.test.ts": 'await preloadPage("market");\nbeforeAll(async () => {\n  await init({ bytes: atob("(") });\n});\nimport("./later");\n',
    "b.test.ts": "\nbeforeAll(preloadSentenceFields);\n",
    "c.test.ts": 'beforeAll(() => Promise.all([read(), import("./late")]), 30_000);\n',
    "d.test.ts": 'beforeAll(() => registry.preload("flow"));\n',
  })).toEqual(["b.test.ts:2", "c.test.ts:1", "d.test.ts:1"]);
});
