import { describe, expect, it } from "vitest";
import { SCALE_BASELINE, SCALE_BASELINE_FILES } from "./scaleBaseline";
import { countScaleViolations, findScaleRegressions, formatScaleBaseline, isScaledSource, measureScaleBaseline, REGENERATE_SCALE_BASELINE, scaleBaselineFileOf, splitScaleBaseline } from "./scaleRules";
import { PAGE_TITLE_SHEET, PAGE_TITLE_SIZES } from "./styleRules";

const rawSources = import.meta.glob<string>("/src/**/*.{css,ts,tsx}", { query: "?raw", import: "default", eager: true });
const baselineTexts = import.meta.glob<string>(["/src/**/scale-baseline.json", "/src/styles/scale-baseline/*.json"], { query: "?raw", import: "default", eager: true });
const sources = Object.entries(rawSources).filter(([path]) => isScaledSource(path)).map(([path, text]) => ({ path, text }));
const lowered = (path: string, rule: string, found: number, allowed: number) => `${path} ${rule}: ${found}건 < 기준 ${allowed}건, 기준을 낮추세요 (${REGENERATE_SCALE_BASELINE})`;

const css = (text: string) => countScaleViolations({ path: "/src/features/x/x.css", text });
const tsx = (text: string) => countScaleViolations({ path: "/src/features/x/X.tsx", text });

