import { describe, expect, it } from "vitest";
import { contentMinSize, type WindowKind } from "../layout/kinds";
import { WINDOW_CONTAINER, WINDOW_HEIGHT_STEPS, WINDOW_WIDTH_STEPS } from "../layout/windowSteps";
import { DENSITY_SCALE } from "../persist/density";
import { COLUMN_HEAD_EXCEPTION_CLASSES, findAccentTextViolations, findColumnHeadViolations, findControlDensityViolations, findDensityScaleViolations, findLadderScaleViolations, findListRowTsxFontViolations, findMenuHeadingColorViolations, findMotionLiteralViolations, findOverlaySurfaceViolations, findOwnTipViolations, findPageTitleViolations, findPopoverFrameViolations, findStickyStripBgViolations, findTextTierViolations, findUi2Violations, findUndefinedTokens, findUnhintedTextSizes, findUnnamedHasTargetViolations, findUnreachableContainerQueries, findWindowDensityViolations, findWindowRowFontSizeViolations, findWindowStepViolations, folderOf, LIST_ROW_TSX_PATHS, PAGE_TITLE_SHEET, PAGE_TITLE_SIZES, parseControlDensityTable, POPOVER_FRAME_EXCEPTIONS, TITLE_HEAD_CLASSES, type SourceFile } from "./styleRules";

import { isScaledSource } from "./scaleRules";
import DESIGN_SYSTEM from "../../design-system.md?raw";

const TOKENS_PATH = "/src/styles/tokens.css";
const TOKENS_TEXT = ":root { --text: #fff; --size-3: 3px; }";

const rawSources = import.meta.glob<string>(["/src/**/*.{css,ts,tsx}", "!/src/**/*.test.{ts,tsx}"], { query: "?raw", import: "default", eager: true });
const markerPaths = Object.keys(import.meta.glob<string>("/src/**/.ui2", { query: "?raw", import: "default", eager: true }));
const sources: SourceFile[] = Object.entries(rawSources).map(([path, text]) => ({ path, text }));
const markedFolders = markerPaths.map(folderOf);

const ui2 = (text: string, name = "a.css"): ReturnType<typeof findUi2Violations> =>
  findUi2Violations([{ path: `/src/features/x/${name}`, text }], ["/src/features/x"], TOKENS_PATH);

describe("정의되지 않은 토큰 규칙", () => {
  it("정의되지 않은 토큰을 쓰면 실패한다", () => {
    const violations = findUndefinedTokens([{ path: "/src/features/a/a.css", text: ".a { gap: var(--size-99); color: var(--text); }" }], TOKENS_PATH, TOKENS_TEXT);
    expect(violations).toEqual([{ path: "/src/features/a/a.css", rule: "정의되지 않은 토큰", detail: "--size-99" }]);
  });

  it("같은 CSS 파일이 정의한 지역 변수는 통과한다", () => {
    const text = ".a { --local: 4px; } .b { width: var(--local); }";
    expect(findUndefinedTokens([{ path: "/src/features/a/a.css", text }], TOKENS_PATH, TOKENS_TEXT)).toEqual([]);
  });

  it("TSX가 style 객체나 setProperty로 정한 변수는 CSS에서 써도 통과한다", () => {
    const files: SourceFile[] = [
      { path: "/src/features/a/a.css", text: ".a { width: var(--heat); height: var(--row-px); }" },
      { path: "/src/features/a/A.tsx", text: `const s = { ["--heat" as string]: "1%" }; node.style.setProperty("--row-px", "3px");` },
    ];
    expect(findUndefinedTokens(files, TOKENS_PATH, TOKENS_TEXT)).toEqual([]);
  });

  it("TSX가 변수 이름을 읽기만 하면 정의로 치지 않는다", () => {
    const files: SourceFile[] = [
      { path: "/src/features/a/a.css", text: ".a { color: var(--gone); }" },
      { path: "/src/chart/theme.ts", text: `const gone = v("--gone");` },
    ];
    expect(findUndefinedTokens(files, TOKENS_PATH, TOKENS_TEXT).map((violation) => violation.detail)).toEqual(["--gone"]);
  });

  it("보간으로 이어 붙이는 이름은 정의 여부를 알 수 없어 건너뛴다", () => {
    const text = "const c = `color-mix(in srgb, var(--tile-${side}) 40%, var(--text))`;";
    expect(findUndefinedTokens([{ path: "/src/features/a/colors.ts", text }], TOKENS_PATH, TOKENS_TEXT)).toEqual([]);
  });

  it("@theme의 자기 참조 선언은 정의로 치지 않아 tokens.css에서 지우면 실패한다", () => {
    const files: SourceFile[] = [
      { path: "/src/styles/index.css", text: "@theme inline { --font-sans: var(--font-sans); }" },
      { path: "/src/styles/ui.css", text: "body { font-family: var(--font-sans); }" },
    ];
    expect(findUndefinedTokens(files, TOKENS_PATH, TOKENS_TEXT).map((violation) => `${violation.path} ${violation.detail}`)).toEqual(["/src/styles/index.css --font-sans", "/src/styles/ui.css --font-sans"]);
    expect(findUndefinedTokens(files, TOKENS_PATH, `${TOKENS_TEXT} :root { --font-sans: serif; }`)).toEqual([]);
  });

  it("tokens.css 안의 var()도 정의돼 있어야 한다", () => {
    const violations = findUndefinedTokens([], TOKENS_PATH, ":root { --mono: var(--font-sanz); --a: 1px; --b: var(--a); }");
    expect(violations).toEqual([{ path: TOKENS_PATH, rule: "정의되지 않은 토큰", detail: "--font-sanz" }]);
  });

  it("주석 안의 var()는 세지 않는다", () => {
    const text = "/* var(--nope) */ .a { color: var(--text); }";
    expect(findUndefinedTokens([{ path: "/src/features/a/a.css", text }], TOKENS_PATH, TOKENS_TEXT)).toEqual([]);
  });

  it("앱 진입 파일이 import하는 CSS에서 @import로 닿는 시트만 다른 폴더의 정의를 쓴다", () => {
    const definer: SourceFile = { path: "/src/features/q/Q.tsx", text: `node.style.setProperty("--far", "1px");` };
    const reached: SourceFile[] = [
      { path: "/src/main.tsx", text: `import "./styles/index.css";` },
      { path: "/src/styles/index.css", text: `@import "./part.css";` },
      { path: "/src/styles/part.css", text: ".p { width: var(--far); }" },
      definer,
    ];
    expect(findUndefinedTokens(reached, TOKENS_PATH, TOKENS_TEXT)).toEqual([]);
    const featureOnly: SourceFile[] = [
      { path: "/src/main.tsx", text: `import "./styles/index.css";` },
      { path: "/src/styles/index.css", text: ".i { color: var(--text); }" },
      { path: "/src/features/b/b.css", text: `@import "./c.css"; .b { width: var(--far); }` },
      { path: "/src/features/b/c.css", text: ".c { height: var(--far); }" },
      definer,
    ];
    expect(findUndefinedTokens(featureOnly, TOKENS_PATH, TOKENS_TEXT).map((violation) => `${violation.path} ${violation.detail}`)).toEqual([
      "/src/features/b/b.css --far",
      "/src/features/b/c.css --far",
    ]);
  });

  it("삭제한 별칭은 tokens.css에 없어 다시 쓰면 실패한다", () => {
    const removed = ["--ctrl-xs", "--ctrl-s", "--ctrl-m", "--ctrl-l", "--ctl-xs", "--glass", "--glass-solid", "--glass-blur", "--text-name", "--text-price", "--flat"];
    const text = `.a { ${removed.map((name) => `width: var(${name});`).join(" ")} }`;
    expect(findUndefinedTokens([{ path: "/src/features/a/a.css", text }], TOKENS_PATH, rawSources[TOKENS_PATH]!).map((violation) => violation.detail)).toEqual(removed);
  });

  it("지금 저장소에서 정의되지 않은 토큰 사용이 0건이다", () => {
    const tokensText = rawSources[TOKENS_PATH];
    expect(tokensText).toBeDefined();
    expect(findUndefinedTokens(sources, TOKENS_PATH, tokensText!)).toEqual([]);
  });

  it("CSS가 쓰는 --size-3·--size-6·--size-180이 tokens.css에 정의돼 있고 쓰지 않는 --mono·--list-fs는 없다", () => {
    const tokensText = rawSources[TOKENS_PATH]!;
    for (const name of ["--size-3", "--size-6", "--size-180"]) expect(tokensText).toMatch(new RegExp(`${name}\\s*:`));
    expect(tokensText).not.toMatch(/--mono\s*:/);
    expect(tokensText).not.toMatch(/--list-fs\s*:/);
  });
});

