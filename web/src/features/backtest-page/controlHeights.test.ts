import { expect, test } from "vitest";
import {
  collectCascadedProps,
  groupMediaRules,
  matchesCompound,
  parseStylesheet,
  type ComplexSelector,
  type ElementState,
} from "../../styles/cssCascade";
import backtestPageCss from "./backtestPage.css?raw";

const MOBILE_MEDIA = "@media (width < 48rem), ((height < 30rem) and (pointer: coarse))";
const IMPORT_LINE = /^@import\s+"(\.\/[^"]+\.css)";$/;
const sheets = import.meta.glob<string>("./*.css", { query: "?raw", import: "default", eager: true });

const element = (
  tag: string,
  classes: readonly string[],
  attrs: readonly (readonly [string, string])[] = [],
): ElementState => ({
  tag,
  isRoot: false,
  attrs: new Map(attrs),
  classes: new Set(classes),
  ids: new Set(),
  pseudos: new Set(),
});

function matchesChain(selector: ComplexSelector, chain: readonly ElementState[]): boolean {
  const match = (sIdx: number, eIdx: number): boolean => {
    if (sIdx < 0) return true;
    const compound = selector.compounds[sIdx];
    if (compound === undefined || eIdx < 0) return false;
    const combinator = selector.combinators[sIdx];
    if (combinator === ">") {
      return matchesCompound(compound, chain[eIdx]!) && match(sIdx - 1, eIdx - 1);
    }
    if (combinator !== " ") return false;
    for (let cursor = eIdx; cursor >= 0; cursor -= 1) {
      if (matchesCompound(compound, chain[cursor]!) && match(sIdx - 1, cursor - 1)) return true;
    }
    return false;
  };
  const last = selector.compounds[selector.compounds.length - 1];
  const target = chain[chain.length - 1];
  if (last === undefined || target === undefined || !matchesCompound(last, target)) return false;
  return match(selector.compounds.length - 2, chain.length - 2);
}

const orderedCss = backtestPageCss
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line.length > 0)
  .map((line) => {
    const match = IMPORT_LINE.exec(line);
    if (!match?.[1]) throw new Error(`Unexpected line in backtestPage.css: ${line}`);
    const content = sheets[match[1]];
    if (content === undefined) throw new Error(`Missing imported sheet: ${match[1]}`);
    return content;
  })
  .join("\n");

const { topRules, mediaGroups } = groupMediaRules(parseStylesheet(orderedCss, { includeStandardProps: true }));
const mobileRules = mediaGroups.get(MOBILE_MEDIA) ?? [];

const CONTROLS: readonly { readonly name: string; readonly chain: readonly ElementState[]; readonly desktop: string; readonly mobile: string }[] = [
  { name: '.bt-tabs [role="tab"]', chain: [element("div", ["bt-tabs"]), element("button", [], [["role", "tab"]])], desktop: "var(--ctl-m)", mobile: "var(--touch-min)" },
  { name: ".bt-tool", chain: [element("button", ["bt-tool"])], desktop: "var(--ctl-m)", mobile: "var(--touch-min)" },
  { name: ".bt-command .bt-tool", chain: [element("div", ["bt-command"]), element("button", ["bt-tool"])], desktop: "var(--ctl-m)", mobile: "var(--touch-min)" },
  { name: ".bt-status-actions .bt-tool", chain: [element("div", ["bt-status-actions"]), element("button", ["bt-tool"])], desktop: "var(--ctl-s)", mobile: "var(--ctl-s)" },
  { name: ".bt-tool.bt-run-record-btn", chain: [element("button", ["bt-tool", "bt-run-record-btn"])], desktop: "var(--ctl-s)", mobile: "var(--touch-min)" },
  { name: ".bt-pager button", chain: [element("nav", ["bt-pager"]), element("button", [])], desktop: "var(--ctl-m)", mobile: "var(--touch-min)" },
  { name: ".bt-speech-input", chain: [element("input", ["bt-speech-input"])], desktop: "var(--ctl-m)", mobile: "var(--touch-min)" },
  { name: ".bt-segment button", chain: [element("div", ["bt-segment"]), element("button", [])], desktop: "var(--ctl-m)", mobile: "var(--touch-min)" },
  { name: ".bt-periods button", chain: [element("div", ["bt-periods"]), element("button", [])], desktop: "var(--ctl-m)", mobile: "var(--touch-min)" },
];

for (const control of CONTROLS) {
  test(`${control.name}은 데스크톱에서 ${control.desktop}, 모바일 @media에서 ${control.mobile} 높이를 쓴다`, () => {
    const desktop = collectCascadedProps(topRules, (sel) => matchesChain(sel, control.chain));
    const mobile = collectCascadedProps([...topRules, ...mobileRules], (sel) => matchesChain(sel, control.chain));
    expect(desktop.get("min-height")).toBe(control.desktop);
    expect(mobile.get("min-height")).toBe(control.mobile);
  });
}

test("backtest-page CSS는 모바일 @media 밖에서 --touch-min을 쓰지 않는다", () => {
  for (const [path, css] of Object.entries(sheets)) {
    const nonMobile = parseStylesheet(css, { includeStandardProps: true }).filter((rule) => rule.media !== MOBILE_MEDIA);
    const leaks = nonMobile.flatMap((rule) =>
      [...rule.props.entries()].filter(([, value]) => value.includes("--touch-min")).map(([prop, value]) => `${rule.media ?? "top"}: ${prop}: ${value}`),
    );
    expect(leaks, path).toEqual([]);
  }
});
