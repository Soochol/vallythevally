import { describe, expect, it } from "vitest";
import { PALETTE_GRAYS, PALETTE_HEX, PALETTE_HUES as THEME_PALETTE_HUES, PALETTE_TOKENS, PALETTE_TONES } from "../lib/colors";
import { DENSITY_SCALE } from "../persist/density";
import { THEME_KEYS, themeFromKey } from "../persist/theme";
import { CONTROL_DENSITY_TOKENS, parseControlDensityTable } from "./styleRules";
import tokensCss from "./tokens.css?raw";
import { COLOR_VISIONS, contrastRatio, deltaE2000, hueDistance, over, parseColor, parseThemeProperties, simulateCvd, toOklch, type Rgba } from "./colorMath";

const MIN_TEXT_CONTRAST = 4.5;
const MIN_SERIES_DISTANCE = 12;
const MIN_INDICATOR_DISTANCE = 11;
const MIN_INVESTOR_DISTANCE = 12;
const MIN_INVESTOR_DARK_CVD_PROGRAM_DISTANCE = 10;
const MIN_SEPARATION_DISTANCE = 14;
const MIN_NON_TEXT_CONTRAST = 3;
const MIN_INVESTOR_LIGHT_ACCENT_CONTRAST = 1.9;
const MIN_DIRECTION_DISTANCE = 20;
const PALETTE_HUES = [45, 77, 109, 141, 173, 205, 290, 326] as const;
const MAX_PALETTE_CHROMA = 0.12;
const COOL_GRAY_HUE = 257;

const MEANING_COLORS = ["--up", "--down", "--success", "--warning", "--danger"] as const;

const TEXT_TOKENS = ["--text", "--text-2", "--danger", "--warning", "--success", "--accent"] as const;

const DIRECTION_TOKENS = ["--up", "--down"] as const;

const CANDLE_COLORED_DIRECTION_THEMES: readonly string[] = ["editorial-light"];

const CHIP_TEXT_PAIRS = [
  ["--on-data", "--accent"],
  ["--on-data", "--draw"],
  ["--accent-ink", "--accent"],
] as const;

