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

const FRAME_EXCEPTIONS: Readonly<Record<string, string>> = {
  "/src/features/indicator-command/ChartPopHost.tsx": "지표 더하기와 차트 설정의 틀은 IndicatorAddPanel과 ChartSettingsSections가 그린다. 오른쪽 패널과 같은 본문을 나눠 쓰기 때문이다",
  "/src/features/drawings/DrawingDetails.tsx": "그린 도형 편집은 창 공용 틀을 쓰지 않는다",
  "/src/features/drawings/DrawingToolbar.tsx": "그린 도형 도구 메뉴와 단축키 도움말은 창 공용 틀을 쓰지 않는다",
  "/src/features/color/ColorPicker.tsx": "색 고르기 판은 틀 없는 전용 판이다",
  "/src/features/workspace/ChartJumpChip.tsx": "과거 날짜 알림은 풍선말(role=tooltip)이다",
  "/src/features/workspace/OpenWindowsMenu.tsx": "열린 창 목록은 13종 창이 아니라 작업 영역 부품이다",
  "/src/features/order/ExpectedHeaderBar.tsx": "예상체결 추이의 틀은 안에 들어가는 ExpectedHistoryPanel이 그린다",
};

const POPOVER_TAG = /<Popover(?=[\s>])/;
const FRAME_USE = /<PopoverFrame(?=[\s>])|\bframe=\{/;
const BOXED_SEGMENTED = /variant="boxed"/;

const folderOf = (path: string): string => path.split("/")[3] ?? "";
const inWindowFolder = (file: SourceFile): boolean => WINDOW_FOLDERS.includes(folderOf(file.path));

const popoverWithoutFrame = (files: readonly SourceFile[]): string[] =>
  files.filter((file) => inWindowFolder(file) && POPOVER_TAG.test(file.text) && !FRAME_USE.test(file.text)).map((file) => file.path).sort();

const boxedSegmented = (files: readonly SourceFile[]): string[] =>
  files.filter((file) => inWindowFolder(file) && BOXED_SEGMENTED.test(file.text)).map((file) => file.path).sort();

const rawSources = import.meta.glob<string>(["/src/features/**/*.tsx", "!/src/features/**/*.test.tsx"], { query: "?raw", import: "default", eager: true });
const sources: SourceFile[] = Object.entries(rawSources).map(([path, text]) => ({ path, text }));

describe("창 폴더의 popover와 고르기 단추", () => {
  it("Popover를 그리는 파일은 예외 표에 없으면 PopoverFrame이나 Menu의 frame을 쓴다", () => {
    const unframed = popoverWithoutFrame(sources).filter((path) => !(path in FRAME_EXCEPTIONS));
    expect(unframed, "공용 틀 없이 Popover를 그린 파일").toEqual([]);
  });

  it("창 폴더에는 variant=\"boxed\" Segmented가 없다", () => {
    expect(boxedSegmented(sources), "boxed Segmented를 쓴 파일").toEqual([]);
  });

  it("예외 표의 파일은 지금도 있고 지금도 틀 없이 Popover를 그린다", () => {
    const unframed = new Set(popoverWithoutFrame(sources));
    const stale = Object.keys(FRAME_EXCEPTIONS).filter((path) => !unframed.has(path));
    expect(stale, "더는 예외가 아닌 파일은 표에서 지운다").toEqual([]);
  });

  it("예외마다 이유가 적혀 있다", () => {
    expect(Object.values(FRAME_EXCEPTIONS).filter((reason) => reason.trim() === "")).toEqual([]);
  });

  it("창 폴더가 모두 실제로 있다", () => {
    const folders = new Set(sources.map((file) => folderOf(file.path)));
    expect(WINDOW_FOLDERS.filter((folder) => !folders.has(folder))).toEqual([]);
  });

  describe("규칙 검사 함수", () => {
    const file = (path: string, text: string): SourceFile => ({ path, text });

    it("틀 없는 Popover를 창 폴더에서만 찾는다", () => {
      const files = [
        file("/src/features/trades/A.tsx", "<Popover\n  solid\n>x</Popover>"),
        file("/src/features/trades/B.tsx", "<Popover anchor={a}><PopoverFrame head={h}>x</PopoverFrame></Popover>"),
        file("/src/features/book/C.tsx", "<Popover role=\"menu\">x</Popover>"),
        file("/src/features/watch/D.tsx", "<Popover>x</Popover>"),
        file("/src/features/trades/E.tsx", "<Menu frame={{ title: \"가격축\" }} />"),
        file("/src/features/trades/F.tsx", "<PopoverFrame head={h}>x</PopoverFrame>"),
      ];
      expect(popoverWithoutFrame(files)).toEqual(["/src/features/book/C.tsx", "/src/features/trades/A.tsx"]);
    });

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
