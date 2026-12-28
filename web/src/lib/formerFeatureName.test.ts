import { describe, expect, test } from "vitest";

const FORMER_NAME = "스크리너";
const SEARCH_ALIAS = /keywords: "[^"]*스크리너[^"]*"/;

const SOURCES = import.meta.glob<string>(["/src/**/*.{ts,tsx,css,json}", "!/src/**/*.test.{ts,tsx}", "!/src/test/**"], { query: "?raw", import: "default", eager: true });

describe("조건검색의 옛 이름", () => {
  test("검색 별칭 두 줄에만 남는다", () => {
    const hits = Object.entries(SOURCES)
      .flatMap(([path, text]) => text.split("\n").filter((line) => line.includes(FORMER_NAME)).map((line) => (line.replace(SEARCH_ALIAS, "").includes(FORMER_NAME) ? `${path}: ${line.trim()}` : path)))
      .sort();
    expect(hits).toEqual(["/src/features/search/commands.ts", "/src/layout/kinds.ts"]);
  });
});