describe("표식(.ui2)이 있는 폴더 규칙", () => {
  it("표식이 있는 폴더의 허용 밖 굵기를 잡는다", () => {
    expect(ui2(".a { font-weight: 650; } .b { font-weight: 800; }").map((violation) => violation.detail)).toEqual(["650", "800"]);
    expect(ui2(".a { font-weight: 400; } .b { font-weight: 500; } .c { font-weight: 600; } .d { font-weight: 700; } .e { font-weight: bold; }")).toEqual([]);
    expect(ui2("const s = { fontWeight: 300 };", "A.tsx").map((violation) => violation.rule)).toEqual(["글자 굵기"]);
  });

  it("표식이 있는 폴더의 허용 밖 px 글자 크기와 --size-* 우회를 잡는다", () => {
    expect(ui2(".a { font-size: 11px; } .b { font-size: 16px; } .c { font-size: var(--size-10); }").map((violation) => violation.detail)).toEqual(["11px", "16px", "--size-10"]);
    expect(ui2(".a { font-size: 12px; } .b { font-size: 28px; } .c { font-size: var(--fs-s); } .d { font: 600 13px/1.4 serif; }")).toEqual([]);
    expect(ui2("const s = { fontSize: 21 };", "A.tsx").map((violation) => violation.rule)).toEqual(["글자 크기"]);
  });

  it("표식이 있는 폴더의 색 직접 값을 잡는다", () => {
    const found = ui2(".a { color: #fff; background: rgba(0, 0, 0, 0.5); border-color: rgb(1, 2, 3); }");
    expect(found.map((violation) => violation.detail)).toEqual(["#fff", "rgba(", "rgb("]);
    expect(ui2(".a { color: var(--text); background: color-mix(in srgb, var(--accent) 20%, transparent); }")).toEqual([]);
  });

  it("선택자에 콜론이 있는 블록과 @media 안의 선언도 잡는다", () => {
    const cases: readonly { text: string; rule: string }[] = [
      { text: ".a:hover { font-weight: 800 }", rule: "글자 굵기" },
      { text: ".a::before { font-size: 9px }", rule: "글자 크기" },
      { text: "@media (max-width: 600px) { .a { font-size: 9px } }", rule: "글자 크기" },
      { text: ".a:hover { color: red }", rule: "색 직접 값" },
      { text: ".a:hover{font-size:9px}", rule: "글자 크기" },
      { text: ".a:hover{color:red}", rule: "색 직접 값" },
    ];
    for (const { text, rule } of cases) {
      expect({ text, caught: ui2(text).some((violation) => violation.rule === rule) }).toEqual({ text, caught: true });
    }
    expect(ui2("@media (max-width: 600px) { .a:hover { font-size: var(--fs-s); color: var(--text); } }")).toEqual([]);
  });

  it("표식이 없는 폴더와 tokens.css는 검사하지 않는다", () => {
    const loud = ".a { font-weight: 900; color: #fff; font-size: 9px; }";
    expect(findUi2Violations([{ path: "/src/features/y/a.css", text: loud }], ["/src/features/x"], TOKENS_PATH)).toEqual([]);
    expect(findUi2Violations([{ path: TOKENS_PATH, text: loud }], ["/src"], TOKENS_PATH)).toEqual([]);
  });

  it("표식은 하위 폴더에도 적용되고 이웃 폴더 이름이 앞부분만 같으면 적용되지 않는다", () => {
    const loud = ".a { color: #fff; }";
    const files: SourceFile[] = [
      { path: "/src/features/x/deep/a.css", text: loud },
      { path: "/src/features/xy/a.css", text: loud },
    ];
    expect(findUi2Violations(files, ["/src/features/x"], TOKENS_PATH).map((violation) => violation.path)).toEqual(["/src/features/x/deep/a.css"]);
  });

  it("지금 표식이 있는 폴더는 규칙을 지킨다", () => {
    expect(findUi2Violations(sources, markedFolders, TOKENS_PATH)).toEqual([]);
  });
});

describe("붙박이 면 배경 규칙", () => {
  it("sticky 선택자에 --strip-bg를 쓰면 잡는다", () => {
    expect(findStickyStripBgViolations([{ path: "/src/a.css", text: ".head { position: sticky; top: 0; background: var(--strip-bg, var(--surface)); }" }])).toEqual([
      { path: "/src/a.css", rule: "붙박이 면에 --strip-bg 금지", detail: ".head" },
    ]);
    expect(findStickyStripBgViolations([{ path: "/src/a.css", text: ".head { position: sticky; top: 0; background: var(--strip-cover); }" }])).toEqual([]);
  });

  it("지금 저장소의 sticky 선택자는 --strip-bg를 쓰지 않는다", () => {
    expect(findStickyStripBgViolations(sources)).toEqual([]);
  });
});

describe("창 행 글자 크기 토큰 규칙", () => {
  it("창 행 선택자에 행 역할·호가 토큰 밖의 글자 크기를 쓰면 잡는다", () => {
    expect(findWindowRowFontSizeViolations([{ path: "/src/a.css", text: ".thm-row { font-size: var(--fs-xs); } .rk-window { font-size: var(--list-fs); } .tr-row { font-size: var(--fs-row-1); } .pg-gap { font-size: var(--fs-xs); } .tr-gap { font-size: var(--fs-xs); } .pm-day-row { font-size: var(--fs-xs); } .hm-list-name { font-size: var(--fs-s); } .hm-list-traded { font-size: var(--fs-xs); }" }])).toEqual([
      { path: "/src/a.css", rule: "창 행 글자 크기 토큰", detail: ".thm-row: var(--fs-xs)" },
      { path: "/src/a.css", rule: "창 행 글자 크기 토큰", detail: ".rk-window: var(--list-fs)" },
      { path: "/src/a.css", rule: "창 행 글자 크기 토큰", detail: ".tr-row: var(--fs-row-1)" },
      { path: "/src/a.css", rule: "창 행 글자 크기 토큰", detail: ".pg-gap: var(--fs-xs)" },
      { path: "/src/a.css", rule: "창 행 글자 크기 토큰", detail: ".tr-gap: var(--fs-xs)" },
      { path: "/src/a.css", rule: "창 행 글자 크기 토큰", detail: ".pm-day-row: var(--fs-xs)" },
      { path: "/src/a.css", rule: "창 행 글자 크기 토큰", detail: ".hm-list-name: var(--fs-s)" },
      { path: "/src/a.css", rule: "창 행 글자 크기 토큰", detail: ".hm-list-traded: var(--fs-xs)" },
    ]);
    expect(findWindowRowFontSizeViolations([{
      path: "/src/a.css",
      text: ".thm-row { font-size: var(--fs-row); } .tr-row { font-size: var(--fs-row); } .br-row { font-size: var(--fs-row-sub); } .thm-row { font-size: var(--fs-row-note); } .pg-gap { font-size: var(--fs-row-note); } .tr-gap { font-size: var(--fs-row-note); } .pm-day-row { font-size: var(--fs-row-note); } .mw-lr { font-size: var(--mw-row-fs, var(--fs-b)); } .pg-table { font-size: var(--mw-card-fs, var(--fs-xs)); } .hm-list-name { font-size: var(--fs-row); } .hm-list-price { font-size: var(--fs-row); } .hm-list-rate { font-size: var(--fs-row); } .hm-list-traded { font-size: var(--fs-row-sub); }",
    }])).toEqual([]);
  });

  it("좁은 10호가 잔량과 호가 미니 그리드 글자도 밀도 행 토큰만 쓴다", () => {
    expect(findWindowRowFontSizeViolations([{ path: "/src/a.css", text: "@container book (width < 272px) { .bk .mw-head { gap: 0; } .bk .mw-qty-value { font-size: var(--fs-xs); } } .tm-book { font-size: var(--fs-xs); } .tm-qty { font-size: var(--fs-s); }" }])).toEqual([
      { path: "/src/a.css", rule: "창 행 글자 크기 토큰", detail: ".bk .mw-qty-value: var(--fs-xs)" },
      { path: "/src/a.css", rule: "창 행 글자 크기 토큰", detail: ".tm-book: var(--fs-xs)" },
      { path: "/src/a.css", rule: "창 행 글자 크기 토큰", detail: ".tm-qty: var(--fs-s)" },
    ]);
    expect(findWindowRowFontSizeViolations([{ path: "/src/a.css", text: "@container book (width < 272px) { .bk .mw-qty-value { font-size: var(--mw-card-fs); } } .tm-book { font-size: var(--fs-row-sub); } .tm-qty { font-size: var(--fs-row-sub); }" }])).toEqual([]);
  });

  it("지금 저장소의 창 행 선택자는 허용 행 토큰만 쓴다", () => {
    expect(findWindowRowFontSizeViolations(sources)).toEqual([]);
  });

  it("호가창 기본 --mw-row-h는 체결 줄 토큰 --tape-row-h를 빌리지 않는다", () => {
    const marketWindowCss = rawSources["/src/styles/market-window.css"];
    expect(marketWindowCss).toBeDefined();
    const block = marketWindowCss!.match(/\.bk,\s*\.od\s*\{([^}]*)\}/)?.[1];
    expect(block).toBeDefined();
    expect(block).toMatch(/--mw-row-h:\s*var\(--size-24\)/);
    expect(block).not.toContain("--tape-row-h");
  });
});

