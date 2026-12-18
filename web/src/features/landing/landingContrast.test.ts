import { describe, expect, it } from "vitest";
import { THEME_KEYS } from "../../persist/theme";
import { contrastRatio, over, parseColor, parseThemeProperties, type Rgba } from "../../styles/colorMath";
import tokensCss from "../../styles/tokens.css?raw";
import { ALPHAS } from "./particleField";

const MIN_TEXT_CONTRAST = 4.5;
const MIN_GRAPHICAL_CONTRAST = 3.0;
const SCRIM_MID_ALPHA = 0.86;
const SCRIM_EDGE_ALPHA = 0.94;
const TEXT_TOKENS = ["--text", "--text-2", "--text-3"] as const;
const SCRIM_PRIMARY_TEXT_TOKENS = ["--text", "--text-2"] as const;
const PARTICLE_BASE_TOKENS = ["--text-2", "--up", "--down"] as const;
const CANDLE_COLORED_DIRECTION_THEMES: readonly string[] = ["editorial-light"];
const BRIGHT_ALPHA = ALPHAS[2];

for (const theme of THEME_KEYS) {
  const tokens = parseThemeProperties(tokensCss, theme);

  const color = (name: string): Rgba => {
    const value = tokens.get(name);
    if (value === undefined) throw new Error(`${name}이 tokens.css(${theme})에 없다`);
    return parseColor(value);
  };

  const bg = color("--bg");

  describe(`[${theme}] 랜딩 대비`, () => {
    it("본문·보조·설명 글자가 배경 --bg 위에서 4.5:1 이상이다", () => {
      for (const name of TEXT_TOKENS) {
        expect(contrastRatio(color(name), bg), `${theme} ${name} × --bg`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });

    it("강조 버튼·안내 구역의 --accent-ink가 --accent 위에서 4.5:1 이상이다", () => {
      expect(contrastRatio(color("--accent-ink"), color("--accent")), `${theme} --accent-ink × --accent`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    });

    it("밝은 단계 파티클 색이 배경 --bg 위에서 비텍스트 대비 3.0:1 이상이다", () => {
      const measured = CANDLE_COLORED_DIRECTION_THEMES.includes(theme) ? ["--text-2"] : PARTICLE_BASE_TOKENS;
      for (const name of measured) {
        const particle = over({ ...color(name), a: BRIGHT_ALPHA }, bg);
        expect(contrastRatio(particle, bg), `${theme} particle(${name}) × --bg`).toBeGreaterThanOrEqual(MIN_GRAPHICAL_CONTRAST);
      }
    });

    it("파티클 위 86% 스크림에서 --text·--text-2가 4.5:1 이상이고 94% 스크림에서 --text-3이 4.5:1 이상이다", () => {
      for (const baseName of PARTICLE_BASE_TOKENS) {
        const behindScrim = over({ ...color(baseName), a: BRIGHT_ALPHA }, bg);
        const scrimMid = over({ ...bg, a: SCRIM_MID_ALPHA }, behindScrim);
        for (const textName of SCRIM_PRIMARY_TEXT_TOKENS) {
          expect(
            contrastRatio(color(textName), scrimMid),
            `${theme} ${textName} × 86% scrim over ${baseName}`,
          ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        }
        const scrimEdge = over({ ...bg, a: SCRIM_EDGE_ALPHA }, behindScrim);
        expect(
          contrastRatio(color("--text-3"), scrimEdge),
          `${theme} --text-3 × 94% scrim over ${baseName}`,
        ).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    });
  });
}
