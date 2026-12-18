import { expect, test } from "vitest";
import { THEME_KEYS, type ThemeKey } from "../../persist/theme";
import { contrastRatio, over, parseColor, parseThemeProperties } from "../../styles/colorMath";
import {
  collectCascadedProps,
  groupMediaRules,
  matchesCompound,
  parseStylesheet,
  resolveCssVar,
  type ComplexSelector,
  type ElementState,
} from "../../styles/cssCascade";
import tokensCss from "../../styles/tokens.css?raw";
import backtestFrameCss from "./backtestFrame.css?raw";

const MIN_TEXT_CONTRAST = 4.5;
const BASE_SURFACES: readonly string[] = ["--bg", "--surface"];

const element = (tag: string, classes: readonly string[], attrs: readonly (readonly [string, string])[] = []): ElementState => ({
  tag,
  isRoot: false,
  attrs: new Map(attrs),
  classes: new Set(classes),
  ids: new Set(),
  pseudos: new Set(),
});

const COMMAND = element("div", ["bt-command"]);
const RUN = element("div", ["bt-run"]);
const SEGMENT = element("div", ["bt-segment"]);
const PRESSED_BUTTON = element("button", [], [["aria-pressed", "true"]]);
const ANCESTOR_CHAINS: readonly (readonly ElementState[])[] = [
  [COMMAND, SEGMENT],
  [COMMAND, RUN, SEGMENT],
];

function matchesChain(selector: ComplexSelector, ancestors: readonly ElementState[], compoundIndex: number, ancestorIndex: number): boolean {
  if (compoundIndex < 0) return true;
  const compound = selector.compounds[compoundIndex];
  const combinator = selector.combinators[compoundIndex];
  if (compound === undefined) return false;
  if (combinator === ">") {
    const parent = ancestors[ancestorIndex];
    return parent !== undefined && matchesCompound(compound, parent) && matchesChain(selector, ancestors, compoundIndex - 1, ancestorIndex - 1);
  }
  if (combinator !== " ") return false;
  for (let index = ancestorIndex; index >= 0; index -= 1) {
    const candidate = ancestors[index];
    if (candidate !== undefined && matchesCompound(compound, candidate) && matchesChain(selector, ancestors, compoundIndex - 1, index - 1)) {
      return true;
    }
  }
  return false;
}

function matchesPressedSegmentButton(selector: ComplexSelector): boolean {
  const lastIndex = selector.compounds.length - 1;
  const last = selector.compounds[lastIndex];
  if (last === undefined || !matchesCompound(last, PRESSED_BUTTON)) return false;
  return ANCESTOR_CHAINS.some((ancestors) => matchesChain(selector, ancestors, lastIndex - 1, ancestors.length - 1));
}

function resolveRequired(raw: string, tokens: ReadonlyMap<string, string>, theme: ThemeKey): string {
  const resolved = resolveCssVar(raw, tokens);
  if (resolved === null) throw new Error(`Unresolved or cyclic token ${raw} in ${theme}`);
  return resolved;
}

const topRules = groupMediaRules(parseStylesheet(backtestFrameCss, { includeStandardProps: true })).topRules;
const cascaded = collectCascadedProps(topRules, matchesPressedSegmentButton);

for (const theme of THEME_KEYS) {
  const tokens = parseThemeProperties(tokensCss, theme);
  for (const baseToken of BASE_SURFACES) {
    test(`[${theme}] ${baseToken} 위 .bt-segment 눌린 버튼 글자 대비가 4.5:1 이상이다`, () => {
      const rawColor = cascaded.get("color");
      const rawBackground = cascaded.get("background-color") ?? cascaded.get("background");
      if (rawColor === undefined || rawBackground === undefined) {
        throw new Error(`Missing color or background for .bt-segment button[aria-pressed="true"]`);
      }
      const foreground = parseColor(resolveRequired(rawColor, tokens, theme));
      const background = parseColor(resolveRequired(rawBackground, tokens, theme));
      const base = parseColor(resolveRequired(`var(${baseToken})`, tokens, theme));
      expect(contrastRatio(foreground, over(background, base)), `${theme} ${rawColor} on ${rawBackground} over ${baseToken}`).toBeGreaterThanOrEqual(
        MIN_TEXT_CONTRAST,
      );
    });
  }
}
