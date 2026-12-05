import { expect, test } from "vitest";
import { THEME_KEYS } from "../persist/theme";
import tokensCss from "./tokens.css?raw";
import { contrastRatio, over, parseColor, parseThemeProperties } from "./colorMath";

for (const theme of THEME_KEYS) {
  test(`[${theme}] 동시호가 진입 때 시계 칩(--warning-soft 면) 위 장 이름(--text-2)이 4.5:1 이상이다`, () => {
    const tokens = parseThemeProperties(tokensCss, theme);
    const token = (name: string): string => {
      const value = tokens.get(name)!;
      const alias = /^var\((--[\w-]+)\)$/.exec(value);
      return alias ? token(alias[1]!) : value;
    };
    const chip = over(parseColor(token("--warning-soft")), parseColor(token("--bg")));
    expect(contrastRatio(parseColor(token("--text-2")), chip)).toBeGreaterThanOrEqual(4.5);
  });
}
