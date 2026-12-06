import { describe, expect, it } from "vitest";
import { THEME_KEYS } from "../persist/theme";
import tokensCss from "./tokens.css?raw";
import { COLOR_VISIONS, contrastRatio, deltaE2000, over, parseColor, parseThemeProperties, simulateCvd, type Rgba } from "./colorMath";

const MIN_TEXT_CONTRAST = 4.5;
const MIN_SERIES_DISTANCE = 14;
const MIN_NON_TEXT_CONTRAST = 3;
const MIN_DIRECTION_DISTANCE = 20;

const MEANING_COLORS = ["--up", "--down", "--success", "--warning", "--danger"] as const;

const TEXT_TOKENS = ["--text", "--text-name", "--text-price", "--text-2", "--up", "--down", "--danger", "--warning", "--success", "--accent"] as const;

const CHIP_TEXT_PAIRS = [
  ["--on-data", "--up"],
  ["--on-data", "--down"],
  ["--on-data", "--accent"],
  ["--on-data", "--draw"],
  ["--accent-ink", "--accent"],
] as const;

const SERIES = Array.from({ length: 10 }, (_, index) => `--series-${index + 1}`);
const INDICATORS = Array.from({ length: 12 }, (_, index) => `--ind-${index + 1}`);
const SERIES_NEIGHBOURS = ["--up", "--down", "--danger", "--warning", "--success", "--accent"] as const;

