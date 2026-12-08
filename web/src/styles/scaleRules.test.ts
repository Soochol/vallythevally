import { describe, expect, it } from "vitest";
import { SCALE_BASELINE } from "./scaleBaseline";
import { countScaleViolations, findScaleRegressions } from "./scaleRules";

const rawSources = import.meta.glob<string>(["/src/**/*.{css,ts,tsx}", "!/src/**/*.test.{ts,tsx}", "!/src/styles/*.ts", "!/src/styles/tokens.css"], { query: "?raw", import: "default", eager: true });
const sources = Object.entries(rawSources).map(([path, text]) => ({ path, text }));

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

  it("배경 흐림을 센다", () => {
    expect(css(".a { backdrop-filter: var(--glass-blur); -webkit-backdrop-filter: blur(4px); }")).toEqual({ "backdrop-filter": 2 });
    expect(css(".a { backdrop-filter: none; }")).toEqual({});
    expect(tsx('const a = "backdrop-blur-sm";')).toEqual({ "backdrop-filter": 1 });
  });

  it("700 이상 굵기를 센다", () => {
    expect(css(".a { font-weight: 700; } .b { font: bold var(--fs-s) var(--font-sans); }")).toEqual({ "bold-weight": 2 });
    expect(css(".a { font-weight: 600; font: 500 var(--fs-s)/1 var(--font-sans); }")).toEqual({});
    expect(tsx('const a = <b className="font-bold" style={{ fontWeight: 700 }} />;')).toEqual({ "bold-weight": 2 });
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
    expect(findScaleRegressions([file], { [file.path]: { "unnamed-z": 9 } })).toEqual(["/src/features/x/x.css unnamed-z: 2건 < 기준 9건, 기준을 낮추세요"]);
    expect(findScaleRegressions([file], {})).toEqual(["/src/features/x/x.css unnamed-z: 2건 > 기준 0건"]);
  });

  it("기준에 있는데 실측이 0인 규칙과 파일도 실패한다", () => {
    const file = { path: "/src/features/x/x.css", text: ".a { z-index: 1; }" };
    expect(findScaleRegressions([file], { [file.path]: { "unnamed-z": 1, "bold-weight": 2 } })).toEqual(["/src/features/x/x.css bold-weight: 0건 < 기준 2건, 기준을 낮추세요"]);
    expect(findScaleRegressions([file], { "/src/features/gone/gone.css": { "size-token": 3 } })).toEqual([
      "/src/features/gone/gone.css size-token: 0건 < 기준 3건, 기준을 낮추세요",
      "/src/features/x/x.css unnamed-z: 1건 > 기준 0건",
    ]);
    expect(findScaleRegressions([{ path: file.path, text: ".a { color: red; }" }], { [file.path]: { "unnamed-z": 1 } })).toEqual(["/src/features/x/x.css unnamed-z: 0건 < 기준 1건, 기준을 낮추세요"]);
  });

  it("지금 저장소의 척도 밖 값은 기준 파일과 정확히 같다", () => {
    expect(findScaleRegressions(sources, SCALE_BASELINE)).toEqual([]);
  });
});
