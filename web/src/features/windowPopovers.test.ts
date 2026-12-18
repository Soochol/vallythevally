import { describe, expect, it } from "vitest";

interface SourceFile { readonly path: string; readonly text: string }

const WINDOW_FOLDERS: readonly string[] = [
  "chart-settings",
  "indicator-command",
  "indicator-dialog",
  "drawings",
  "color",
  "grid",
  "workspace",
  "book-replay",
  "tick-replay",
  "book",
  "order",
  "trades",
  "program",
  "whale",
  "brokers",
  "premarket",
  "themes",
  "tape-matrix",
  "similar",
  "index-intraday",
  "investors",
  "news",
];

const BOXED_SEGMENTED = /variant="boxed"/;

const folderOf = (path: string): string => path.split("/")[3] ?? "";
const inWindowFolder = (file: SourceFile): boolean => WINDOW_FOLDERS.includes(folderOf(file.path));

const boxedSegmented = (files: readonly SourceFile[]): string[] =>
  files.filter((file) => inWindowFolder(file) && BOXED_SEGMENTED.test(file.text)).map((file) => file.path).sort();

const rawSources = import.meta.glob<string>(["/src/features/**/*.tsx", "!/src/features/**/*.test.tsx"], { query: "?raw", import: "default", eager: true });
const sources: SourceFile[] = Object.entries(rawSources).map(([path, text]) => ({ path, text }));

describe("창 폴더의 고르기 단추", () => {
  it("창 폴더에는 variant=\"boxed\" Segmented가 없다", () => {
    expect(boxedSegmented(sources), "boxed Segmented를 쓴 파일").toEqual([]);
  });

  it("창 폴더가 모두 실제로 있다", () => {
    const folders = new Set(sources.map((file) => folderOf(file.path)));
    expect(WINDOW_FOLDERS.filter((folder) => !folders.has(folder))).toEqual([]);
  });

  describe("규칙 검사 함수", () => {
    const file = (path: string, text: string): SourceFile => ({ path, text });

    it("boxed Segmented를 창 폴더에서만 찾는다", () => {
      const files = [
        file("/src/features/similar/A.tsx", "<Segmented variant=\"boxed\" />"),
        file("/src/features/similar/B.tsx", "<Segmented variant=\"plain\" />"),
        file("/src/features/phone-watch/C.tsx", "<Segmented variant=\"boxed\" />"),
      ];
      expect(boxedSegmented(files)).toEqual(["/src/features/similar/A.tsx"]);
    });
  });
});