describe("밀도 표 정합", () => {
  it("tokens.css와 DENSITY_SCALE의 px가 어긋나거나 주 글자가 줄 높이의 0.8을 넘으면 잡는다", () => {
    const brokenCss = `
      :root { --fs-xs: 11px; --fs-s: 12px; --fs-row-1: var(--fs-s); --fs-row-sub-1: var(--fs-xs); }
      [data-density="micro"] { --row-h: 22px; --row-h-sm: 16px; --tape-row-h: 16px; --fs-row: var(--fs-row-1); --fs-row-sub: var(--fs-row-sub-1); }
    `;
    const sample = [
      { value: "micro", step: 1, label: "밀집", listRowPx: 20, tapeRowPx: 16, ladderRowPx: 14, rowFontPx: 12, rowSubFontPx: 11, winColheadPx: 20, winPadXPx: 6, winPadXsPx: 4, winGapPx: 2, winChipPx: 14 },
    ] as const;
    const violations = findDensityScaleViolations(TOKENS_PATH, brokenCss, sample);
    expect(violations.map((violation) => violation.detail)).toEqual([
      "micro --mw-row-h: 12px > 14px * 0.8",
      "micro --row-h: 22 !== 20px",
    ]);
  });

  it("지금 저장소의 tokens.css 밀도 표가 DENSITY_SCALE과 일치하고 모든 단계에서 주 글자가 줄 높이의 0.8 이하다", () => {
    const tokensText = rawSources[TOKENS_PATH];
    expect(tokensText).toBeDefined();
    expect(findDensityScaleViolations(TOKENS_PATH, tokensText!, DENSITY_SCALE)).toEqual([]);
  });

  it("조작 밀도 4묶음 토큰이 허용 글자 크기·24px 하한·0.8 비율·상한 일치 규칙을 어기면 잡는다", () => {
    const tokensText = rawSources[TOKENS_PATH]!;
    expect(findControlDensityViolations(TOKENS_PATH, tokensText, DENSITY_SCALE)).toEqual([]);
    const brokenTarget = tokensText.replace("[data-density=\"micro\"] { --ctrl-row: 24px;", "[data-density=\"micro\"] { --ctl-s: 20px; --ctrl-row: 24px;");
    expect(findControlDensityViolations(TOKENS_PATH, brokenTarget, DENSITY_SCALE).map((violation) => violation.detail)).toContain("micro --ctl-s: 20px < 24px");
    const brokenFont = tokensText.replace("[data-density=\"micro\"] { --ctrl-row: 24px; --ctrl-fs-sub: var(--fs-xs);", "[data-density=\"micro\"] { --ctrl-row: 24px; --ctrl-fs-sub: 10px;");
    expect(findControlDensityViolations(TOKENS_PATH, brokenFont, DENSITY_SCALE).map((violation) => violation.detail)).toContain("micro --ctrl-fs-sub: 허용 밖 10px");
    const brokenRatio = tokensText.replace("[data-density=\"micro\"] { --ctrl-row: 24px; --ctrl-fs-sub: var(--fs-xs); --ctrl-fs-s: var(--fs-xs); --ctrl-fs-b: var(--fs-xs);", "[data-density=\"micro\"] { --ctrl-row: 24px; --ctrl-fs-sub: var(--fs-xs); --ctrl-fs-s: var(--fs-xs); --ctrl-fs-b: var(--fs-h);");
    expect(findControlDensityViolations(TOKENS_PATH, brokenRatio, DENSITY_SCALE).map((violation) => violation.detail)).toContain("micro --ctrl-fs-b/--ctrl-row: 20px > 24px * 0.8");
    const brokenFixedHeight = `${tokensText}\n[data-density="normal"], [data-density="spacious"] { --ctl-m: 34px; }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenFixedHeight, DENSITY_SCALE).map((violation) => violation.detail)).toContain("compact→normal --ctl-m: 고정 높이 28px !== 34px");
    const brokenCap = `${tokensText}\n[data-density="spacious"] { --ctrl-row: 44px; }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenCap, DENSITY_SCALE).map((violation) => violation.detail)).toContain("spacious --ctrl-row: 44px !== normal 38px");
    const brokenMedia = tokensText.replace(":root, [data-density] { --ctrl-row: 32px;", ":root, [data-density] { --ctl-s: 22px; --ctrl-row: 32px;");
    expect(findControlDensityViolations(TOKENS_PATH, brokenMedia, DENSITY_SCALE).map((violation) => violation.detail)).toContain("@media (width < 48rem), ((height < 30rem) and (pointer: coarse)) --ctl-s: 22px < 24px");
    const brokenMediaDensityFont = `${tokensText}\n@media (width < 60rem) { [data-density=micro] { --ctrl-fs-b: var(--fs-h); } }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenMediaDensityFont, DENSITY_SCALE).map((violation) => violation.detail)).toContain("@media (width < 60rem) micro --ctrl-fs-b/--ctrl-row: 20px > 24px * 0.8");
    const brokenMediaSiblingRoot = `${tokensText}\n@media (width < 60rem) { :root { --fs-xs: 9px; } [data-density="micro"] { --ctrl-fs-sub: var(--fs-xs); } }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenMediaSiblingRoot, DENSITY_SCALE).map((violation) => violation.detail)).toContain("@media (width < 60rem) --ctrl-fs-sub: 허용 밖 9px");
    const brokenSecondRoot = `${tokensText}\n:root { --fs-xs: 9px; }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenSecondRoot, DENSITY_SCALE).map((violation) => violation.detail)).toContain("micro --ctrl-fs-sub: 허용 밖 9px");
    const brokenRootCompound = `${tokensText}\n:root[data-density="micro"] { --ctl-s: 20px; }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenRootCompound, DENSITY_SCALE).map((violation) => violation.detail)).toContain("micro --ctl-s: 20px < 24px");
    const brokenHtmlCompound = `${tokensText}\nhtml[data-density="micro"] { --ctrl-fs-b: var(--fs-h); }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenHtmlCompound, DENSITY_SCALE).map((violation) => violation.detail)).toContain("micro --ctrl-fs-b/--ctrl-row: 20px > 24px * 0.8");
    const brokenStyleCompound = `${tokensText}\n[data-density="micro"][data-style="bento"] { --ctrl-fs-b: var(--fs-h); }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenStyleCompound, DENSITY_SCALE).map((violation) => violation.detail)).toContain("micro --ctrl-fs-b/--ctrl-row: 20px > 24px * 0.8");
    const brokenMediaCustomPanel = `${tokensText}\n@media (width < 60rem) { .panel { --ctrl-fs-b: var(--fs-h); } }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenMediaCustomPanel, DENSITY_SCALE).map((violation) => violation.detail)).toContain("@media (width < 60rem) micro --ctrl-fs-b/--ctrl-row: 20px > 24px * 0.8");

    const mediaWithMultilineRoot = `${tokensText}\n@media (width < 40rem) {\n  :root {\n    --fs-xs: 13px;\n    --row-h: 44px;\n    --win-colhead-h: 32px;\n    --win-chip-h: 18px;\n  }\n}`;
    expect(parseControlDensityTable(mediaWithMultilineRoot, DENSITY_SCALE).get("micro")?.["--ctrl-fs-sub"]).toBe(12);
    expect(findDensityScaleViolations(TOKENS_PATH, mediaWithMultilineRoot, DENSITY_SCALE)).toEqual([]);
    expect(findWindowDensityViolations(TOKENS_PATH, mediaWithMultilineRoot, DENSITY_SCALE)).toEqual([]);

    const brokenMediaWindowChipViaFont = `${tokensText}\n@media (width < 40rem) { :root { --fs-xs: 13px; } }`;
    expect(findWindowDensityViolations(TOKENS_PATH, brokenMediaWindowChipViaFont, DENSITY_SCALE).map((violation) => violation.detail)).toContain("@media (width < 40rem) ultra --win-chip-h: 13px > 15px * 0.8");

    const brokenNotNormal = `${tokensText}\n:not([data-density="normal"]) { --ctl-s: 20px; }`;
    const notNormalDetails = findControlDensityViolations(TOKENS_PATH, brokenNotNormal, DENSITY_SCALE).map((violation) => violation.detail);
    expect(notNormalDetails).toContain("micro --ctl-s: 20px < 24px");
    expect(notNormalDetails).not.toContain("normal --ctl-s: 20px < 24px");

    const brokenSpecificityEarlierHtml = `${tokensText}\nhtml[data-density="micro"] { --ctl-s: 20px; }\n:root { --ctl-s: 24px; }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenSpecificityEarlierHtml, DENSITY_SCALE).map((violation) => violation.detail)).toContain("micro --ctl-s: 20px < 24px");

    const brokenTrailingRoot = `${tokensText}\n:root { --ctl-s: 20px; }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenTrailingRoot, DENSITY_SCALE).map((violation) => violation.detail)).toContain("micro --ctl-s: 20px < 24px");

    const brokenMediaSpecificity = `${tokensText}\n@media (width < 60rem) { html[data-density="micro"] { --ctl-s: 20px; } :root { --ctl-s: 24px; } }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenMediaSpecificity, DENSITY_SCALE).map((violation) => violation.detail)).toContain("@media (width < 60rem) micro --ctl-s: 20px < 24px");

    const brokenMediaCap = `${tokensText}\n@media (width < 60rem) { [data-density="spacious"] { --ctrl-row: 40px; } }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenMediaCap, DENSITY_SCALE).map((violation) => violation.detail)).toContain("@media (width < 60rem) spacious --ctrl-row: 40px !== normal 38px");

    const brokenMediaMono = `${tokensText}\n@media (width < 60rem) { [data-density="normal"] { --ctl-m: 26px; } }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenMediaMono, DENSITY_SCALE).map((violation) => violation.detail)).toContain("@media (width < 60rem) compact→normal --ctl-m: 고정 높이 28px !== 26px");

    const brokenSizeRef = `${tokensText.replace("--ctl-s: 24px;", "--ctl-s: var(--size-24);")}\n.panel { --size-24: 18px; }`;
    expect(findControlDensityViolations(TOKENS_PATH, brokenSizeRef, DENSITY_SCALE).map((violation) => violation.detail)).toContain("micro --ctl-s: 18px < 24px");
  });

  it("단일 CSS 파서가 html[data-density=…]·후행 :root·@media·:is()/:where()·:not()·scoped 캐스케이드를 일관되게 처리한다", () => {
    const tokensText = rawSources[TOKENS_PATH]!;

    const htmlUnquotedCtrl = `${tokensText}\nhtml[data-density=micro] { --ctl-s: 20px; }`;
    expect(parseControlDensityTable(htmlUnquotedCtrl, DENSITY_SCALE).get("micro")?.["--ctl-s"]).toBe(20);

    const trailingRootCtrl = `${tokensText}\n:root { --ctl-s: 20px; }`;
    expect(parseControlDensityTable(trailingRootCtrl, DENSITY_SCALE).get("micro")?.["--ctl-s"]).toBe(20);

    const earlierHtmlBeatsTrailingRoot = `${tokensText}\nhtml[data-density=micro] { --ctl-s: 20px; }\n:root { --ctl-s: 24px; }`;
    expect(parseControlDensityTable(earlierHtmlBeatsTrailingRoot, DENSITY_SCALE).get("micro")?.["--ctl-s"]).toBe(20);

    const htmlUnquotedWindow = `${tokensText}\nhtml[data-density=micro] { --win-colhead-h: 18px; }`;
    expect(findWindowDensityViolations(TOKENS_PATH, htmlUnquotedWindow, DENSITY_SCALE).map((v) => v.detail)).toContain("micro --win-colhead-h: CSS 18px !== density.ts 20px");

    const trailingRootWindow = `${tokensText}\n:root { --win-colhead-h: 26px; }`;
    expect(findWindowDensityViolations(TOKENS_PATH, trailingRootWindow, DENSITY_SCALE).map((v) => v.detail)).toContain("micro --win-colhead-h: CSS 26px !== density.ts 20px");

    const brokenMediaWindowRatio = `${tokensText}\n@media (width < 60rem) { [data-density="micro"] { --win-colhead-h: 12px; } }`;
    expect(findWindowDensityViolations(TOKENS_PATH, brokenMediaWindowRatio, DENSITY_SCALE).map((v) => v.detail)).toContain("@media (width < 60rem) micro --win-colhead-h: 11px > 12px * 0.8");

    const brokenMediaWindowMono = `${tokensText}\n@media (width < 60rem) { [data-density="normal"] { --win-colhead-h: 20px; } }`;
    expect(findWindowDensityViolations(TOKENS_PATH, brokenMediaWindowMono, DENSITY_SCALE).map((v) => v.detail)).toContain("@media (width < 60rem) compact→normal --win-colhead-h: 22px > 20px");

    const htmlUnquotedScale = `${tokensText}\nhtml[data-density=micro] { --row-h: 22px; }`;
    expect(findDensityScaleViolations(TOKENS_PATH, htmlUnquotedScale, DENSITY_SCALE).map((v) => v.detail)).toContain("micro --row-h: 22 !== 20px");

    const trailingRootScale = `${tokensText}\n:root { --row-h: 44px; }`;
    expect(findDensityScaleViolations(TOKENS_PATH, trailingRootScale, DENSITY_SCALE).map((v) => v.detail)).toContain("micro --row-h: 44 !== 20px");

    const brokenMediaScaleFont = `${tokensText}\n@media (width < 60rem) { [data-density="micro"] { --fs-row: 10px; } }`;
    expect(findDensityScaleViolations(TOKENS_PATH, brokenMediaScaleFont, DENSITY_SCALE).map((v) => v.detail)).toContain("@media (width < 60rem) micro --fs-row: 허용 밖 10px");

    const brokenMediaScaleRow = `${tokensText}\n@media (width < 60rem) { [data-density="micro"] { --row-h: 12px; } }`;
    expect(findDensityScaleViolations(TOKENS_PATH, brokenMediaScaleRow, DENSITY_SCALE).map((v) => v.detail)).toContain("@media (width < 60rem) micro --row-h: 12px > 12px * 0.8");

    const isMultiDensity = `${tokensText}\n:is([data-density="micro"], [data-density="ultra"]) { --ctl-s: 20px; }`;
    const isMultiDetails = findControlDensityViolations(TOKENS_PATH, isMultiDensity, DENSITY_SCALE).map((v) => v.detail);
    expect(isMultiDetails).toContain("micro --ctl-s: 20px < 24px");
    expect(isMultiDetails).toContain("ultra --ctl-s: 20px < 24px");
    expect(isMultiDetails).not.toContain("compact --ctl-s: 20px < 24px");

    const whereLowerSpecificity = `${tokensText}\n:where([data-density="micro"], [data-density="ultra"]) { --ctl-s: 20px; }`;
    expect(findControlDensityViolations(TOKENS_PATH, whereLowerSpecificity, DENSITY_SCALE)).toEqual([]);

    const whereActive = tokensText
      .replace(`--ctl-s: 24px; `, "")
      .concat(`\n:where([data-density="micro"], [data-density="ultra"]) { --ctl-s: 20px; }`);
    const whereActiveDetails = findControlDensityViolations(TOKENS_PATH, whereActive, DENSITY_SCALE).map((v) => v.detail);
    expect(whereActiveDetails).toContain("micro --ctl-s: 20px < 24px");
    expect(whereActiveDetails).toContain("ultra --ctl-s: 20px < 24px");

    const upperNotNormal = `${tokensText}\n:NOT([data-density="normal"]) { --ctl-s: 20px; }`;
    const upperNotDetails = findControlDensityViolations(TOKENS_PATH, upperNotNormal, DENSITY_SCALE).map((v) => v.detail);
    expect(upperNotDetails).toContain("micro --ctl-s: 20px < 24px");
    expect(upperNotDetails).not.toContain("normal --ctl-s: 20px < 24px");

    const notAnyDensity = `${tokensText}\n:not([data-density]) { --ctl-s: 20px; }`;
    const notAnyDetails = findControlDensityViolations(TOKENS_PATH, notAnyDensity, DENSITY_SCALE).map((v) => v.detail);
    expect(notAnyDetails).toContain(":root --ctl-s: 20 !== compact 24px");
    expect(notAnyDetails).not.toContain("micro --ctl-s: 20px < 24px");

    const compoundNot = `${tokensText}\n:not([data-density="normal"][data-style="bento"]) { --ctl-s: 20px; }`;
    const compoundNotDetails = findControlDensityViolations(TOKENS_PATH, compoundNot, DENSITY_SCALE).map((v) => v.detail);
    expect(compoundNotDetails).toContain("normal --ctl-s: 20px < 24px");
    expect(compoundNotDetails).toContain("micro --ctl-s: 20px < 24px");

    const notNormalCap = `${tokensText}\n:not([data-density="normal"]) { --ctrl-row: 40px; }`;
    const notNormalCapDetails = findControlDensityViolations(TOKENS_PATH, notNormalCap, DENSITY_SCALE).map((v) => v.detail);
    expect(notNormalCapDetails).toContain("spacious --ctrl-row: 40px !== normal 38px");
    expect(notNormalCapDetails).toContain("compact→normal --ctrl-row: 40px >= 38px");

    const scopedCap = `${tokensText}\n[data-style="bento"][data-density="spacious"] { --ctrl-row: 44px; }`;
    expect(findControlDensityViolations(TOKENS_PATH, scopedCap, DENSITY_SCALE).map((v) => v.detail)).toContain("spacious --ctrl-row: 44px !== normal 38px");

    const scopedMono = `${tokensText}\n[data-style="bento"][data-density="normal"] { --ctl-m: 26px; }`;
    expect(findControlDensityViolations(TOKENS_PATH, scopedMono, DENSITY_SCALE).map((v) => v.detail)).toContain("compact→normal --ctl-m: 고정 높이 28px !== 26px");

    const scopedTrailingOverride = `${tokensText}\n[data-density="micro"][data-style="bento"] { --ctl-s: 20px; }\n[data-density="micro"][data-style="bento"] { --ctl-s: 24px; }\n.panel { --ctl-s: 20px; }\n.panel { --ctl-s: 24px; }`;
    expect(findControlDensityViolations(TOKENS_PATH, scopedTrailingOverride, DENSITY_SCALE)).toEqual([]);

    const topScopedPlusMedia = `${tokensText}\n[data-density="normal"][data-style="bento"], [data-density="spacious"][data-style="bento"] { --ctrl-fs-b: var(--fs-h); }\n@media (width < 60rem) { :root, [data-density] { --ctrl-row: 24px; } }`;
    const topScopedPlusMediaDetails = findControlDensityViolations(TOKENS_PATH, topScopedPlusMedia, DENSITY_SCALE).map((v) => v.detail);
    expect(topScopedPlusMediaDetails).toContain("@media (width < 60rem) normal --ctrl-fs-b/--ctrl-row: 20px > 24px * 0.8");
    expect(topScopedPlusMediaDetails.some((detail) => !detail.startsWith("@media "))).toBe(false);

    const topDescendantPlusMedia = `${tokensText}\n[data-density="normal"] .panel, [data-density="spacious"] .panel { --ctrl-fs-b: var(--fs-h); }\n@media (width < 60rem) { :root, [data-density] { --ctrl-row: 24px; } }`;
    const topDescendantPlusMediaDetails = findControlDensityViolations(TOKENS_PATH, topDescendantPlusMedia, DENSITY_SCALE).map((v) => v.detail);
    expect(topDescendantPlusMediaDetails).toContain("@media (width < 60rem) normal --ctrl-fs-b/--ctrl-row: 20px > 24px * 0.8");
    expect(topDescendantPlusMediaDetails.some((detail) => !detail.startsWith("@media "))).toBe(false);
  });

  it("창 본문 6단계 밀도 토큰이 단조 증가·compact=:root·글자 비율·폰 리셋을 만족한다", () => {
    const tokensText = rawSources[TOKENS_PATH]!;
    expect(findWindowDensityViolations(TOKENS_PATH, tokensText, DENSITY_SCALE)).toEqual([]);
    const brokenCompact = tokensText.replace("[data-density=\"compact\"] { --win-colhead-h: 22px;", "[data-density=\"compact\"] { --win-colhead-h: 26px;");
    expect(findWindowDensityViolations(TOKENS_PATH, brokenCompact, DENSITY_SCALE).map((violation) => violation.detail)).toContain(":root --win-colhead-h: 22 !== compact 26px");
    const brokenMono = tokensText.replace("[data-density=\"ultra\"] { --win-colhead-h: 21px;", "[data-density=\"ultra\"] { --win-colhead-h: 20px;");
    expect(findWindowDensityViolations(TOKENS_PATH, brokenMono, DENSITY_SCALE).map((violation) => violation.detail)).toContain("micro→ultra --win-colhead-h: 20px >= 20px");
    expect(tokensText).toMatch(/@media \(width < 48rem\), \(\(height < 30rem\) and \(pointer: coarse\)\)\s*\{[\s\S]*:root,\s*\[data-density\]\s*\{[^}]*--win-colhead-h:\s*24px[^}]*--win-pad-x:\s*var\(--s3\)[^}]*--win-pad-xs:\s*var\(--s2\)[^}]*--win-gap:\s*var\(--s1\)[^}]*--win-chip-h:\s*16px/);
  });

  it("market-window.css 6단계 호가 블록이 tokens.css 표(--fs-row-N·--fs-row-sub-N)와 DENSITY_SCALE에 일치한다", () => {
    const tokensText = rawSources[TOKENS_PATH];
    const marketWindowPath = "/src/styles/market-window.css";
    const marketWindowText = rawSources[marketWindowPath];
    expect(tokensText).toBeDefined();
    expect(marketWindowText).toBeDefined();
    expect(findLadderScaleViolations(marketWindowPath, marketWindowText!, tokensText!, DENSITY_SCALE)).toEqual([]);
    expect(marketWindowText).toMatch(/@media \(width < 48rem\), \(\(height < 30rem\) and \(pointer: coarse\)\)\s*\{[^}]*--mw-row-h:\s*var\(--touch-min\)/);
    const drifted = marketWindowText!.replace("--mw-row-fs:var(--fs-row-4);", "--mw-row-fs:var(--fs-s);");
    expect(findLadderScaleViolations(marketWindowPath, drifted, tokensText!, DENSITY_SCALE).map((violation) => violation.detail)).toEqual([
      "compact --mw-row-fs: var(--fs-s) !== var(--fs-row-4)",
      "compact --mw-row-fs: 13 !== 14px",
    ]);
  });
});