describe("척도 밖 값 규칙", () => {
  it("--size-* 사용을 센다", () => {
    expect(css(".a { width: var(--size-220); height: var( --size-4 ); }")).toEqual({ "size-token": 2 });
    expect(tsx('const a = "h-[var(--size-24)]";')).toEqual({ "size-token": 1 });
  });

  it("간격의 원시 px를 세고 0과 간격 단계, 간격 아닌 속성은 통과시킨다", () => {
    expect(css(".a { padding: 0 6px; gap: calc(var(--s1) + 1px); margin-left: -2px; }")).toEqual({ "raw-spacing": 3 });
    expect(css(".a { padding: 0px var(--s2); gap: var(--s0); width: 12px; border: 1px solid var(--line); }")).toEqual({});
    expect(tsx('const a = <div className="p-[6px] gap-x-[3px]" style={{ marginTop: 4, padding: "2px 5px" }} />;')).toEqual({ "raw-spacing": 4 });
    expect(tsx('const a = <div className="p-2 gap-1 w-[6px]" style={{ gap: 0 }} />;')).toEqual({});
    expect(countScaleViolations({ path: "/src/chart/tool.ts", text: "const box = { padding: 4 };" })).toEqual({});
  });

  it("척도에 없는 Tailwind 숫자 단계를 센다", () => {
    expect(tsx('const a = "gap-1.5 p-px phone:-mt-5 space-y-2.5 px-11";')).toEqual({ "raw-spacing": 5 });
    expect(tsx('const a = "p-0 gap-0.5 m-1 px-2 py-3 mt-4 mb-6 ml-8 -mx-2 mx-auto max-w-5 top-1.5 step-5 w-1/5";')).toEqual({});
  });

  it("style 직접 대입과 grid-gap을 센다", () => {
    const script = (text: string) => countScaleViolations({ path: "/src/chart/tool.ts", text });
    expect(script('el.style.padding = "3px"; el.style.marginTop="2px"; el.style.setProperty("padding-left", "5px");')).toEqual({ "raw-spacing": 3 });
    expect(script('el.style.fontWeight = "750"; el.style.zIndex = "4"; el.style.setProperty("font-weight", "700"); el.style.setProperty("z-index", "4");')).toEqual({ "bold-weight": 2, "unnamed-z": 2 });
    expect(script('el.style.padding = "0px"; el.style.gap = "var(--s1)"; el.style.width = "3px"; if (el.style.zIndex === "4") {}')).toEqual({});
    expect(css(".a { grid-gap: 6px; grid-row-gap: 3px; grid-column-gap: var(--s1); }")).toEqual({ "raw-spacing": 2 });
  });

  it("간격에 쓰는 사용자 속성에 담은 원시 px를 센다", () => {
    expect(css(".a { --pad: 6px; padding: var(--pad); }")).toEqual({ "raw-spacing": 1 });
    expect(css(".a { --inner: 6px; --pad: var(--inner); margin: 0 var(--pad); --width: 220px; width: var(--width); }")).toEqual({ "raw-spacing": 1 });
    expect(tsx('const a = <div className="[--pad:6px] p-[var(--pad)]" style={{ "--gap": "3px", gap: "var(--gap)" }} />; el.style.setProperty("--pad", "5px");')).toEqual({ "raw-spacing": 3 });
    const files = [{ path: "/src/features/x/def.css", text: ".a { --pad: 6px; }" }, { path: "/src/features/x/use.css", text: ".b { padding: var(--pad); }" }];
    expect(measureScaleBaseline(files)).toEqual({ "/src/features/x/def.css": { "raw-spacing": 1 } });
  });

  it("측정 대상은 시험 파일과 styles의 TypeScript·tokens.css를 뺀 소스다", () => {
    expect(["/src/App.tsx", "/src/styles/ui.css", "/src/features/x/x.ts"].filter(isScaledSource)).toHaveLength(3);
    expect(["/src/App.test.tsx", "/src/styles/scaleRules.ts", "/src/styles/tokens.css", "/src/a.json"].filter(isScaledSource)).toEqual([]);
  });

  it("배경 흐림을 센다", () => {
    expect(css(".a { backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(4px); }")).toEqual({ "backdrop-filter": 2 });
    expect(css(".a { backdrop-filter: none; }")).toEqual({});
    expect(tsx('const a = "backdrop-blur-sm";')).toEqual({ "backdrop-filter": 1 });
  });

  it("700 이상 굵기를 센다", () => {
    expect(css(".a { font-weight: 700; } .b { font: bold var(--fs-s) var(--font-sans); }")).toEqual({ "bold-weight": 2 });
    expect(css(".a { font-weight: 600; font: 500 var(--fs-s)/1 var(--font-sans); }")).toEqual({});
    expect(css(".a { font-weight: 750; } .b { font-weight: 1000; }")).toEqual({ "bold-weight": 2 });
    expect(tsx('const a = <b className="font-[750]" style={{ fontWeight: 750 }} />;')).toEqual({ "bold-weight": 2 });
    expect(tsx('const a = <b className="font-bold" style={{ fontWeight: 700 }} />;')).toEqual({ "bold-weight": 2 });
  });

  it("700은 공통 시트의 페이지 제목 세 규칙에서만 통과한다", () => {
    const sheet = (text: string, path = PAGE_TITLE_SHEET) => countScaleViolations({ path, text });
    const titles = Object.keys(PAGE_TITLE_SIZES).map((selector) => `${selector} { font-weight: 700; }`).join(" ");
    expect(sheet(titles)).toEqual({});
    expect(sheet(titles, "/src/features/x/x.css")).toEqual({ "bold-weight": 3 });
    expect(sheet(`${titles} .page-section-title { font-weight: 700; } .other { font-weight: 700; }`)).toEqual({ "bold-weight": 2 });
    expect(sheet("[data-cardless] .page-stage .page-part-title { font-weight: 800; padding: 3px; }")).toEqual({ "bold-weight": 1, "raw-spacing": 1 });
  });

  it("이름 없는 겹침 순서를 센다", () => {
    expect(css(".a { z-index: 12; } .b { z-index: -1; }")).toEqual({ "unnamed-z": 2 });
    expect(css(".a { z-index: var(--z-pop); } .b { z-index: calc(var(--z-dialog) + 1); } .c { z-index: 0; } .d { z-index: auto; }")).toEqual({});
    expect(tsx('const a = <div className="z-10" style={{ zIndex: 5 }} />;')).toEqual({ "unnamed-z": 2 });
  });

  it("주석 안의 값은 세지 않는다", () => {
    expect(css("/* z-index: 3; font-weight: 700 */ .a { color: var(--text); }")).toEqual({});
  });

  it("기준과 다르면 파일·규칙·건수를 알리고 같을 때만 통과한다", () => {
    const file = { path: "/src/features/x/x.css", text: ".a { z-index: 1; } .b { z-index: 2; }" };
    expect(findScaleRegressions([file], { [file.path]: { "unnamed-z": 2 } })).toEqual([]);
    expect(findScaleRegressions([file], { [file.path]: { "unnamed-z": 1 } })).toEqual(["/src/features/x/x.css unnamed-z: 2건 > 기준 1건"]);
    expect(findScaleRegressions([file], { [file.path]: { "unnamed-z": 9 } })).toEqual([lowered(file.path, "unnamed-z", 2, 9)]);
    expect(findScaleRegressions([file], {})).toEqual(["/src/features/x/x.css unnamed-z: 2건 > 기준 0건"]);
  });

  it("기준에 있는데 실측이 0인 규칙과 파일도 실패한다", () => {
    const file = { path: "/src/features/x/x.css", text: ".a { z-index: 1; }" };
    expect(findScaleRegressions([file], { [file.path]: { "unnamed-z": 1, "bold-weight": 2 } })).toEqual([lowered(file.path, "bold-weight", 0, 2)]);
    expect(findScaleRegressions([file], { "/src/features/gone/gone.css": { "size-token": 3 } })).toEqual([
      lowered("/src/features/gone/gone.css", "size-token", 0, 3),
      "/src/features/x/x.css unnamed-z: 1건 > 기준 0건",
    ]);
    expect(findScaleRegressions([{ path: file.path, text: ".a { color: red; }" }], { [file.path]: { "unnamed-z": 1 } })).toEqual([lowered(file.path, "unnamed-z", 0, 1)]);
  });

  it("기준 파일은 화면 폴더마다, styles는 시트마다 나눈다", () => {
    expect(
      ["/src/App.tsx", "/src/chart/indicators/legendRows.ts", "/src/features/watch/Watchlist.tsx", "/src/styles/index.css", "/src/vault/vault.css"].map(scaleBaselineFileOf),
    ).toEqual([
      "/src/scale-baseline.json",
      "/src/chart/scale-baseline.json",
      "/src/features/watch/scale-baseline.json",
      "/src/styles/scale-baseline/index.json",
      "/src/vault/scale-baseline.json",
    ]);
  });

  it("각 기준 파일은 자기 영역의 항목만 생성기 서식대로 담는다", () => {
    const expected = Object.fromEntries(Object.entries(splitScaleBaseline(SCALE_BASELINE)).map(([file, baseline]) => [file, formatScaleBaseline(baseline)]));
    expect(baselineTexts).toEqual(expected);
    expect(Object.values(SCALE_BASELINE_FILES).flatMap(Object.keys)).toHaveLength(Object.keys(SCALE_BASELINE).length);
  });

  it("지금 저장소의 척도 밖 값은 기준 파일과 정확히 같다", () => {
    expect(findScaleRegressions(sources, SCALE_BASELINE)).toEqual([]);
  });
});