const SERIES = Array.from({ length: 10 }, (_, index) => `--series-${index + 1}`);
const INDICATORS = Array.from({ length: 24 }, (_, index) => `--ind-${index + 1}`);
const BASE_INDICATORS = INDICATORS.slice(0, 16);
const COMPARE_LINES = ["--cmp-1", "--cmp-2", "--cmp-3"] as const;
const LINK_COLORS = [..."abcdefghij"].map((letter) => `--link-${letter}`);
const PRIMARY_INVESTOR_LINES = ["--inv-foreign", "--inv-institution", "--inv-individual"] as const;
const INVESTOR_LINES = [...PRIMARY_INVESTOR_LINES, "--inv-program"] as const;
const INVESTOR_HEX = [
  ["--inv-foreign", "#EC9C79"],
  ["--inv-institution", "#8F79DD"],
  ["--inv-individual", "#61BDD4"],
] as const;
const INVESTOR_HUES = [
  ["--inv-foreign", 44],
  ["--inv-institution", 292],
  ["--inv-individual", 216],
] as const;
const SERIES_NEIGHBOURS = ["--up", "--down", "--accent"] as const;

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
    "--overlay": color("--overlay"),
  } as const;

  const windowAndPickedSurfaces = Object.entries(surfaces) as [string, Rgba][];
  const ratio = (foreground: string, background: Rgba): number => contrastRatio(color(foreground), background);
  const directionText: readonly string[] = CANDLE_COLORED_DIRECTION_THEMES.includes(theme) ? [] : DIRECTION_TOKENS;

  describe(`[${theme}] 글자·바탕 대비`, () => {
    it("흐린 글자가 창 바탕과 고른 면 위에서 4.5:1 이상이다", () => {
      for (const [surface, background] of windowAndPickedSurfaces) {
        expect(ratio("--text-3", background), `${theme} --text-3 × ${surface}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });

    it("본문·강조·방향·상태 글자가 창 바탕, 올린 면, 고른 면, 뜨는 면 위에서 4.5:1 이상이다", () => {
      for (const name of [...TEXT_TOKENS, ...directionText]) {
        for (const [surface, background] of windowAndPickedSurfaces) {
          expect(ratio(name, background), `${theme} ${name} × ${surface}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        }
      }
    });

    it("색 칩 위 글자가 4.5:1 이상이다", () => {
      for (const [foreground, background] of [...CHIP_TEXT_PAIRS, ...directionText.map((name) => ["--on-data", name] as const)]) {
        expect(contrastRatio(color(foreground), color(background)), `${theme} ${foreground} × ${background}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });

    it("뜨는 면(--overlay)과 고른 줄(--accent-soft) 위에서 본문 보조 글자가 4.5:1 이상이다", () => {
      const picked = over(color("--accent-soft"), color("--surface"));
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
        for (const name of directionText) {
          expect(ratio(name, bg), `${theme} ${name} × highlight ${side}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        }
        expect(ratio("--text", bg), `${theme} --text × highlight ${side}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        expect(ratio("--text-2", bg), `${theme} --text-2 × highlight ${side}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });
  });

  describe(`[${theme}] 등락색과 캔들색`, () => {
    it("등락색이 캔들색과 같다", () => {
      expect(token("--up"), theme).toBe(token("--candle-up"));
      expect(token("--down"), theme).toBe(token("--candle-down"));
    });

    it("등락색이 창 바탕, 창 면, 뜨는 면 위에서 3:1 이상이다", () => {
      for (const name of DIRECTION_TOKENS) {
        for (const surface of ["--bg", "--surface", "--overlay"] as const) {
          expect(ratio(name, surfaces[surface]), `${theme} ${name} × ${surface}`).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST);
        }
      }
    });
  });

  describe(`[${theme}] 범주색 열 --series-1~10`, () => {
    it("열 개가 모두 정의돼 있다", () => {
      for (const name of SERIES) expect(tokens.has(name), `${theme} ${name}`).toBe(true);
    });

    it("서로 ΔE00 12 이상 떨어진다", () => {
      for (const [index, first] of SERIES.entries()) {
        for (const second of SERIES.slice(index + 1)) {
          expect(deltaE2000(color(first), color(second)), `${theme} ${first} × ${second}`).toBeGreaterThanOrEqual(MIN_SERIES_DISTANCE);
        }
      }
    });

    it("--up·--down·--accent와 ΔE00 14 이상 떨어진다", () => {
      for (const name of SERIES) {
        for (const neighbour of SERIES_NEIGHBOURS) {
          expect(deltaE2000(color(name), color(neighbour)), `${theme} ${name} × ${neighbour}`).toBeGreaterThanOrEqual(MIN_SEPARATION_DISTANCE);
        }
      }
    });

    it("창 바탕 --bg 위에서 4.5:1 이상이다", () => {
      for (const name of SERIES) expect(ratio(name, surfaces["--bg"]), `${theme} ${name}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    });
  });

  describe(`[${theme}] 투자자 선 색 --inv-*`, () => {
    const isDark = themeFromKey(theme).mode === "dark";

    it("다크와 라이트에서 외국인·기관·개인 선 색이 고정 hex와 같다", () => {
      for (const [name, hex] of INVESTOR_HEX) {
        expect(token(name).toUpperCase(), `${theme} ${name}`).toBe(hex);
      }
    });

    it("창 면과 그래프 바탕 위에서 정한 대비 기준을 지킨다", () => {
      const minContrast = (name: (typeof INVESTOR_LINES)[number]): number => {
        if (isDark) return MIN_NON_TEXT_CONTRAST;
        if (name === "--inv-program") return MIN_TEXT_CONTRAST;
        if (name === "--inv-institution") return MIN_NON_TEXT_CONTRAST;
        return MIN_INVESTOR_LIGHT_ACCENT_CONTRAST;
      };
      for (const name of INVESTOR_LINES) {
        const floor = minContrast(name);
        for (const surface of ["--bg", "--surface"] as const) {
          expect(ratio(name, surfaces[surface]), `${theme} ${name} × ${surface}`).toBeGreaterThanOrEqual(floor);
        }
      }
    });

    it("주요 세 주체는 네 가지 색각에서 ΔE00 12 이상, 프로그램 포함 시 정상·라이트 12 이상·다크 색약 10 이상 떨어진다", () => {
      for (const vision of COLOR_VISIONS) {
        for (const [index, first] of INVESTOR_LINES.entries()) {
          for (const second of INVESTOR_LINES.slice(index + 1)) {
            const includesProgram = first === "--inv-program" || second === "--inv-program";
            const minDistance = isDark && vision !== "normal" && includesProgram
              ? MIN_INVESTOR_DARK_CVD_PROGRAM_DISTANCE
              : MIN_INVESTOR_DISTANCE;
            expect(
              deltaE2000(simulateCvd(color(first), vision), simulateCvd(color(second), vision)),
              `${theme} ${vision} ${first} × ${second}`,
            ).toBeGreaterThanOrEqual(minDistance);
          }
        }
      }
    });

    it("외국인·기관·개인은 상승색 --up과 하락색 --down 모두와 ΔE00 14 이상 떨어진다", () => {
      for (const name of PRIMARY_INVESTOR_LINES) {
        for (const direction of DIRECTION_TOKENS) {
          expect(deltaE2000(color(name), color(direction)), `${theme} ${name} × ${direction}`).toBeGreaterThanOrEqual(MIN_SEPARATION_DISTANCE);
        }
      }
    });

    it("외국인(44°)·기관(292°)·개인(216°)이 목표 색조(±1°) 안에 있다", () => {
      for (const [name, targetHue] of INVESTOR_HUES) {
        expect(hueDistance(toOklch(color(name)).h, targetHue), `${theme} ${name}`).toBeLessThanOrEqual(1);
      }
    });
  });

  describe(`[${theme}] 지표 기본색 --ind-1~24`, () => {
    const chartBg = color("--chart-bg");

    it("스물네 개가 모두 정의돼 있고 --ind-17~24는 --ind-1~8과 같다", () => {
      for (const name of INDICATORS) expect(tokens.has(name), `${theme} ${name}`).toBe(true);
      for (let i = 0; i < 8; i++) {
        expect(token(`--ind-${i + 17}`).toLowerCase(), `${theme} --ind-${i + 17}`).toBe(token(`--ind-${i + 1}`).toLowerCase());
      }
    });

    it("차트 바탕 --chart-bg 위에서 4.5:1 이상이다", () => {
      for (const name of INDICATORS) {
        expect(ratio(name, chartBg), `${theme} ${name} × --chart-bg`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });

    it("기본 16색이 8개 OKLCH 색조(±1°)와 채도 0.12 이하를 지키고 등락색과 ΔE00 14 이상 떨어진다", () => {
      for (const [index, name] of BASE_INDICATORS.entries()) {
        const oklch = toOklch(color(name));
        expect(hueDistance(oklch.h, PALETTE_HUES[index % PALETTE_HUES.length]!), `${theme} ${name} hue`).toBeLessThanOrEqual(1);
        expect(oklch.c, `${theme} ${name} chroma`).toBeLessThanOrEqual(MAX_PALETTE_CHROMA);
        for (const neighbour of DIRECTION_TOKENS) {
          expect(deltaE2000(color(name), color(neighbour)), `${theme} ${name} × ${neighbour}`).toBeGreaterThanOrEqual(MIN_SEPARATION_DISTANCE);
        }
      }
    });

    it("기본 16색이 서로 ΔE00 11 이상 떨어진다", () => {
      for (const [index, first] of BASE_INDICATORS.entries()) {
        for (const second of BASE_INDICATORS.slice(index + 1)) {
          expect(deltaE2000(color(first), color(second)), `${theme} ${first} × ${second}`).toBeGreaterThanOrEqual(MIN_INDICATOR_DISTANCE);
        }
      }
    });

    it("모든 그래프 색상(--series·--ind·--cmp·--link)이 기본 16색 중 하나다", () => {
      const palette = new Set(BASE_INDICATORS.map((name) => token(name).toLowerCase()));
      for (const name of [...SERIES, ...INDICATORS, ...COMPARE_LINES, ...LINK_COLORS]) {
        expect(palette.has(token(name).toLowerCase()), `${theme} ${name}`).toBe(true);
      }
    });
  });

  describe(`[${theme}] 타일 색조와 차가운 회색`, () => {
    it("타일 색은 캔들 색조에서 2° 안에 있다", () => {
      expect(hueDistance(toOklch(color("--tile-up")).h, toOklch(color("--candle-up")).h), `${theme} --tile-up`).toBeLessThanOrEqual(2);
      expect(hueDistance(toOklch(color("--tile-down")).h, toOklch(color("--candle-down")).h), `${theme} --tile-down`).toBeLessThanOrEqual(2);
    });

    it("가장 진한 타일 위에서 타일 글자가 4.5:1 이상이다", () => {
      const strongest = 0.82;
      for (const side of ["up", "down"] as const) {
        const tile = over({ ...color(`--tile-${side}`), a: strongest }, color("--page-bg"));
        expect(contrastRatio(color(`--tile-ink-${side}`), tile), `${theme} --tile-ink-${side}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });

    it("십자선·데이터 위 글자·격자·날짜 구분선은 OKLCH 257°에서 5° 안에 있다", () => {
      for (const name of ["--crosshair", "--on-data", "--grid", "--grid-h", "--day-sep"] as const) {
        expect(hueDistance(toOklch(color(name)).h, COOL_GRAY_HUE), `${theme} ${name}`).toBeLessThanOrEqual(5);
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
        expect(deltaE2000(color("--draw"), color(neighbour)), `${theme} --draw × ${neighbour}`).toBeGreaterThanOrEqual(MIN_SEPARATION_DISTANCE);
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
      expect(deltaE2000(color("--danger"), color("--up")), theme).toBeGreaterThanOrEqual(MIN_SEPARATION_DISTANCE);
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

    it("캔들색이 차트 바탕 --chart-bg 위에서 3:1 이상이고 양봉과 음봉이 네 가지 색각 모두에서 ΔE00 20 이상 떨어진다", () => {
      for (const name of ["--candle-up", "--candle-down"] as const) {
        expect(ratio(name, color("--chart-bg")), `${theme} ${name}`).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST);
      }
      for (const vision of COLOR_VISIONS) {
        expect(deltaE2000(simulateCvd(color("--candle-up"), vision), simulateCvd(color("--candle-down"), vision)), `${theme} ${vision}`).toBeGreaterThanOrEqual(MIN_DIRECTION_DISTANCE);
      }
    });

    it("캔들 거래량색은 캔들색과 색조가 같고 투명도만 낮다", () => {
      for (const side of ["up", "down"] as const) {
        const candle = color(`--candle-${side}`);
        const volume = color(`--candle-${side}-vol`);
        expect({ ...volume, a: 1 }, `${theme} ${side}`).toEqual(candle);
        expect(volume.a, `${theme} ${side}`).toBeLessThan(1);
      }
    });

    it("흐린 캔들·거래량 토큰은 차트 바탕과 30%·14%로 섞은 불투명 단색이다", () => {
      const chartBg = color("--chart-bg");
      const mix = (fg: Rgba, ratio: number): Rgba => ({
        r: Math.round(fg.r * ratio + chartBg.r * (1 - ratio)),
        g: Math.round(fg.g * ratio + chartBg.g * (1 - ratio)),
        b: Math.round(fg.b * ratio + chartBg.b * (1 - ratio)),
        a: 1,
      });
      for (const side of ["up", "down"] as const) {
        const candle = color(`--candle-${side}`);
        const dimCandle = color(`--candle-${side}-dim`);
        const dimVol = color(`--candle-${side}-vol-dim`);
        expect(dimCandle.a, `${theme} --candle-${side}-dim`).toBe(1);
        expect(dimVol.a, `${theme} --candle-${side}-vol-dim`).toBe(1);
        expect(dimCandle, `${theme} --candle-${side}-dim`).toEqual(mix(candle, 0.3));
        expect(dimVol, `${theme} --candle-${side}-vol-dim`).toEqual(mix(candle, 0.14));
      }
    });

    it("고른 면(--accent-soft) 위 본문 글자와 방향 틴트 면 위 방향색이 4.5:1 이상이다", () => {
      const picked = over(color("--accent-soft"), surfaces["--surface"]);
      expect(ratio("--text", picked), `${theme} --text × --accent-soft`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      expect(ratio("--text-2", picked), `${theme} --text-2 × --accent-soft`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      for (const tint of ["--up-soft", "--down-soft"] as const) {
        for (const name of [...directionText, "--text", "--warning"]) {
          expect(ratio(name, over(color(tint), surfaces["--surface"])), `${theme} ${name} × ${tint}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        }
      }
    });

    it("강조색 --accent가 상승·하락·성공·경고·위험색과 네 가지 색각 모두에서 ΔE00 14 이상 떨어진다", () => {
      for (const vision of COLOR_VISIONS) {
        for (const meaning of MEANING_COLORS) {
          expect(deltaE2000(simulateCvd(color("--accent"), vision), simulateCvd(color(meaning), vision)), `${theme} ${vision} --accent × ${meaning}`).toBeGreaterThanOrEqual(MIN_SEPARATION_DISTANCE);
        }
      }
    });

    it("강조색 --accent가 본문색 --text와 같은 잉크색이다", () => {
      expect(token("--accent").toLowerCase(), theme).toBe(token("--text").toLowerCase());
    });
  });

  describe(`[${theme}] 패널 구분선 --pane-line`, () => {
    const chartBg = color("--chart-bg");

    it("pane 구분선 --pane-line 불투명도가 다크 16%, 화이트 20%다", () => {
      expect(color("--pane-line").a, theme).toBeCloseTo(theme.endsWith("-dark") ? 0.16 : 0.2, 5);
    });

    it("pane 구분선 --pane-line이 가로 격자 --grid-h보다 또렷하다", () => {
      expect(contrastRatio(over(color("--pane-line"), chartBg), chartBg), theme).toBeGreaterThan(
        contrastRatio(over(color("--grid-h"), chartBg), chartBg),
      );
    });
  });

  describe(`[${theme}] 날짜 구분선 --day-sep`, () => {
    const chartBg = color("--chart-bg");
    const lift = (name: string) => contrastRatio(over(color(name), chartBg), chartBg);

    it("세로 격자 --grid보다 또렷하고 패널 구분선 --pane-line보다 옅다", () => {
      expect(lift("--day-sep"), theme).toBeGreaterThan(lift("--grid"));
      expect(lift("--day-sep"), theme).toBeLessThan(lift("--pane-line"));
    });
  });

  describe(`[${theme}] 공용 테마 색상표 4×10 --pal-*`, () => {
    const mode = themeFromKey(theme).mode;
    const chartBg = color("--chart-bg");

    it("40개 토큰이 모두 정의돼 있고 PALETTE_HEX와 정확히 일치한다", () => {
      for (const palToken of PALETTE_TOKENS) {
        const cssName = `--${palToken}`;
        expect(tokens.has(cssName), `${theme} ${cssName}`).toBe(true);
        expect(token(cssName).toUpperCase(), `${theme} ${cssName}`).toBe(PALETTE_HEX[mode][palToken]);
      }
    });

    it("유채색 30개는 --chart-bg 위에서 대비비 3.5:1 이상이다", () => {
      for (const tone of PALETTE_TONES) {
        for (const hue of THEME_PALETTE_HUES) {
          const cssName = `--pal-${hue}-${tone}`;
          expect(ratio(cssName, chartBg), `${theme} ${cssName} × --chart-bg`).toBeGreaterThanOrEqual(3.5);
        }
      }
    });

    it("무채색 --pal-gray-1~10은 --chart-bg 대비비가 엄격히 단조 감소한다", () => {
      for (let i = 0; i < PALETTE_GRAYS.length - 1; i++) {
        const current = `--pal-gray-${PALETTE_GRAYS[i]!}`;
        const next = `--pal-gray-${PALETTE_GRAYS[i + 1]!}`;
        expect(ratio(current, chartBg), `${theme} ${current} > ${next}`).toBeGreaterThan(ratio(next, chartBg));
      }
    });
  });

  describe(`[${theme}] 레벨 구간색 --lv-1~5`, () => {
    const levelTokens = ["--lv-1", "--lv-2", "--lv-3", "--lv-4", "--lv-5"] as const;

    it("5개 구간색과 배지 글자색이 모두 정의돼 있고 등락색(--up·--down)과 다르다", () => {
      const up = token("--up").toLowerCase();
      const down = token("--down").toLowerCase();
      expect(tokens.has("--lv-ink"), `${theme} --lv-ink`).toBe(true);
      expect(tokens.has("--lv-5-ink"), `${theme} --lv-5-ink`).toBe(true);
      for (const name of levelTokens) {
        expect(tokens.has(name), `${theme} ${name}`).toBe(true);
        const value = token(name).toLowerCase();
        expect(value, `${theme} ${name} !== --up`).not.toBe(up);
        expect(value, `${theme} ${name} !== --down`).not.toBe(down);
      }
    });

    it("배지 글자색(--lv-ink, 5구간은 --lv-5-ink)과 구간색 대비가 4.5:1 이상이다", () => {
      for (const name of levelTokens) {
        const ink = name === "--lv-5" ? "--lv-5-ink" : "--lv-ink";
        expect(contrastRatio(color(ink), color(name)), `${theme} ${ink} × ${name}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });
  });
}

describe("공통 치수 토큰", () => {
  const rootTokens = parseThemeProperties(tokensCss, "editorial-dark");
  const token = (name: string): string => {
    const value = rootTokens.get(name);
    if (value === undefined) throw new Error(`${name}이 tokens.css에 없다`);
    return value;
  };

  it("여섯 단계 목록 밀도의 --row-h·--row-h-sm·--tape-row-h와 목록 글자·창 머리 토큰이 규격과 일치한다", () => {
    expect(token("--row-h")).toBe("26px");
    expect(token("--row-h-sm")).toBe("21px");
    expect(token("--tape-row-h")).toBe("21px");
    expect(token("--row-ctl-h")).toBe("min(var(--ctl-s), calc(var(--row-h) - var(--size-2)))");
    expect(token("--fs-row")).toBe("var(--fs-row-4)");
    expect(token("--fs-row-sub")).toBe("var(--fs-row-sub-4)");
    expect(token("--fs-row-note")).toBe("var(--fs-xs)");
    expect(rootTokens.has("--list-fs")).toBe(false);
    expect(token("--win-head-h")).toBe("var(--ctl-m)");
    expect(token("--win-colhead-h")).toBe("22px");
    expect(tokensCss).toMatch(/\[data-density="nano"\]\s*\{[^}]*--row-h:\s*16px[^}]*--row-h-sm:\s*14px[^}]*--tape-row-h:\s*14px[^}]*--fs-row:\s*var\(--fs-row-1\)[^}]*--fs-row-sub:\s*var\(--fs-row-sub-1\)/);
    expect(tokensCss).toMatch(/\[data-density="micro"\]\s*\{[^}]*--row-h:\s*20px[^}]*--row-h-sm:\s*16px[^}]*--tape-row-h:\s*16px[^}]*--fs-row:\s*var\(--fs-row-2\)[^}]*--fs-row-sub:\s*var\(--fs-row-sub-2\)/);
    expect(tokensCss).toMatch(/\[data-density="ultra"\]\s*\{[^}]*--row-h:\s*24px[^}]*--row-h-sm:\s*18px[^}]*--tape-row-h:\s*18px[^}]*--fs-row:\s*var\(--fs-row-3\)[^}]*--fs-row-sub:\s*var\(--fs-row-sub-3\)/);
    expect(tokensCss).toMatch(/\[data-density="compact"\]\s*\{[^}]*--row-h:\s*26px[^}]*--row-h-sm:\s*21px[^}]*--tape-row-h:\s*21px[^}]*--fs-row:\s*var\(--fs-row-4\)[^}]*--fs-row-sub:\s*var\(--fs-row-sub-4\)/);
    expect(tokensCss).toMatch(/\[data-density="normal"\]\s*\{[^}]*--row-h:\s*32px[^}]*--row-h-sm:\s*24px[^}]*--tape-row-h:\s*24px[^}]*--fs-row:\s*var\(--fs-row-5\)[^}]*--fs-row-sub:\s*var\(--fs-row-sub-5\)/);
    expect(tokensCss).toMatch(/\[data-density="spacious"\]\s*\{[^}]*--row-h:\s*36px[^}]*--row-h-sm:\s*28px[^}]*--tape-row-h:\s*28px[^}]*--fs-row:\s*var\(--fs-row-6\)[^}]*--fs-row-sub:\s*var\(--fs-row-sub-6\)/);
  });

  it("모서리와 간격·조작부 높이가 규격과 일치한다", () => {
    expect(["--r-s", "--r-m", "--r-l", "--r-pill"].map(token)).toEqual(["4px", "6px", "8px", "var(--r-s)"]);
    expect(Array.from({ length: 7 }, (_, step) => token(`--s${step}`))).toEqual(["2px", "4px", "8px", "12px", "16px", "24px", "32px"]);
    expect(token("--island-gap")).toBe("var(--s2)");
    expect(["--ctl-s", "--ctl-m", "--ctl-l", "--touch-min"].map(token)).toEqual(["24px", "28px", "36px", "44px"]);
  });

  it("간격 단계와 값이 같은 --size-*는 그 단계의 별칭이다", () => {
    expect([2, 4, 8, 12, 16, 24, 32].map((px) => token(`--size-${px}`))).toEqual(Array.from({ length: 7 }, (_, step) => `var(--s${step})`));
  });

  it("조작부 높이는 밀도와 무관하게 고정이고 목록 줄·여백만 4묶음으로 단조 증가한다", () => {
    const table = parseControlDensityTable(tokensCss, DENSITY_SCALE);
    const nano = table.get("nano")!;
    const micro = table.get("micro")!;
    const ultra = table.get("ultra")!;
    const compact = table.get("compact")!;
    const normal = table.get("normal")!;
    expect([micro["--ctrl-row"], ultra["--ctrl-row"], compact["--ctrl-row"], normal["--ctrl-row"]]).toEqual([24, 28, 32, 38]);
    for (const tier of [micro, ultra, compact, normal]) {
      expect([tier["--ctl-s"], tier["--ctl-m"], tier["--ctl-l"]]).toEqual([24, 28, 36]);
    }
    expect([micro["--ctrl-pop-w-sm"], ultra["--ctrl-pop-w-sm"], compact["--ctrl-pop-w-sm"], normal["--ctrl-pop-w-sm"]]).toEqual([220, 220, 220, 260]);
    expect(nano).toEqual(micro);
    expect(table.get("spacious")).toEqual(normal);
    for (const name of CONTROL_DENSITY_TOKENS) {
      expect(micro[name], name).toBeLessThanOrEqual(ultra[name]);
      expect(ultra[name], name).toBeLessThanOrEqual(compact[name]);
      expect(compact[name], name).toBeLessThanOrEqual(normal[name]);
    }
    expect(tokensCss).toMatch(/@media \(width < 48rem\), \(\(height < 30rem\) and \(pointer: coarse\)\)\s*\{[\s\S]*:root,\s*\[data-density\]\s*\{\s*--ctrl-row:\s*32px[^}]*--ctrl-pop-w-sm:\s*var\(--size-220\)/);
  });

  it("바탕·창 면·올린 면·뜨는 면과 선·글자색이 다크·화이트 새 값이다", () => {
    const names = ["--bg", "--surface", "--chart-bg", "--raised", "--overlay", "--line-subtle", "--line", "--line-strong", "--text", "--text-2", "--text-3"];
    expect(names.map(token)).toEqual(["#0A0B0D", "#15181C", "#15181C", "#262B32", "#2A2F36", "rgba(255, 255, 255, 0.04)", "rgba(255, 255, 255, 0.1)", "rgba(255, 255, 255, 0.18)", "#ECEEF1", "#B0B6BF", "#929AA5"]);
    const light = parseThemeProperties(tokensCss, "editorial-light");
    expect(names.map((name) => light.get(name))).toEqual(["#F0F2F5", "#FFFFFF", "#FFFFFF", "#E6E9ED", "#FFFFFF", "rgba(22, 24, 28, 0.055)", "rgba(22, 24, 28, 0.1)", "rgba(22, 24, 28, 0.18)", "#16181C", "#414851", "#58606B"]);
  });

  it("창 면과 차트 바탕은 한 값이고 바탕 --bg보다 1.10~1.13:1만큼 밝다", () => {
    for (const theme of THEME_KEYS) {
      const properties = parseThemeProperties(tokensCss, theme);
      const surface = parseColor(properties.get("--surface")!);
      const bg = parseColor(properties.get("--bg")!);
      expect(properties.get("--chart-bg"), theme).toBe(properties.get("--surface"));
      expect(surface.r, theme).toBeGreaterThan(bg.r);
      expect(contrastRatio(surface, bg), theme).toBeGreaterThanOrEqual(1.1);
      expect(contrastRatio(surface, bg), theme).toBeLessThanOrEqual(1.13);
    }
  });

  it("데스크톱 페이지 바탕 --page-bg는 정한 값이고 창 면이 1.04~1.06:1만큼 밝다", () => {
    const pageBg = { "editorial-dark": "#0F1215", "editorial-light": "#F9FAFB" } as const;
    for (const theme of THEME_KEYS) {
      const properties = parseThemeProperties(tokensCss, theme);
      const surface = parseColor(properties.get("--surface")!);
      const background = parseColor(properties.get("--page-bg")!);
      expect(properties.get("--page-bg"), theme).toBe(pageBg[theme]);
      expect(surface.r, theme).toBeGreaterThan(background.r);
      expect(contrastRatio(surface, background), theme).toBeGreaterThanOrEqual(1.04);
      expect(contrastRatio(surface, background), theme).toBeLessThanOrEqual(1.06);
    }
  });

  it("글자 크기 단은 정한 값이다", () => {
    const names = ["--fs-xs", "--fs-s", "--fs-b", "--fs-m", "--fs-l", "--fs-part", "--fs-h", "--fs-section", "--fs-xl"];
    expect(names.map(token)).toEqual(["12px", "13px", "14px", "15px", "17px", "18px", "20px", "24px", "28px"]);
  });

  it("남기는 구분선 --line-subtle은 가로 격자 --grid-h 농도다", () => {
    for (const theme of THEME_KEYS) {
      const properties = parseThemeProperties(tokensCss, theme);
      const chartBg = parseColor(properties.get("--chart-bg")!);
      const faint = (name: string) => contrastRatio(over(parseColor(properties.get(name)!), chartBg), chartBg);
      expect(faint("--line-subtle"), theme).toBeCloseTo(faint("--grid-h"), 2);
    }
  });

  it("뜨는 면은 불투명하고 배경 흐림이 없다", () => {
    expect(token("--overlay")).toMatch(/^#[0-9A-F]{6}$/);
    expect(tokensCss).not.toContain("blur(");
  });

  it("스타일별 블록이 tokens.css에 남아 있지 않다", () => {
    expect(tokensCss).not.toContain("[data-style");
  });
});