describe("목록 행 TSX 글자 유틸리티", () => {
  it("대상 파일에서 text-row* 밖의 글자 크기 유틸리티나 인라인 fontSize를 쓰면 잡는다", () => {
    const bad: SourceFile = {
      path: "/src/features/watch/WatchRow.tsx",
      text: `const a = <span className="text-b phone:text-m text-xs text-[12px] text-[var(--fs-s)]" style={{ fontSize: 13 }} />;`,
    };
    expect(findListRowTsxFontViolations([bad]).map((violation) => violation.detail)).toEqual([
      "text-b",
      "text-m",
      "text-xs",
      "text-[12px]",
      "text-[var(--fs-s)]",
      "fontSize: 13",
    ]);
    const ok: SourceFile = {
      path: "/src/features/watch/WatchRow.tsx",
      text: `const a = <span className="text-row text-row-sub text-row-note text-right text-text-2 text-[var(--on-data)]" style={{ fontSize: "var(--fs-row)" }} />;`,
    };
    expect(findListRowTsxFontViolations([ok])).toEqual([]);
  });

  it("관심종목·조건검색 행 TSX 네 파일이 모두 존재하고 text-row*만 쓴다", () => {
    for (const path of LIST_ROW_TSX_PATHS) expect(rawSources[path], path).toBeDefined();
    expect(findListRowTsxFontViolations(sources)).toEqual([]);
  });
});