for (const theme of THEME_KEYS) {
  const tokens = parseThemeProperties(tokensCss, theme);

  const token = (name: string): string => {
    const value = tokens.get(name);
    if (value === undefined) throw new Error(`${name}이 tokens.css(${theme})에 없다`);
    const alias = /^var\((--[\w-]+)\)$/.exec(value);
    return alias ? token(alias[1]!) : value;
  };

  const color = (name: string): Rgba => parseColor(token(name));

  const surfaces = {
    "--bg": color("--bg"),
    "--surface": color("--surface"),
    "--raised": color("--raised"),
    "--glass-solid": color("--glass-solid"),
    "--glass(--bg 위)": over(color("--glass"), color("--bg")),
  } as const;

  const windowAndPickedSurfaces = Object.entries(surfaces) as [string, Rgba][];
  const ratio = (foreground: string, background: Rgba): number => contrastRatio(color(foreground), background);

  describe(`[${theme}] 글자·바탕 대비`, () => {
    it("흐린 글자가 창 바탕과 고른 면 위에서 4.5:1 이상이다", () => {
      for (const [surface, background] of windowAndPickedSurfaces) {
        expect(ratio("--text-3", background), `${theme} --text-3 × ${surface}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });

    it("본문·강조·방향·상태 글자가 창 바탕, 올린 면, 고른 면, 유리 면 위에서 4.5:1 이상이다", () => {
      for (const name of TEXT_TOKENS) {
        for (const [surface, background] of windowAndPickedSurfaces) {
          expect(ratio(name, background), `${theme} ${name} × ${surface}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        }
      }
    });

    it("색 칩 위 글자가 4.5:1 이상이다", () => {
      for (const [foreground, background] of CHIP_TEXT_PAIRS) {
        expect(contrastRatio(color(foreground), color(background)), `${theme} ${foreground} × ${background}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });

    it("흐린 글자는 다크의 --overlay 위에서 4.5:1 미만이라 쌍에 넣지 않고, 모든 테마에서 --overlay와 고른 줄(--accent-soft) 위에는 --text-2를 쓴다", () => {
      const picked = over(color("--accent-soft"), color("--surface"));
      if (theme.endsWith("-dark")) expect(ratio("--text-3", color("--overlay")), `${theme} --text-3 × --overlay`).toBeLessThan(MIN_TEXT_CONTRAST);
      for (const [surface, background] of [["--overlay", color("--overlay")], ["--accent-soft(--surface 위)", picked]] as const) {
        expect(ratio("--text-2", background), `${theme} --text-2 × ${surface}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });

    it("체결 하이라이트 틴트(--hl-strong) 위 방향색·본문 글자가 4.5:1 이상이다", () => {
      const strong = token("--hl-strong");
      expect(strong).toBe(theme.endsWith("-dark") ? "16%" : "12%");
      const alpha = Number(strong.replace("%", "")) / 100;
      for (const side of ["--up", "--down"] as const) {
        const bg = over({ ...color(side), a: alpha }, surfaces["--surface"]);
        expect(ratio("--up", bg), `${theme} --up × highlight ${side}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        expect(ratio("--down", bg), `${theme} --down × highlight ${side}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        expect(ratio("--text", bg), `${theme} --text × highlight ${side}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        expect(ratio("--text-2", bg), `${theme} --text-2 × highlight ${side}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });
  });

  describe(`[${theme}] 범주색 열 --series-1~10`, () => {
    it("열 개가 모두 정의돼 있다", () => {
      for (const name of SERIES) expect(tokens.has(name), `${theme} ${name}`).toBe(true);
    });

    it("서로 ΔE00 14 이상 떨어진다", () => {
      for (const [index, first] of SERIES.entries()) {
        for (const second of SERIES.slice(index + 1)) {
          expect(deltaE2000(color(first), color(second)), `${theme} ${first} × ${second}`).toBeGreaterThanOrEqual(MIN_SERIES_DISTANCE);
        }
      }
    });

    it("--up·--down·--danger·--warning·--success·--accent와 ΔE00 14 이상 떨어진다", () => {
      for (const name of SERIES) {
        for (const neighbour of SERIES_NEIGHBOURS) {
          expect(deltaE2000(color(name), color(neighbour)), `${theme} ${name} × ${neighbour}`).toBeGreaterThanOrEqual(MIN_SERIES_DISTANCE);
        }
      }
    });

    it("창 바탕 --bg 위에서 4.5:1 이상이다", () => {
      for (const name of SERIES) expect(ratio(name, surfaces["--bg"]), `${theme} ${name}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    });
  });

  describe(`[${theme}] 지표 기본색 --ind-1~12`, () => {
    const chartBg = color("--chart-bg");

    it("열두 개가 모두 정의돼 있다", () => {
      for (const name of INDICATORS) expect(tokens.has(name), `${theme} ${name}`).toBe(true);
    });

    it("차트 바탕 --chart-bg 위에서 4.5:1 이상이다", () => {
      for (const name of INDICATORS) {
        expect(ratio(name, chartBg), `${theme} ${name} × --chart-bg`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });

    it("서로 ΔE00 14 이상 떨어진다", () => {
      for (const [index, first] of INDICATORS.entries()) {
        for (const second of INDICATORS.slice(index + 1)) {
          expect(deltaE2000(color(first), color(second)), `${theme} ${first} × ${second}`).toBeGreaterThanOrEqual(MIN_SERIES_DISTANCE);
        }
      }
    });
  });

  describe(`[${theme}] 드로잉 기본색 --draw`, () => {
    const neighbours = ["--accent", "--up", "--down", ...[..."abcdefghij"].map((letter) => `--link-${letter}`), ...INDICATORS];

    it("창 바탕 --bg 위에서 7:1 이상이다", () => {
      expect(ratio("--draw", surfaces["--bg"]), theme).toBeGreaterThanOrEqual(7);
    });

    it("강조색·방향색·연동색·지표색과 ΔE00 14 이상 떨어진다", () => {
      for (const neighbour of neighbours) {
        expect(deltaE2000(color("--draw"), color(neighbour)), `${theme} --draw × ${neighbour}`).toBeGreaterThanOrEqual(MIN_SERIES_DISTANCE);
      }
    });

    it("강조색과 같은 값이 아니다", () => {
      expect(token("--draw").toLowerCase()).not.toBe(token("--accent").toLowerCase());
    });
  });

  describe(`[${theme}] 고른 면`, () => {
    const MIN_PICKED_SURFACE_CONTRAST = 1.2;
    const hoverOnSurface = over(color("--hover"), surfaces["--surface"]);

    it("고른 면 --raised가 --surface 위에서 1.2:1 이상으로 드러난다", () => {
      expect(contrastRatio(surfaces["--raised"], surfaces["--surface"]), theme).toBeGreaterThanOrEqual(MIN_PICKED_SURFACE_CONTRAST);
    });

    it("--surface 위 --hover 면의 대비가 고른 면 --raised의 대비보다 낮아 가리킨 줄이 고른 줄보다 먼저 드러나지 않는다", () => {
      expect(contrastRatio(hoverOnSurface, surfaces["--surface"]), theme).toBeLessThan(contrastRatio(surfaces["--raised"], surfaces["--surface"]));
    });

    it("오류색 --danger가 상승색 --up과 ΔE00 14 이상 떨어진다", () => {
      expect(deltaE2000(color("--danger"), color("--up")), theme).toBeGreaterThanOrEqual(MIN_SERIES_DISTANCE);
    });
  });

  describe(`[${theme}] 고른 상태 가장자리와 방향색`, () => {
    it("고른 상태 가장자리 --sel-edge가 창 바탕 --surface 위에서 3:1 이상이다", () => {
      expect(ratio("--sel-edge", surfaces["--surface"]), theme).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST);
    });

    it("초점 고리 --accent가 창 바탕 --surface 위에서 3:1 이상이다", () => {
      expect(ratio("--accent", surfaces["--surface"]), theme).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST);
    });

    it("상승색과 하락색이 정상·적색약·녹색약·청색약 모두에서 ΔE00 20 이상 떨어진다", () => {
      for (const vision of COLOR_VISIONS) {
        expect(deltaE2000(simulateCvd(color("--up"), vision), simulateCvd(color("--down"), vision)), `${theme} ${vision}`).toBeGreaterThanOrEqual(MIN_DIRECTION_DISTANCE);
      }
    });

    it("고른 면(--accent-soft) 위 본문 글자와 방향 틴트 면 위 방향색이 4.5:1 이상이다", () => {
      const picked = over(color("--accent-soft"), surfaces["--surface"]);
      expect(ratio("--text", picked), `${theme} --text × --accent-soft`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      expect(ratio("--text-2", picked), `${theme} --text-2 × --accent-soft`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      for (const [side, tint] of [["--up", "--up-soft"], ["--down", "--down-soft"]] as const) {
        expect(ratio(side, over(color(tint), surfaces["--surface"])), `${theme} ${side} × ${tint}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });

    it("보합색 --flat이 창 바탕 --surface 위에서 4.5:1 이상이다", () => {
      expect(ratio("--flat", surfaces["--surface"]), theme).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    });

    it("강조색 --accent가 상승·하락·성공·경고·위험색과 네 가지 색각 모두에서 ΔE00 14 이상 떨어진다", () => {
      for (const vision of COLOR_VISIONS) {
        for (const meaning of MEANING_COLORS) {
          expect(deltaE2000(simulateCvd(color("--accent"), vision), simulateCvd(color(meaning), vision)), `${theme} ${vision} --accent × ${meaning}`).toBeGreaterThanOrEqual(MIN_SERIES_DISTANCE);
        }
      }
    });

    it("강조색 --accent가 본문색 --text와 같은 잉크색이다", () => {
      expect(token("--accent").toLowerCase(), theme).toBe(token("--text").toLowerCase());
    });
  });

  describe(`[${theme}] 날짜 구분선 --day-separator`, () => {
    const chartBg = color("--chart-bg");
    const daySeparator = over(color("--day-separator"), chartBg);
    const grid = over(color("--grid"), chartBg);
    const daySeparatorContrast = contrastRatio(daySeparator, chartBg);

    it("세로 격자 --grid보다 또렷해 날짜 경계를 구분할 수 있다", () => {
      expect(daySeparatorContrast, theme).toBeGreaterThan(contrastRatio(grid, chartBg));
    });

    if (theme.endsWith("-dark")) {
      it("다크모드에서 캔들을 방해하지 않는 은은한 대비(1.3:1~1.8:1)를 유지한다", () => {
        expect(daySeparatorContrast, theme).toBeGreaterThanOrEqual(1.3);
        expect(daySeparatorContrast, theme).toBeLessThanOrEqual(1.8);
        expect(daySeparatorContrast, theme).toBeLessThan(contrastRatio(color("--text-3"), chartBg));
      });
    } else {
      it("라이트모드에서 4.5:1 이상 가독성을 유지한다", () => {
        expect(daySeparatorContrast, theme).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      });
    }
  });
}

describe("공통 치수 토큰", () => {
  const rootTokens = parseThemeProperties(tokensCss, "editorial-dark");
  const token = (name: string): string => {
    const value = rootTokens.get(name);
    if (value === undefined) throw new Error(`${name}이 tokens.css에 없다`);
    return value;
  };

  it("일곱 단계 목록 밀도의 --row-h·--row-h-sm·--tape-row-h와 목록 글자·창 머리 토큰이 규격과 일치한다", () => {
    expect(token("--row-h")).toBe("32px");
    expect(token("--row-h-sm")).toBe("24px");
    expect(token("--tape-row-h")).toBe("24px");
    expect(token("--row-ctl-h")).toBe("min(var(--ctl-xs), calc(var(--row-h) - var(--size-2)))");
    expect(token("--fs-row")).toBe("var(--fs-row-3)");
    expect(token("--fs-row-sub")).toBe("var(--fs-row-sub-3)");
    expect(token("--fs-row-note")).toBe("var(--fs-xs)");
    expect(rootTokens.has("--list-fs")).toBe(false);
    expect(token("--win-head-h")).toBe("32px");
    expect(token("--win-colhead-h")).toBe("24px");
    expect(tokensCss).toMatch(/\[data-density="micro"\]\s*\{[^}]*--row-h:\s*20px[^}]*--row-h-sm:\s*16px[^}]*--tape-row-h:\s*16px[^}]*--fs-row:\s*var\(--fs-row-1\)[^}]*--fs-row-sub:\s*var\(--fs-row-sub-1\)/);
    expect(tokensCss).toMatch(/\[data-density="ultra"\]\s*\{[^}]*--row-h:\s*24px[^}]*--row-h-sm:\s*18px[^}]*--tape-row-h:\s*18px[^}]*--fs-row:\s*var\(--fs-row-2\)[^}]*--fs-row-sub:\s*var\(--fs-row-sub-2\)/);
    expect(tokensCss).toMatch(/\[data-density="compact"\]\s*\{[^}]*--row-h:\s*28px[^}]*--row-h-sm:\s*21px[^}]*--tape-row-h:\s*21px[^}]*--fs-row:\s*var\(--fs-row-3\)[^}]*--fs-row-sub:\s*var\(--fs-row-sub-3\)/);
    expect(tokensCss).toMatch(/\[data-density="normal"\]\s*\{[^}]*--row-h:\s*32px[^}]*--row-h-sm:\s*24px[^}]*--tape-row-h:\s*24px[^}]*--fs-row:\s*var\(--fs-row-4\)[^}]*--fs-row-sub:\s*var\(--fs-row-sub-4\)/);
    expect(tokensCss).toMatch(/\[data-density="spacious"\]\s*\{[^}]*--row-h:\s*36px[^}]*--row-h-sm:\s*28px[^}]*--tape-row-h:\s*28px[^}]*--fs-row:\s*var\(--fs-row-5\)[^}]*--fs-row-sub:\s*var\(--fs-row-sub-5\)/);
    expect(tokensCss).toMatch(/\[data-density="relaxed"\]\s*\{[^}]*--row-h:\s*40px[^}]*--row-h-sm:\s*30px[^}]*--tape-row-h:\s*30px[^}]*--fs-row:\s*var\(--fs-row-6\)[^}]*--fs-row-sub:\s*var\(--fs-row-sub-6\)/);
    expect(tokensCss).toMatch(/\[data-density="max"\]\s*\{[^}]*--row-h:\s*44px[^}]*--row-h-sm:\s*32px[^}]*--tape-row-h:\s*32px[^}]*--fs-row:\s*var\(--fs-row-7\)[^}]*--fs-row-sub:\s*var\(--fs-row-sub-7\)/);
  });

  it("스위스 에디토리얼 모서리와 간격·조작부 높이가 규격과 일치한다", () => {
    expect(["--r-s", "--r-m", "--r-l", "--r-pill"].map(token)).toEqual(["2px", "2px", "0px", "2px"]);
    expect(["--s1", "--s2", "--island-gap"].map(token)).toEqual(["2px", "4px", "6px"]);
    expect(["--ctl-xs", "--ctl-s", "--ctl-m", "--ctl-l"].map(token)).toEqual(["22px", "26px", "30px", "36px"]);
  });

  it("4묶음 조작 밀도 토큰이 단조 증가·하한·보통 상한·폰 셸 가드를 만족한다", () => {
    const resolvePx = (value: string, props: ReadonlyMap<string, string>): number => {
      const px = /^([\d.]+)px$/.exec(value);
      if (px) return Number(px[1]);
      const ref = /^var\((--[\w-]+)\)$/.exec(value);
      if (!ref) throw new Error(`px로 풀 수 없다: ${value}`);
      const next = props.get(ref[1]!);
      if (next === undefined) throw new Error(`${ref[1]}이 없다`);
      return resolvePx(next, props);
    };
    const topLevelCss = tokensCss.replace(/@media[\s\S]*$/m, "");
    const readDensity = (density: string): Map<string, string> => {
      const merged = new Map(rootTokens);
      for (const match of topLevelCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selectors = match[1]!.split(",").map((part) => part.trim());
        if (!selectors.includes(`[data-density="${density}"]`)) continue;
        for (const decl of match[2]!.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) {
          merged.set(decl[1]!, decl[2]!.trim());
        }
      }
      return merged;
    };
    const names = ["--ctrl-xs", "--ctrl-s", "--ctrl-m", "--ctrl-l", "--ctrl-row", "--ctrl-fs-sub", "--ctrl-fs-s", "--ctrl-fs-b", "--ctrl-fs-m", "--ctrl-gap-s", "--ctrl-gap", "--ctrl-pad-x", "--ctrl-pad", "--ctrl-dlg-pad", "--ctrl-pop-w-sm"] as const;
    const readRow = (density: string) => {
      const props = readDensity(density);
      return Object.fromEntries(names.map((name) => [name, resolvePx(props.get(name)!, props)])) as Record<(typeof names)[number], number>;
    };
    const micro = readRow("micro");
    const ultra = readRow("ultra");
    const compact = readRow("compact");
    const normal = readRow("normal");
    expect([micro["--ctrl-row"], ultra["--ctrl-row"], compact["--ctrl-row"], normal["--ctrl-row"]]).toEqual([24, 28, 32, 38]);
    expect([micro["--ctrl-m"], ultra["--ctrl-m"], compact["--ctrl-m"], normal["--ctrl-m"]]).toEqual([26, 28, 30, 34]);
    expect([micro["--ctrl-l"], ultra["--ctrl-l"], compact["--ctrl-l"], normal["--ctrl-l"]]).toEqual([28, 32, 36, 40]);
    expect([micro["--ctrl-pop-w-sm"], ultra["--ctrl-pop-w-sm"], compact["--ctrl-pop-w-sm"], normal["--ctrl-pop-w-sm"]]).toEqual([220, 220, 220, 260]);
    for (const capped of ["spacious", "relaxed", "max"] as const) {
      expect(readRow(capped), capped).toEqual(normal);
    }
    for (const tier of [micro, ultra, compact, normal]) {
      for (const target of ["--ctrl-xs", "--ctrl-s", "--ctrl-m", "--ctrl-l", "--ctrl-row"] as const) {
        expect(tier[target], target).toBeGreaterThanOrEqual(24);
      }
      for (const font of ["--ctrl-fs-sub", "--ctrl-fs-s", "--ctrl-fs-b", "--ctrl-fs-m"] as const) {
        expect(tier[font], font).toBeGreaterThanOrEqual(11);
      }
    }
    for (const name of names) {
      expect(micro[name], name).toBeLessThanOrEqual(ultra[name]);
      expect(ultra[name], name).toBeLessThanOrEqual(compact[name]);
      expect(compact[name], name).toBeLessThanOrEqual(normal[name]);
    }
    expect(tokensCss).toMatch(/@media \(width < 48rem\), \(\(height < 30rem\) and \(pointer: coarse\)\)\s*\{[\s\S]*:root,\s*\[data-density\]\s*\{[^}]*--ctrl-xs:\s*22px[^}]*--ctrl-s:\s*26px[^}]*--ctrl-m:\s*30px[^}]*--ctrl-l:\s*36px[^}]*--ctrl-row:\s*32px[^}]*--ctrl-pop-w-sm:\s*var\(--size-220\)/);
  });

  it("소프트 카드 다크·화이트 조형과 잉크 강조 토큰이 규격과 일치한다", () => {
    const bentoDark = parseThemeProperties(tokensCss, "bento-dark");
    expect(["--bg", "--chart-bg", "--surface", "--r-s", "--r-m", "--r-l", "--r-pill", "--island-gap", "--accent"].map((name) => bentoDark.get(name))).toEqual(["#06080B", "#0B0E14", "#0F1319", "8px", "12px", "16px", "999px", "10px", "#EFF3F8"]);
    const bentoLight = parseThemeProperties(tokensCss, "bento-light");
    expect(["--bg", "--surface", "--chart-bg", "--r-l", "--r-pill", "--island-gap", "--accent"].map((name) => bentoLight.get(name))).toEqual(["#F2F4F6", "#FFFFFF", "#FFFFFF", "16px", "999px", "10px", "#191F28"]);
  });

  it("잉크 원장 라이트는 종이 바탕 위에 더 밝은 창을 둔다", () => {
    const light = parseThemeProperties(tokensCss, "editorial-light");
    expect(["--bg", "--surface", "--chart-bg"].map((name) => light.get(name))).toEqual(["#F3F1EC", "#FAF9F6", "#FAF9F6"]);
  });

  it("옛 스타일 블록(카본·글래스·포레스트)이 tokens.css에 남아 있지 않다", () => {
    for (const retired of ["carbon", "glass", "forest"]) expect(tokensCss).not.toContain(`[data-style="${retired}"]`);
  });
});
