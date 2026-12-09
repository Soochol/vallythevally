import { expect, test } from "vitest";

const sheets = import.meta.glob<string>("../**/*.css", { query: "?raw", import: "default", eager: true });
const sources = import.meta.glob<string>(["../**/*.tsx", "!../**/*.test.tsx"], { query: "?raw", import: "default", eager: true });

const DISABLED_SELECTOR = /:disabled|aria-disabled|data-disabled|\[disabled/;
const DIMMING_OPACITY = /(?<![\w-])opacity\s*:(?!\s*(?:0|1|var\([^()]*\))\s*(?:!important\s*)?(?:;|$))/;
const DIMMING_UTILITY = /(?:disabled|aria-disabled|group-disabled|peer-disabled|data-\[disabled\]):opacity-/g;

const dimmedRules = (css: string): string[] =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g)]
    .filter(([, selector, body]) => DISABLED_SELECTOR.test(selector!.replaceAll(":not(:disabled)", "")) && DIMMING_OPACITY.test(body!))
    .map(([, selector]) => selector!.trim());

test("비활성 규칙을 잡아낸다", () => {
  for (const value of [".4", "0.45", "calc(var(--shown) * .35)"]) expect(dimmedRules(`.a:disabled { opacity:${value}; }`)).toEqual([".a:disabled"]);
  expect(dimmedRules(".a:disabled { opacity:0; } .b:disabled { opacity: var(--shown) }")).toEqual([]);
  expect(dimmedRules(".a:disabled { opacity: 1; } .b:not(:disabled) { opacity: .5; }")).toEqual([]);
});

test("비활성은 투명도가 아니라 색으로 나타낸다", () => {
  const fromSheets = Object.entries(sheets).flatMap(([path, css]) => dimmedRules(css).map((selector) => `${path} ${selector}`));
  const fromUtilities = Object.entries(sources).flatMap(([path, text]) => [...text.matchAll(DIMMING_UTILITY)].map(([utility]) => `${path} ${utility}`));
  expect(Object.keys(sheets).length).toBeGreaterThan(20);
  expect([...fromSheets, ...fromUtilities]).toEqual([]);
});
