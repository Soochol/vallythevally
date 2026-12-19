import { expect, test } from "vitest";
import { THEME_KEYS, type ThemeKey } from "../../persist/theme";
import { contrastRatio, over, parseColor, parseThemeProperties } from "../../styles/colorMath";
import {
  collectCascadedProps,
  elementState,
  groupMediaRules,
  matchesSelectorChain,
  parseStylesheet,
  resolveCssVar,
  type ElementState,
} from "../../styles/cssCascade";
import tokensCss from "../../styles/tokens.css?raw";

const MIN_TEXT_CONTRAST = 4.5;
const BASE_SURFACES: readonly string[] = ["--bg", "--surface", "--raised"];
const BODY_TEXT_TOKENS: readonly string[] = ["var(--text)", "var(--text-2)", "var(--text-3)"];
const IMPORT_STATEMENT = /@import\s+(?:url\(\s*)?["']([^"']+)["']\s*\)?\s*;/g;

const localSheets = import.meta.glob<string>("./*.css", { query: "?raw", import: "default", eager: true });

interface SoftSurfaceTarget {
  readonly label: string;
  readonly ancestors: readonly ElementState[];
  readonly element: ElementState;
}

const TARGETS: readonly SoftSurfaceTarget[] = [
  {
    label: ".bt-param-axis",
    ancestors: [elementState("div", ["bt-params"]), elementState("div", ["bt-param"])],
    element: elementState("span", ["bt-param-axis"], [["data-axis", "X"]]),
  },
  {
    label: ".bt-banner-info",
    ancestors: [elementState("div", ["bt-result-body"])],
    element: elementState("p", ["bt-banner", "bt-banner-info"], [["role", "status"]]),
  },
  {
    label: '.bt-rail-mini[aria-pressed="true"]',
    ancestors: [elementState("section", ["bt-rail-section"]), elementState("div", ["bt-rail-head"])],
    element: elementState("button", ["bt-rail-mini"], [["aria-pressed", "true"]]),
  },
  {
    label: ".bt-neighbor-cell[data-center]",
    ancestors: [elementState("li", ["bt-signal-card"]), elementState("div", ["bt-neighbor-grid"])],
    element: elementState("span", ["bt-neighbor-cell", "bt-num"], [["data-center", ""]]),
  },
];

function resolveLocalStylesheet(entryPath: string, sheets: Readonly<Record<string, string>>, seen: ReadonlySet<string> = new Set()): string {
  if (seen.has(entryPath)) throw new Error(`Cyclic @import for ${entryPath}`);
  const css = sheets[entryPath];
  if (css === undefined) throw new Error(`Missing stylesheet ${entryPath}`);
  const nextSeen = new Set([...seen, entryPath]);
  return css.replace(IMPORT_STATEMENT, (_match, target: string) => {
    if (!target.startsWith("./")) throw new Error(`Unsupported @import target ${target} in ${entryPath}`);
    return resolveLocalStylesheet(target, sheets, nextSeen);
  });
}

function resolveRequired(raw: string, tokens: ReadonlyMap<string, string>, theme: ThemeKey): string {
  const resolved = resolveCssVar(raw, tokens);
  if (resolved === null) throw new Error(`Unresolved or cyclic token ${raw} in ${theme}`);
  return resolved;
}

const combinedCss = resolveLocalStylesheet("./backtestPage.css", localSheets);
const topRules = groupMediaRules(parseStylesheet(combinedCss, { includeStandardProps: true })).topRules;

for (const target of TARGETS) {
  const cascaded = collectCascadedProps(topRules, (selector) => matchesSelectorChain(selector, target.ancestors, target.element));
  const rawColor = cascaded.get("color");
  const rawBackground = cascaded.get("background-color") ?? cascaded.get("background");

  test(`${target.label} 글자색이 --accent-ink가 아닌 본문 토큰이다`, () => {
    expect(rawColor, `${target.label} color`).toBeDefined();
    expect(BODY_TEXT_TOKENS, `${target.label} body text token`).toContain(rawColor);
  });

  for (const theme of THEME_KEYS) {
    const tokens = parseThemeProperties(tokensCss, theme);
    for (const baseToken of BASE_SURFACES) {
      test(`[${theme}] ${baseToken} 위 ${target.label} 대비가 4.5:1 이상이다`, () => {
        if (rawColor === undefined || rawBackground === undefined) {
          throw new Error(`Missing color or background for ${target.label}`);
        }
        const foreground = parseColor(resolveRequired(rawColor, tokens, theme));
        const background = parseColor(resolveRequired(rawBackground, tokens, theme));
        const base = parseColor(resolveRequired(`var(${baseToken})`, tokens, theme));
        expect(contrastRatio(foreground, over(background, base)), `${theme} ${target.label} ${rawColor} on ${rawBackground} over ${baseToken}`).toBeGreaterThanOrEqual(
          MIN_TEXT_CONTRAST,
        );
      });
    }
  }
}