describe("글자 크기 토큰 유틸리티", () => {
  it("length: 없이 글자 크기 토큰을 쓰면 Tailwind가 색으로 만들므로 잡는다", () => {
    const text = `<span className="text-[var(--ctrl-fs-s)] phone:text-[var(--fs-b)] text-(--fs-row-sub) text-[length:var(--ctrl-fs-m)] text-(length:--fs-s) text-[var(--on-data)]" />`;
    expect(findUnhintedTextSizes([{ path: "/src/features/a/A.tsx", text }]).map((violation) => violation.detail)).toEqual(["text-[var(--ctrl-fs-s)]", "text-[var(--fs-b)]", "text-(--fs-row-sub)"]);
  });

  it("앱 소스에는 length: 없는 글자 크기 토큰이 없다", () => {
    expect(findUnhintedTextSizes(sources)).toEqual([]);
  });
});

const WINDOW_STEPS = { width: Object.values(WINDOW_WIDTH_STEPS), height: Object.values(WINDOW_HEIGHT_STEPS) };
const KIND_CONTAINERS: Readonly<Record<string, WindowKind>> = {
  book: "book",
  od: "order",
  "od-account": "order",
  "od-summary": "order",
  tr: "trades",
  pg: "program",
  brokers: "brokers",
  pm: "premarket",
  thm: "themes",
  "wh-window": "whale",
};
const minSizeAcrossDensities = (kind: WindowKind) => ({
  w: Math.min(...DENSITY_SCALE.map(({ value }) => contentMinSize(kind, value).w)),
  h: Math.min(...DENSITY_SCALE.map(({ value }) => contentMinSize(kind, value).h)),
});
const KIND_MIN_SIZES = new Map(Object.entries(KIND_CONTAINERS).map(([name, kind]) => [name, minSizeAcrossDensities(kind)]));

describe("창 폭·높이 단계 규칙", () => {
  it("win 컨테이너 질의는 W·H 단계 px만 쓴다", () => {
    const css = "@container win (width < 300px) { .a { gap:0; } } @container win (width < 320px) and (height < 240px) { .b { gap:0; } } @container win (max-height: 20rem) { .c { gap:0; } } @container od (width < 320px) { .d { gap:0; } }";
    expect(findWindowStepViolations([{ path: "/src/a.css", text: css }], WINDOW_CONTAINER, WINDOW_STEPS).map((violation) => violation.detail)).toEqual(["win (width < 320px)", "win (max-height: 20rem)"]);
  });

  it("범위·논리 키워드·대문자처럼 해석하지 못하는 win 질의는 통째로 잡는다", () => {
    const css = "@container win (301px < width < 500px) { .a { gap:0; } } @container win (inline-size < 301px) { .b { gap:0; } } @container win (WIDTH < 300px) { .c { gap:0; } } @container win (width < 300px) or (width < 360px) { .d { gap:0; } }";
    expect(findWindowStepViolations([{ path: "/src/a.css", text: css }], WINDOW_CONTAINER, WINDOW_STEPS).map((violation) => violation.detail)).toEqual(["win (301px < width < 500px)", "win (inline-size < 301px)", "win (WIDTH < 300px)", "win (width < 300px) or (width < 360px)"]);
  });

  it("지금 저장소의 win 컨테이너 질의는 단계 토큰만 쓴다", () => {
    expect(findWindowStepViolations(sources, WINDOW_CONTAINER, WINDOW_STEPS)).toEqual([]);
  });

  it("창 컨테이너 기준점이 최소 크기 이하이면 닿지 않는 규칙으로 잡고 넓힘 조건과 이름 없는 질의는 건너뛴다", () => {
    const css = "@container od (width < 410px) { .a { gap:0; } } @container od (width < 421px) { .b { gap:0; } } @container od (width >= 680px) { .c { gap:0; } } @container (width < 100px) { .d { gap:0; } } @container scr (max-height: 240px) { .e { gap:0; } } @container scr (max-height: 239px) { .f { gap:0; } }";
    const minSizes = new Map([["od", { w: 420, h: 520 }], ["scr", { w: 280, h: 240 }]]);
    expect(findUnreachableContainerQueries([{ path: "/src/a.css", text: css }], minSizes).map((violation) => violation.detail)).toEqual(["od (width < 410px) · 최소 420px", "scr (max-height: 239px) · 최소 240px"]);
  });

  it("창 컨테이너 질의가 or·not·뒤집은 범위·px 아닌 단위를 쓰면 닿는지 가릴 수 없어 해석 불가로 잡고 쉼표 목록은 질의마다 본다", () => {
    const css = "@container od (width < 100px) or (width < 600px) { .a { gap:0; } } @container od not (width >= 400px) { .b { gap:0; } } @container od (400px > width) { .c { gap:0; } } @container od (width < 25rem) { .d { gap:0; } } @container od (width < 100px) and (height < 900px) { .e { gap:0; } } @container pg (width < 300px), od (width < 410px) { .f { gap:0; } }";
    expect(findUnreachableContainerQueries([{ path: "/src/a.css", text: css }], new Map([["od", { w: 420, h: 520 }]])).map((violation) => `${violation.rule}: ${violation.detail}`)).toEqual([
      "해석할 수 없는 창 컨테이너 질의: od (width < 100px) or (width < 600px)",
      "해석할 수 없는 창 컨테이너 질의: od not (width >= 400px)",
      "해석할 수 없는 창 컨테이너 질의: od (400px > width)",
      "해석할 수 없는 창 컨테이너 질의: od (width < 25rem)",
      "최소 크기에서 닿지 않는 창 규칙: od (width < 100px) · 최소 420px",
      "최소 크기에서 닿지 않는 창 규칙: od (width < 410px) · 최소 420px",
    ]);
    expect(findWindowStepViolations([{ path: "/src/a.css", text: "@container od (width < 410px), win (width < 320px) { .a { gap:0; } }" }], WINDOW_CONTAINER, WINDOW_STEPS).map((violation) => violation.detail)).toEqual(["win (width < 320px)"]);
  });

  it("기본 설정의 최소 크기에서 닿지 않는 창 규칙이 없다", () => {
    expect(findUnreachableContainerQueries(sources, KIND_MIN_SIZES)).toEqual([]);
  });

  it("W·H 단계는 넓은 단계부터 좁아지고 W0 경계는 300px이다", () => {
    expect(Object.values(WINDOW_WIDTH_STEPS)).toEqual([480, 360, 300]);
    expect(Object.values(WINDOW_HEIGHT_STEPS)).toEqual([360, 240]);
  });
});

describe("모션 값 직접 쓰기 규칙", () => {
  const strict = (text: string) => findMotionLiteralViolations([{ path: "/src/a.css", text }], ["/src/a.css"]);

  it("원시 ms·s 값을 잡는다", () => {
    expect(strict(".a { transition: opacity 140ms var(--ease); } .b { animation: x 1.3s var(--ease); }").map((violation) => violation.detail)).toEqual([
      "transition: opacity 140ms var(--ease)",
      "animation: x 1.3s var(--ease)",
    ]);
  });

  it("ease와 linear 키워드를 잡고 ease-out 같은 이름 곡선은 허용한다", () => {
    expect(strict(".a { animation: x var(--pulse) ease; } .b { transition: opacity var(--dur) linear; }")).toHaveLength(2);
    expect(strict(".a { animation: x var(--pulse) ease-out 3; } .b { animation: y var(--flash-tick) steps(1, end); }")).toEqual([]);
  });

  it("토큰과 var()만 쓰면 통과한다", () => {
    expect(strict(".a { transition: opacity var(--dur-fast) var(--ease); animation-duration: var(--flash-row, 900ms); }")).toEqual([]);
  });

  it("엄격 목록 밖 파일은 보지 않는다", () => {
    expect(findMotionLiteralViolations([{ path: "/src/b.css", text: ".a { transition: opacity 140ms ease; }" }], ["/src/a.css"])).toEqual([]);
  });

  it("지금 저장소의 엄격 목록 파일은 규칙을 지킨다", () => {
    expect(findMotionLiteralViolations(sources)).toEqual([]);
  });
});

describe("열 머리 공용 모양 규칙", () => {
  const css = (text: string, path = "/src/features/x/a.css"): SourceFile[] => [{ path, text }];

  it("th·thead·*colhead*·*-th 선택자가 글자·색·바탕·높이를 직접 정하면 잡는다", () => {
    const text = ".x-table th { font-size: var(--fs-s); } thead { background: var(--bg); } .x-colhead { height: 24px; } .inv-th, .x-name { font-weight: 600; } @media (width < 48rem) { .x th:first-child { color: var(--text); } }";
    expect(findColumnHeadViolations(css(text)).map((violation) => violation.detail)).toEqual([
      ".x-table th: font-size",
      "thead: background",
      ".x-colhead: height",
      ".inv-th: font-weight",
      ".x th:first-child: color",
    ]);
  });

  it("--colhead-* 토큰, 배치 속성, 머리 안쪽 요소, 본문 칸은 통과한다", () => {
    const text = ".x th { color: var(--colhead-color); background: var(--colhead-bg); text-align: right; padding: 0 var(--s2); } .x thead span { color: var(--text); } .x td { font-size: var(--fs-s); } .x-theme { color: var(--text); } .x th[scope=\"row\"] { color: var(--text); } .x-tr:not(.x-th):hover { background: var(--hover); } .x tfoot th, .x tbody th { color: var(--text-3); }";
    expect(findColumnHeadViolations(css(text))).toEqual([]);
  });

  it("-head·-lhead 클래스, columnheader 역할, thead tr, min-height·line-height를 잡는다", () => {
    const text = ".x-tbl-head { font-size: var(--fs-s); } .x-lhead { color: var(--text); } .x [role=\"columnheader\"] { font-weight: 600; } .x thead tr { background: var(--bg); } .x th { min-height: 24px; line-height: 1; }";
    expect(findColumnHeadViolations(css(text)).map((violation) => violation.detail)).toEqual([
      ".x-tbl-head: font-size",
      ".x-lhead: color",
      ".x [role=\"columnheader\"]: font-weight",
      ".x thead tr: background",
      ".x th: min-height",
      ".x th: line-height",
    ]);
  });

  it("ColHead·TableHead에 붙인 클래스는 이름과 상관없이 열 머리로 본다", () => {
    const files: SourceFile[] = [
      { path: "/src/features/x/X.tsx", text: '<ColHead\n  data-surface="phone"\n  className="x-tr x-labels"\n  role="row"\n/>' },
      { path: "/src/features/x/a.css", text: ".x-tr { height: 24px; } .x-labels { color: var(--text); } .x-tr:hover { background: var(--hover); } .x-row { color: var(--text); }" },
    ];
    expect(findColumnHeadViolations(files).map((violation) => violation.detail)).toEqual([".x-tr: height", ".x-labels: color", ".x-tr:hover: background"]);
  });

  it("열 머리 th에 붙인 칸 클래스도 열 머리로 보고, td로 좁힌 규칙은 통과한다", () => {
    const files: SourceFile[] = [
      { path: "/src/features/x/X.tsx", text: '<th scope="col" className="x-rank">#</th><th className="x-num">값</th><th scope="row" className="x-name">이름</th>' },
      { path: "/src/features/x/a.css", text: ".x-rank { color: var(--text-2); } .x-num { font-weight: 600; } .x-name { color: var(--text); } .x-rank:where(td) { color: var(--text-2); } .x-table td.x-num { color: var(--text); }" },
    ];
    expect(findColumnHeadViolations(files).map((violation) => violation.detail)).toEqual([".x-rank: color", ".x-num: font-weight"]);
  });

  it("행 클래스가 :not으로 열 머리를 빼면 통과한다", () => {
    const files: SourceFile[] = [
      { path: "/src/features/x/X.tsx", text: '<ColHead className="x-tr x-th" />' },
      { path: "/src/features/x/a.css", text: ".x-tr:where(:not(.x-th)) { height: 24px; font-size: var(--fs-s); } .x-tr:not(.x-th):hover { background: var(--hover); } .x-tr { display: grid; }" },
    ];
    expect(findColumnHeadViolations(files)).toEqual([]);
  });

  it("행 클래스가 열 머리가 아닌 것만 빼면 여전히 잡는다", () => {
    const files: SourceFile[] = [
      { path: "/src/features/x/X.tsx", text: '<ColHead className="x-tr x-th" />' },
      { path: "/src/features/x/a.css", text: ".x-tr:not(.x-estimated) { height: 24px; }" },
    ];
    expect(findColumnHeadViolations(files).map((violation) => violation.detail)).toEqual([".x-tr:not(.x-estimated): height"]);
  });

  it("제목 줄과 문서에 적은 예외 클래스는 통과한다", () => {
    const text = [...TITLE_HEAD_CLASSES, ...COLUMN_HEAD_EXCEPTION_CLASSES].map((name) => `.${name} { color: var(--text); }`).join(" ");
    expect(findColumnHeadViolations(css(text))).toEqual([]);
  });

  it("예외 목록의 클래스는 실제 features 시트에 남아 있다", () => {
    const sheets = sources.filter((file) => file.path.startsWith("/src/features/") && file.path.endsWith(".css")).map((file) => file.text).join("\n");
    const stale = [...TITLE_HEAD_CLASSES, ...COLUMN_HEAD_EXCEPTION_CLASSES].filter((name) => !new RegExp(`\\.${name}(?![\\w-])`).test(sheets));
    expect(stale).toEqual([]);
  });

  it("열 머리 모양 예외는 디자인 문서에 적혀 있다", () => {
    const documented = [...COLUMN_HEAD_EXCEPTION_CLASSES, "br-tbl-side-sell", "br-tbl-side-buy", "br-tbl-split"];
    expect(documented.filter((name) => !DESIGN_SYSTEM.includes(`\`.${name}\``))).toEqual([]);
  });

  it("행과 함께 쓰는 프로그램 표 클래스는 열 머리 모양을 바꾸지 않는다", () => {
    const rowRules = sources
      .find((file) => file.path === "/src/styles/market-window.css")!
      .text.split("\n")
      .filter((line) => /^\s*\.pg-t[rh](?![\w-])/.test(line))
      .join("\n");
    const window = sources.find((file) => file.path === "/src/features/program/ProgramWindow.tsx")!;
    expect(findColumnHeadViolations([window, { path: "/src/features/program/rows.css", text: rowRules }])).toEqual([]);
    expect(rowRules).not.toContain("--colhead-");
  });

  it("투자자·순위 표는 --colhead-* 값을 다시 적어 행 규칙을 덮지 않는다", () => {
    const sheet = (path: string) => sources.find((file) => file.path === path)!.text;
    expect(sheet("/src/features/investors/investors.css")).not.toContain("var(--colhead-");
    expect(sheet("/src/features/ranking/ranking.css")).not.toContain("var(--colhead-");
  });

  it("호가 사다리 머리는 ColHead가 모양을 정하고 배치 클래스는 다시 적지 않는다", () => {
    const sheet = (path: string) => sources.find((file) => file.path === path)!.text;
    const layout = sheet("/src/styles/market-window.css").split("\n").find((line) => line.startsWith(".mw-lhead, .od-colhead {"))!;
    expect(layout).not.toMatch(/(?<![\w-])(?:color|background|font-size|font-weight|white-space):|--colhead-/);
    expect(sheet("/src/styles/market-window.css")).not.toContain("--mw-colhead-h:var(--win-colhead-h)");
    expect(sheet("/src/styles/tokens.css")).not.toMatch(/\.(?:mw-lhead|od-colhead)/);
    const handmade = sources.flatMap((file) => [...file.text.matchAll(/<div\s[^<>]*className="((?:mw-lhead|od-colhead)(?![\w-])[^"]*)"/g)].map((match) => match[1]));
    expect(handmade).toEqual([]);
  });

  it("features 밖 시트는 건너뛴다", () => {
    expect(findColumnHeadViolations(css(".x th { color: var(--text); }", "/src/styles/a.css"))).toEqual([]);
  });

  it("지금 저장소의 features 시트는 규칙을 지킨다", () => {
    expect(findColumnHeadViolations(sources)).toEqual([]);
  });
});

describe("강조색 글자 사용 금지 규칙", () => {
  it("CSS와 TSX에서 --accent를 글자색으로 쓰면 잡는다", () => {
    const files: SourceFile[] = [
      { path: "/src/a.css", text: ".a { color: var(--accent); } .b { color: var(--accent) !important; }" },
      { path: "/src/A.tsx", text: `const a = <span className="text-accent hover:text-accent text-[var(--accent)] text-(--accent)" style={{ color: "var(--accent)" }} />;` },
    ];
    expect(findAccentTextViolations(files).map((violation) => violation.detail)).toEqual([
      "color: var(--accent)",
      "color: var(--accent) !important",
      "text-accent",
      "text-accent",
      "text-[var(--accent)]",
      "text-(--accent)",
      "color: var(--accent)",
    ]);
  });

  it("테두리·배경·accent-color·--accent-ink와 주석은 통과한다", () => {
    const files: SourceFile[] = [
      { path: "/src/a.css", text: "/* color: var(--accent); */ .a { border-color: var(--accent); background-color: var(--accent); accent-color: var(--accent); outline-color: var(--accent); caret-color: var(--accent); text-decoration-color: var(--accent); color: var(--accent-ink); color: var(--text); }" },
      { path: "/src/A.tsx", text: `// text-accent\nconst a = <span className="bg-accent border-accent ring-accent text-accent-ink text-text text-[var(--accent-ink)] text-(--accent-soft)" style={{ borderColor: "var(--accent)", color: "var(--accent-ink)" }} />;` },
    ];
    expect(findAccentTextViolations(files)).toEqual([]);
  });

  it("지금 저장소에서 --accent 글자색 사용이 0건이다", () => {
    expect(findAccentTextViolations(sources)).toEqual([]);
  });
});

describe("카드 없는 페이지 제목 규칙", () => {
  const titleSheet = (override: Readonly<Record<string, string>> = {}): SourceFile => ({
    path: PAGE_TITLE_SHEET,
    text: Object.entries(PAGE_TITLE_SIZES).map(([selector, size]) => `${selector} { ${override[selector] ?? `font-size: var(${size}); font-weight: 700;`} }`).join("\n"),
  });

  it("세 제목의 크기나 굵기가 다르거나 규칙이 없으면 잡는다", () => {
    expect(findPageTitleViolations([titleSheet()], TOKENS_PATH)).toEqual([]);
    const changed = titleSheet({ "[data-cardless] .page-stage .page-section-title": "font-size: var(--fs-h); font-weight: 600;", "[data-cardless] .page-stage .page-part-title": "" });
    expect(findPageTitleViolations([changed], TOKENS_PATH).map((violation) => violation.detail)).toEqual([
      "[data-cardless] .page-stage .page-section-title: var(--fs-h) 600 (기대: var(--fs-section) 700)",
      "[data-cardless] .page-stage .page-part-title: 없음 없음 (기대: var(--fs-part) 700)",
    ]);
  });

  it("제목 전용 크기를 다른 규칙이나 화면 코드가 쓰면 잡는다", () => {
    const files: SourceFile[] = [
      { path: "/src/features/x/x.css", text: ".x { font-size: var(--fs-section); }" },
      { path: "/src/features/x/X.tsx", text: 'const x = <b style={{ fontSize: "var(--fs-part)" }} />;' },
      { ...titleSheet(), text: `${titleSheet().text} .page-note { font-size: var(--fs-part); }` },
    ];
    expect(findPageTitleViolations(files, TOKENS_PATH).map((violation) => `${violation.path} ${violation.detail}`)).toEqual([
      "/src/features/x/x.css --fs-section",
      "/src/features/x/X.tsx --fs-part",
      `${PAGE_TITLE_SHEET} --fs-part`,
    ]);
  });

  it("지금 저장소의 페이지 제목은 정한 크기와 굵기이고 전용 크기를 다른 곳에서 쓰지 않는다", () => {
    expect(findPageTitleViolations(sources.filter(({ path }) => isScaledSource(path)), TOKENS_PATH)).toEqual([]);
  });
});

describe("글자 위계 규칙", () => {
  const windowCss = (text: string, path = "/src/features/brokers/sample.css"): SourceFile[] => [{ path, text }];

  it("이름표·단위·설명 접미사 선택자가 --text-2를 쓰면 잡는다", () => {
    const text = ".x-label { color: var(--text-2); } .x-unit { fill: var(--text-2); } .x-desc { color: var(--text-2) !important; } .x-help, .x-caption { color: var(--text-2); }";
    expect(findTextTierViolations(windowCss(text)).map((violation) => violation.detail)).toEqual([
      ".x-label: color: var(--text-2) (기대: var(--text-3))",
      ".x-unit: fill: var(--text-2) (기대: var(--text-3))",
      ".x-desc: color: var(--text-2) (기대: var(--text-3))",
      ".x-help: color: var(--text-2) (기대: var(--text-3))",
      ".x-caption: color: var(--text-2) (기대: var(--text-3))",
    ]);
  });

  it("축 눈금·범례·보합 값 선택자가 --text-3이나 --text를 쓰면 잡는다", () => {
    const text = ".x-axis { color: var(--text-3); } .x-axis-text { fill: var(--text); } .x-flat { color: var(--text-3); } .x-val[data-tone=\"flat\"] { color: var(--text-3); } .x-val[data-tone=none] { color: var(--text); }";
    expect(findTextTierViolations(windowCss(text)).map((violation) => violation.detail)).toEqual([
      ".x-axis: color: var(--text-3) (기대: var(--text-2))",
      ".x-axis-text: fill: var(--text) (기대: var(--text-2))",
      ".x-flat: color: var(--text-3) (기대: var(--text-2))",
      ".x-val[data-tone=\"flat\"]: color: var(--text-3) (기대: var(--text-2))",
      ".x-val[data-tone=none]: color: var(--text) (기대: var(--text-2))",
    ]);
  });

  it("맞는 토큰·배경·자식 요소·작업 공간 창과 다섯 페이지 밖 시트는 통과한다", () => {
    const text = ".x-label { color: var(--text-3); background: var(--text-2); } .x-label b { color: var(--text); } .x-axis { color: var(--text-2); } .x-axis-text { fill: var(--text-2); } .x-val[data-tone=flat] { color: var(--text-2); } .x-end-label[data-tone=flat] { fill: var(--text-2); } .od .od-account-label:hover { color: var(--text-2); }";
    expect(findTextTierViolations(windowCss(text))).toEqual([]);
    expect(findTextTierViolations(windowCss(".x-label { color: var(--text-2); }", "/src/features/ops/a.css"))).toEqual([]);
    expect(findTextTierViolations(windowCss(".x-label { color: var(--text-2); }", "/src/styles/landing.css"))).toEqual([]);
    expect(findTextTierViolations(windowCss(".x-label { color: var(--text-2); }", "/src/features/market-page/a.css")).map((violation) => violation.detail)).toEqual([
      ".x-label: color: var(--text-2) (기대: var(--text-3))",
    ]);
  });

  it("지금 저장소의 작업 공간 창과 다섯 페이지 시트는 글자 위계 위반이 0건이다", () => {
    expect(findTextTierViolations(sources)).toEqual([]);
  });

  it("tokens.css의 .ui-colhead는 굵기 400과 --text-3 색을 쓴다", () => {
    const tokensText = rawSources[TOKENS_PATH]!;
    const block = tokensText.match(/\.ui-colhead\s*\{([^}]*)\}/)?.[1];
    expect(block).toBeDefined();
    expect(block).toMatch(/--colhead-fw:\s*400\b/);
    expect(block).toMatch(/--colhead-color:\s*var\(--text-3\)/);
  });

  it("차트 축과 범례가 정해진 글자 위계 토큰을 쓴다", () => {
    expect(rawSources["/src/chart/axisSizer.ts"]).toMatch(/textColor:\s*t\.text2\b/);
    expect(rawSources["/src/chart/paneLeftAxis.ts"]).toMatch(/fillStyle\s*=\s*tokens\.text2\b/);
    expect(rawSources["/src/chart/crosshairMarker.ts"]).toMatch(/color:\s*"var\(--text-2\)"/);
    expect(rawSources["/src/chart/legend.ts"]).toMatch(/flat:\s*"text-text-2"/);
    expect(rawSources["/src/chart/legend.ts"]).toMatch(/el\("i",\s*"[^"]*\btext-text-3\b[^"]*",\s*label\)/);
  });
});

describe("뜨는 화면 틀·면·묶음 이름표 규칙", () => {
  it("예외·위임 목록 밖의 Popover가 PopoverFrame을 쓰지 않으면 잡는다", () => {
    const files: SourceFile[] = [
      { path: "/src/features/a/Good.tsx", text: "<Popover><PopoverFrame>ok</PopoverFrame></Popover>" },
      { path: "/src/features/a/Bad.tsx", text: "<Popover role=\"dialog\">nope</Popover>" },
      { path: "/src/features/a/Mixed.tsx", text: "<Popover><PopoverFrame>ok</PopoverFrame></Popover><Popover role=\"dialog\">missed</Popover>" },
      { path: "/src/features/a/Toolbar.tsx", text: "<Popover><PopoverFrame>ok</PopoverFrame></Popover><Popover role=\"toolbar\">strip</Popover>" },
      { path: "/src/features/a/Host.tsx", text: "<Popover><Child /></Popover>" },
      { path: "/src/features/a/Child.tsx", text: "<div>no frame</div>" },
      { path: "/src/features/a/Skip.tsx", text: "<Popover>skip</Popover>" },
    ];
    expect(findPopoverFrameViolations(files, { "/src/features/a/Skip.tsx": "예외" }, { "/src/features/a/Host.tsx": ["/src/features/a/Child.tsx"] })).toEqual([
      { path: "/src/features/a/Bad.tsx", rule: "PopoverFrame 누락", detail: "/src/features/a/Bad.tsx (0/1)" },
      { path: "/src/features/a/Mixed.tsx", rule: "PopoverFrame 누락", detail: "/src/features/a/Mixed.tsx (1/2)" },
      { path: "/src/features/a/Host.tsx", rule: "PopoverFrame 위임 대상 누락", detail: "/src/features/a/Child.tsx" },
    ]);
  });

  it("지금 저장소의 모든 Popover 사용처가 PopoverFrame·위임·예외 규칙을 지키고 예외 표에 낡은 항목이 없다", () => {
    expect(findPopoverFrameViolations(sources)).toEqual([]);
    const stale = Object.keys(POPOVER_FRAME_EXCEPTIONS).filter((path) => {
      const text = rawSources[path];
      return text === undefined || !/<Popover(?=[\s>])/.test(text) || /<PopoverFrame(?=[\s>])/.test(text);
    });
    expect(stale).toEqual([]);
  });

  it("팝오버와 대화 상자 배경을 --raised나 --surface로 덮어쓰는 규칙을 잡는다", () => {
    const css = ".ui-popover.x { background: var(--raised); } .ui-dialog.y { background-color: var(--surface); } .ui-popover.ok { background: var(--overlay); } .ui-popover.alt { background: var(--surface-alt); } .ui-dialog .child { background: var(--surface); } .ui-dialog-backdrop { background: var(--surface); }";
    expect(findOverlaySurfaceViolations([{ path: "/src/a.css", text: css }]).map((v) => v.detail)).toEqual([
      ".ui-popover.x: background: var(--raised)",
      ".ui-dialog.y: background-color: var(--surface)",
    ]);
    expect(findOverlaySurfaceViolations(sources)).toEqual([]);
  });

  it("툴팁 모양을 따로 만들거나 브라우저 기본 풍선을 쓰면 잡는다", () => {
    const css = ".my-tip { position: fixed; background: var(--overlay); } .x .chart-tooltip { border-radius: var(--r-m); } .my-tip b { background: none; } .tips { background: none; } .cm-tip { color: var(--text); }";
    const found = findOwnTipViolations([{ path: "/src/a.css", text: css }, { path: "/src/A.tsx", text: "<circle><title>이름</title></circle>" }, { path: "/src/styles/tooltip-drop.css", text: css }]);
    expect(found.map((v) => v.detail)).toEqual([".my-tip: background", ".x .chart-tooltip: border-radius", "<title>"]);
    expect(findOwnTipViolations(sources)).toEqual([]);
  });

  it("메뉴·팝오버 묶음 이름표(.ui-menu-heading, .pop-group-label, [data-menu-group-label]) 색이 --text-3이 아니면 잡는다", () => {
    const css = ".ui-menu-heading { color: var(--text-2); } .pop-group-label { color: var(--text-2); } .x [data-menu-group-label] { color: var(--text); } .ok .ui-menu-heading { color: var(--text-3); }";
    expect(findMenuHeadingColorViolations([{ path: "/src/a.css", text: css }]).map((v) => v.detail)).toEqual([
      ".ui-menu-heading: color: var(--text-2) (기대: var(--text-3))",
      ".pop-group-label: color: var(--text-2) (기대: var(--text-3))",
      ".x [data-menu-group-label]: color: var(--text) (기대: var(--text-3))",
    ]);
    expect(findMenuHeadingColorViolations(sources)).toEqual([]);
  });

  it(":has()를 쓰는 규칙이 이름 없는 요소를 대상으로 하면 잡는다", () => {
    const css = ".a:has(> .b) > * { top: 0; } .a:has(> .b) > :not(.b, .c) { top: 0; } .a:is(:hover, :has(.b :focus)) .c > :last-child { top: 0; } .a:has(> .b) > .c:not(.d) { top: 0; } .a:has(.b) :is(.c, .d) { top: 0; } .a > section:has(.b) + section { top: 0; } .a > * { top: 0; }";
    expect(findUnnamedHasTargetViolations([{ path: "/src/a.css", text: css }]).map((v) => v.detail)).toEqual([
      ".a:has(> .b) > *",
      ".a:has(> .b) > :not(.b, .c)",
      ".a:is(:hover, :has(.b :focus)) .c > :last-child",
    ]);
    expect(findUnnamedHasTargetViolations(sources)).toEqual([]);
  });
});
