import type { DensitySpec } from "../persist/density";
import { ALLOWED_FONT_SIZES_PX, type RuleViolation } from "./styleRules";

export const MAX_ROW_FONT_TO_HEIGHT_RATIO = 0.8;
export const MIN_CONTROL_TARGET_PX = 24;

export const CONTROL_DENSITY_TOKENS = [
  "--ctrl-xs",
  "--ctrl-s",
  "--ctrl-m",
  "--ctrl-l",
  "--ctrl-row",
  "--ctrl-fs-sub",
  "--ctrl-fs-s",
  "--ctrl-fs-b",
  "--ctrl-fs-m",
  "--ctrl-gap-s",
  "--ctrl-gap",
  "--ctrl-pad-x",
  "--ctrl-pad",
  "--ctrl-dlg-pad",
  "--ctrl-pop-w-sm",
] as const;
export type ControlDensityToken = (typeof CONTROL_DENSITY_TOKENS)[number];

export const WINDOW_DENSITY_TOKENS = [
  "--win-colhead-h",
  "--win-pad-x",
  "--win-pad-xs",
  "--win-gap",
  "--win-chip-h",
] as const;

const CONTROL_TARGET_TOKENS = ["--ctrl-xs", "--ctrl-s", "--ctrl-m", "--ctrl-l", "--ctrl-row"] as const;
const CONTROL_FONT_TOKENS = ["--ctrl-fs-sub", "--ctrl-fs-s", "--ctrl-fs-b", "--ctrl-fs-m"] as const;
const CONTROL_STRICT_MONOTONIC_TOKENS = ["--ctrl-m", "--ctrl-l", "--ctrl-row", "--ctrl-gap-s", "--ctrl-gap", "--ctrl-pad-x", "--ctrl-pad", "--ctrl-dlg-pad"] as const;
const CONTROL_FONT_HEIGHT_PAIRS: readonly [string, string][] = [
  ["--ctrl-fs-sub", "--ctrl-xs"],
  ["--ctrl-fs-s", "--ctrl-s"],
  ["--ctrl-fs-b", "--ctrl-m"],
  ["--ctrl-fs-m", "--ctrl-l"],
  ["--ctrl-fs-b", "--ctrl-row"],
];
const CONTROL_TIERS = ["micro", "ultra", "compact", "normal"] as const;
const CONTROL_NORMAL_CAP_TIERS = ["spacious", "relaxed", "max"] as const;

const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;
const CSS_RULE_BLOCK = /([^{}]+)\{([^{}]*)\}/g;
const CUSTOM_PROPERTY_DECL = /(?:^|[;\s])(--[\w-]+)\s*:\s*([^;{}]+)/g;
const EXACT_VAR_REF = /^var\(\s*(--[\w-]+)\s*\)$/;
const EXACT_PX_VALUE = /^([\d.]+)px$/i;
const DENSITY_VALUE_ATTR_ALL = /\[data-density="([^"]+)"\]/g;
const UNCONDITIONAL_ROOT = /^(?::root|html)$/;
const UNCONDITIONAL_DENSITY_ANY = /^(?::root|html)?\[data-density\]$/;
const UNCONDITIONAL_DENSITY_VALUE = /^(?::root|html)?\[data-density="([^"]+)"\]$/;

type Specificity = readonly [number, number, number];

interface CustomPropertyRule {
  readonly order: number;
  readonly selectors: readonly string[];
  readonly props: ReadonlyMap<string, string>;
}

interface MatchedEntry {
  readonly specificity: Specificity;
  readonly order: number;
  readonly props: ReadonlyMap<string, string>;
}

function escapeSelectorRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function splitAtMediaBlocks(css: string): { topLevel: string; mediaBlocks: { prelude: string; body: string }[] } {
  let topLevel = "";
  const mediaBlocks: { prelude: string; body: string }[] = [];
  let index = 0;
  while (index < css.length) {
    const start = css.indexOf("@media", index);
    if (start < 0) {
      topLevel += css.slice(index);
      break;
    }
    topLevel += css.slice(index, start);
    const open = css.indexOf("{", start);
    if (open < 0) break;
    const prelude = css.slice(start, open).trim().replace(/\s+/g, " ");
    let depth = 1;
    let cursor = open + 1;
    while (cursor < css.length && depth > 0) {
      if (css[cursor] === "{") depth += 1;
      else if (css[cursor] === "}") depth -= 1;
      cursor += 1;
    }
    mediaBlocks.push({ prelude, body: css.slice(open + 1, cursor - 1) });
    index = cursor;
  }
  return { topLevel, mediaBlocks };
}

function splitSelectorArgs(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth = Math.max(0, depth - 1);
    else if (char === "," && depth === 0) {
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function compareSpecificity(left: Specificity, right: Specificity): number {
  if (left[0] !== right[0]) return left[0] - right[0];
  if (left[1] !== right[1]) return left[1] - right[1];
  return left[2] - right[2];
}

function maxSpecificity(list: readonly Specificity[]): Specificity {
  let best: Specificity = [0, 0, 0];
  for (const item of list) {
    if (compareSpecificity(item, best) > 0) best = item;
  }
  return best;
}

function selectorSpecificity(selector: string): Specificity {
  let ids = 0;
  let classes = 0;
  let types = 0;
  let index = 0;
  while (index < selector.length) {
    const char = selector[index]!;
    if (char === "#") {
      ids += 1;
      index += 1;
      while (index < selector.length && /[\w-]/.test(selector[index]!)) index += 1;
    } else if (char === ".") {
      classes += 1;
      index += 1;
      while (index < selector.length && /[\w-]/.test(selector[index]!)) index += 1;
    } else if (char === "[") {
      classes += 1;
      const close = selector.indexOf("]", index + 1);
      index = close < 0 ? selector.length : close + 1;
    } else if (char === ":") {
      const isPseudoElement = selector[index + 1] === ":";
      index += isPseudoElement ? 2 : 1;
      const nameStart = index;
      while (index < selector.length && /[\w-]/.test(selector[index]!)) index += 1;
      const name = selector.slice(nameStart, index).toLowerCase();
      if (selector[index] === "(") {
        let depth = 1;
        let cursor = index + 1;
        while (cursor < selector.length && depth > 0) {
          if (selector[cursor] === "(") depth += 1;
          else if (selector[cursor] === ")") depth -= 1;
          cursor += 1;
        }
        const inner = selector.slice(index + 1, cursor - 1);
        if (name === "where") {
          index = cursor;
          continue;
        }
        if (name === "is" || name === "not" || name === "has") {
          const argSpec = maxSpecificity(splitSelectorArgs(inner).map(selectorSpecificity));
          ids += argSpec[0];
          classes += argSpec[1];
          types += argSpec[2];
        } else {
          classes += 1;
        }
        index = cursor;
      } else if (isPseudoElement) {
        types += 1;
      } else {
        classes += 1;
      }
    } else if (/[a-zA-Z]/.test(char)) {
      types += 1;
      while (index < selector.length && /[\w-]/.test(selector[index]!)) index += 1;
    } else {
      index += 1;
    }
  }
  return [ids, classes, types];
}

function extractNotClauses(selector: string): { outside: string; negated: string[] } {
  let outside = "";
  const negated: string[] = [];
  let index = 0;
  while (index < selector.length) {
    if (selector.slice(index, index + 5) === ":not(") {
      let depth = 1;
      let cursor = index + 5;
      while (cursor < selector.length && depth > 0) {
        if (selector[cursor] === "(") depth += 1;
        else if (selector[cursor] === ")") depth -= 1;
        cursor += 1;
      }
      negated.push(selector.slice(index + 5, cursor - 1));
      index = cursor;
    } else {
      outside += selector[index];
      index += 1;
    }
  }
  return { outside, negated };
}

function matchingDensityTiers(selector: string, allTiers: readonly string[]): readonly string[] {
  const { outside, negated } = extractNotClauses(selector);
  const excluded = new Set<string>();
  for (const clause of negated) {
    for (const match of clause.matchAll(DENSITY_VALUE_ATTR_ALL)) {
      excluded.add(match[1]!);
    }
  }
  const positive = [...outside.matchAll(DENSITY_VALUE_ATTR_ALL)].map((match) => match[1]!);
  if (positive.length > 0) {
    const unique = new Set(positive);
    if (unique.size > 1) return [];
    const target = positive[0]!;
    return allTiers.includes(target) && !excluded.has(target) ? [target] : [];
  }
  return allTiers.filter((tier) => !excluded.has(tier));
}

function isRootSelector(selector: string): boolean {
  return UNCONDITIONAL_ROOT.test(selector);
}

function isUnconditionalDensityAny(selector: string): boolean {
  return UNCONDITIONAL_DENSITY_ANY.test(selector);
}

function unconditionalDensityValue(selector: string): string | null {
  return UNCONDITIONAL_DENSITY_VALUE.exec(selector)?.[1] ?? null;
}

function isScopedOrCustomSelector(selector: string): boolean {
  return !isRootSelector(selector) && !isUnconditionalDensityAny(selector) && unconditionalDensityValue(selector) === null;
}

function normalizeDensitySelector(selector: string): string {
  return selector
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\[data-density=(?:'([^']+)'|"([^"]+)"|([^\]]+))\]/g, (_, single?: string, double?: string, bare?: string) => `[data-density="${(single ?? double ?? bare ?? "").trim()}"]`);
}

function parseCustomPropertyRules(css: string, startOrder = 0): CustomPropertyRule[] {
  const rules: CustomPropertyRule[] = [];
  let order = startOrder;
  for (const match of css.matchAll(CSS_RULE_BLOCK)) {
    const selectors = splitSelectorArgs(match[1]!).map(normalizeDensitySelector);
    const props = new Map<string, string>();
    for (const decl of match[2]!.matchAll(CUSTOM_PROPERTY_DECL)) {
      props.set(decl[1]!, decl[2]!.trim());
    }
    rules.push({ order, selectors, props });
    order += 1;
  }
  return rules;
}

function mergeByCascade(entries: readonly MatchedEntry[]): Map<string, string> {
  const sorted = [...entries].sort((left, right) => {
    const diff = compareSpecificity(left.specificity, right.specificity);
    return diff !== 0 ? diff : left.order - right.order;
  });
  const merged = new Map<string, string>();
  for (const entry of sorted) {
    for (const [key, value] of entry.props) merged.set(key, value);
  }
  return merged;
}

function collectCascadedProps(
  rules: readonly CustomPropertyRule[],
  matches: (selector: string) => boolean,
  base?: ReadonlyMap<string, string>,
): Map<string, string> {
  const entries: MatchedEntry[] = [];
  for (const rule of rules) {
    let best: Specificity | null = null;
    for (const selector of rule.selectors) {
      if (!matches(selector)) continue;
      const spec = selectorSpecificity(selector);
      if (best === null || compareSpecificity(spec, best) > 0) best = spec;
    }
    if (best !== null) entries.push({ specificity: best, order: rule.order, props: rule.props });
  }
  const merged = new Map<string, string>(base);
  for (const [key, value] of mergeByCascade(entries)) merged.set(key, value);
  return merged;
}

function parseMatchingCustomProperties(css: string, selector: string): Map<string, string> {
  const target = normalizeDensitySelector(selector);
  const rules = parseCustomPropertyRules(splitAtMediaBlocks(css).topLevel);
  return collectCascadedProps(rules, (candidate) => candidate === target);
}

function parseBlockCustomProperties(css: string, selector: string): Map<string, string> | null {
  const topLevel = splitAtMediaBlocks(css).topLevel;
  const pattern = new RegExp(`(?:^|[\\n}])\\s*${escapeSelectorRegExp(selector)}\\s*\\{([^}]*)\\}`, "g");
  const props = new Map<string, string>();
  let found = false;
  for (const match of topLevel.matchAll(pattern)) {
    found = true;
    for (const decl of match[1]!.matchAll(CUSTOM_PROPERTY_DECL)) {
      props.set(decl[1]!, decl[2]!.trim());
    }
  }
  return found ? props : null;
}

function resolveCssPx(name: string, props: ReadonlyMap<string, string>, seen = new Set<string>()): number | null {
  if (seen.has(name)) return null;
  const raw = props.get(name);
  if (raw === undefined) return null;
  const px = EXACT_PX_VALUE.exec(raw);
  if (px) return Number(px[1]);
  const ref = EXACT_VAR_REF.exec(raw);
  if (!ref) return null;
  seen.add(name);
  return resolveCssPx(ref[1]!, props, seen);
}

function controlTokenDependencies(props: ReadonlyMap<string, string>): Set<string> {
  const deps = new Set<string>();
  const stack: string[] = [...CONTROL_DENSITY_TOKENS];
  while (stack.length > 0) {
    const name = stack.pop()!;
    if (deps.has(name)) continue;
    deps.add(name);
    const raw = props.get(name);
    if (!raw) continue;
    const ref = EXACT_VAR_REF.exec(raw);
    if (ref) stack.push(ref[1]!);
  }
  return deps;
}

function ruleAffectsControlTokens(props: ReadonlyMap<string, string>, deps: ReadonlySet<string>): boolean {
  for (const key of props.keys()) {
    if (key.startsWith("--ctrl-") || key.startsWith("--fs-") || key.startsWith("--size-") || /^--s\d+$/.test(key) || deps.has(key)) {
      return true;
    }
  }
  return false;
}

function checkControlTokenValues(
  merged: ReadonlyMap<string, string>,
  report: (detail: string) => void,
  required?: ReadonlySet<string>,
): Map<string, number> {
  const values = new Map<string, number>();
  for (const prop of CONTROL_DENSITY_TOKENS) {
    if (required && !required.has(prop)) {
      report(`${prop}: 선언이 없다`);
      continue;
    }
    const px = resolveCssPx(prop, merged);
    if (px === null) {
      report(`${prop}: px로 풀 수 없다 (${merged.get(prop)})`);
      continue;
    }
    values.set(prop, px);
  }
  for (const prop of CONTROL_FONT_TOKENS) {
    const px = values.get(prop);
    if (px !== undefined && !ALLOWED_FONT_SIZES_PX.includes(px)) {
      report(`${prop}: 허용 밖 ${px}px`);
    }
  }
  for (const prop of CONTROL_TARGET_TOKENS) {
    const px = values.get(prop);
    if (px !== undefined && px < MIN_CONTROL_TARGET_PX) {
      report(`${prop}: ${px}px < ${MIN_CONTROL_TARGET_PX}px`);
    }
  }
  for (const [fontProp, heightProp] of CONTROL_FONT_HEIGHT_PAIRS) {
    const fontPx = values.get(fontProp);
    const heightPx = values.get(heightProp);
    if (fontPx !== undefined && heightPx !== undefined && fontPx > heightPx * MAX_ROW_FONT_TO_HEIGHT_RATIO) {
      report(`${fontProp}/${heightProp}: ${fontPx}px > ${heightPx}px * ${MAX_ROW_FONT_TO_HEIGHT_RATIO}`);
    }
  }
  return values;
}

function checkNormalCapAndMonotonicity(
  resolvedByDensity: ReadonlyMap<string, ReadonlyMap<string, number>>,
  report: (detail: string) => void,
  strictMonotonic: boolean,
): void {
  const normalValues = resolvedByDensity.get("normal");
  if (normalValues) {
    for (const capped of CONTROL_NORMAL_CAP_TIERS) {
      const cappedValues = resolvedByDensity.get(capped);
      if (!cappedValues) continue;
      for (const prop of CONTROL_DENSITY_TOKENS) {
        const expected = normalValues.get(prop);
        const actual = cappedValues.get(prop);
        if (expected !== undefined && actual !== undefined && actual !== expected) {
          report(`${capped} ${prop}: ${actual}px !== normal ${expected}px`);
        }
      }
    }
  }

  for (let index = 1; index < CONTROL_TIERS.length; index += 1) {
    const prevName = CONTROL_TIERS[index - 1]!;
    const nextName = CONTROL_TIERS[index]!;
    const prev = resolvedByDensity.get(prevName);
    const next = resolvedByDensity.get(nextName);
    if (!prev || !next) continue;
    for (const prop of CONTROL_DENSITY_TOKENS) {
      const prevPx = prev.get(prop);
      const nextPx = next.get(prop);
      if (prevPx === undefined || nextPx === undefined) continue;
      const strict = strictMonotonic && (CONTROL_STRICT_MONOTONIC_TOKENS as readonly string[]).includes(prop);
      if (strict ? nextPx <= prevPx : nextPx < prevPx) {
        report(`${prevName}→${nextName} ${prop}: ${prevPx}px ${strict ? ">=" : ">"} ${nextPx}px`);
      }
    }
  }
}

export function parseControlDensityTable(tokensCss: string, scale: readonly DensitySpec[]): Map<string, Record<ControlDensityToken, number>> {
  const css = tokensCss.replace(BLOCK_COMMENT, "");
  const rootProps = parseBlockCustomProperties(css, ":root");
  if (!rootProps) throw new Error(":root 블록이 없다");
  const table = new Map<string, Record<ControlDensityToken, number>>();
  for (const spec of scale) {
    const blockProps = parseMatchingCustomProperties(css, `[data-density="${spec.value}"]`);
    const merged = new Map([...rootProps, ...blockProps]);
    const row = {} as Record<ControlDensityToken, number>;
    for (const prop of CONTROL_DENSITY_TOKENS) {
      const px = resolveCssPx(prop, merged);
      if (px === null) throw new Error(`${spec.value} ${prop}을 px로 풀 수 없다`);
      row[prop] = px;
    }
    table.set(spec.value, row);
  }
  return table;
}

export function findControlDensityViolations(tokensPath: string, tokensCss: string, scale: readonly DensitySpec[]): RuleViolation[] {
  const css = tokensCss.replace(BLOCK_COMMENT, "");
  const { topLevel, mediaBlocks } = splitAtMediaBlocks(css);
  const topRules = parseCustomPropertyRules(topLevel);
  if (!topRules.some((rule) => rule.selectors.includes(":root"))) {
    return [{ path: tokensPath, rule: "조작 밀도 표 정합", detail: ":root 블록이 없다" }];
  }
  const allTiers = scale.map((spec) => spec.value);
  const rootProps = collectCascadedProps(topRules, isRootSelector);
  const violations: RuleViolation[] = [];
  const reported = new Set<string>();
  const report = (detail: string) => {
    if (reported.has(detail)) return;
    reported.add(detail);
    violations.push({ path: tokensPath, rule: "조작 밀도 표 정합", detail });
  };

  const tierMatcher = (tier: string) => (selector: string) =>
    isRootSelector(selector) || isUnconditionalDensityAny(selector) || unconditionalDensityValue(selector) === tier;

  const topTierMerged = new Map<string, Map<string, string>>();
  const resolvedByDensity = new Map<string, Map<string, number>>();
  for (const spec of scale) {
    const merged = collectCascadedProps(topRules, tierMatcher(spec.value));
    const tierDeclared = new Set<string>();
    for (const rule of topRules) {
      if (!rule.selectors.some((selector) => unconditionalDensityValue(selector) === spec.value)) continue;
      for (const key of rule.props.keys()) tierDeclared.add(key);
    }
    topTierMerged.set(spec.value, merged);
    const values = checkControlTokenValues(merged, (detail) => report(`${spec.value} ${detail}`), tierDeclared);
    resolvedByDensity.set(spec.value, values);
  }

  const checkScopedOverlays = (
    rules: readonly CustomPropertyRule[],
    baseByTier: ReadonlyMap<string, ReadonlyMap<string, string>>,
    prefix: string,
    skipDetails?: ReadonlySet<string>,
  ) => {
    for (const rule of rules) {
      for (const selector of rule.selectors) {
        if (!isScopedOrCustomSelector(selector)) continue;
        const tiers = matchingDensityTiers(selector, allTiers);
        for (const tier of tiers) {
          const base = baseByTier.get(tier);
          if (!base) continue;
          const deps = controlTokenDependencies(base);
          if (!ruleAffectsControlTokens(rule.props, deps)) continue;
          checkControlTokenValues(new Map([...base, ...rule.props]), (detail) => {
            if (!skipDetails?.has(detail)) report(`${prefix}${tier} ${detail}`);
          });
        }
      }
    }
  };

  checkScopedOverlays(topRules, topTierMerged, "");

  const compactValues = resolvedByDensity.get("compact");
  if (compactValues) {
    for (const prop of CONTROL_DENSITY_TOKENS) {
      const rootPx = resolveCssPx(prop, rootProps);
      const compactPx = compactValues.get(prop);
      if (compactPx !== undefined && rootPx !== compactPx) {
        report(`:root ${prop}: ${rootPx ?? "없음"} !== compact ${compactPx}px`);
      }
    }
  }

  checkNormalCapAndMonotonicity(resolvedByDensity, report, true);

  for (const media of mediaBlocks) {
    const mediaRules = parseCustomPropertyRules(media.body, topRules.length);
    if (mediaRules.every((rule) => rule.props.size === 0)) continue;
    const combinedRules = [...topRules, ...mediaRules];
    const mediaRootProps = collectCascadedProps(mediaRules, isRootSelector);
    const mediaRootReported = new Set<string>();
    const reportMediaRoot = (detail: string) => {
      if (mediaRootReported.has(detail)) return;
      mediaRootReported.add(detail);
      report(`${media.prelude} ${detail}`);
    };
    if (mediaRootProps.size > 0) {
      const cascadedRoot = collectCascadedProps(combinedRules, isRootSelector);
      checkControlTokenValues(cascadedRoot, reportMediaRoot);
    }
    const mediaTierMerged = new Map<string, Map<string, string>>();
    const mediaResolved = new Map<string, Map<string, number>>();
    for (const spec of scale) {
      const tierMerged = collectCascadedProps(combinedRules, tierMatcher(spec.value));
      mediaTierMerged.set(spec.value, tierMerged);
      const values = checkControlTokenValues(tierMerged, (detail) => {
        if (!mediaRootReported.has(detail)) report(`${media.prelude} ${spec.value} ${detail}`);
      });
      mediaResolved.set(spec.value, values);
    }
    checkNormalCapAndMonotonicity(mediaResolved, (detail) => report(`${media.prelude} ${detail}`), false);
    checkScopedOverlays(mediaRules, mediaTierMerged, `${media.prelude} `, mediaRootReported);
  }

  return violations;
}

export function findWindowDensityViolations(tokensPath: string, tokensCss: string, scale: readonly DensitySpec[]): RuleViolation[] {
  const css = tokensCss.replace(BLOCK_COMMENT, "");
  const rootProps = parseBlockCustomProperties(css, ":root");
  if (!rootProps) {
    return [{ path: tokensPath, rule: "창 본문 밀도 표 정합", detail: ":root 블록이 없다" }];
  }
  const violations: RuleViolation[] = [];
  const report = (detail: string) => violations.push({ path: tokensPath, rule: "창 본문 밀도 표 정합", detail });
  const resolvedByDensity = new Map<string, Map<string, number>>();

  for (const spec of scale) {
    const blockProps = parseMatchingCustomProperties(css, `[data-density="${spec.value}"]`);
    const merged = new Map([...rootProps, ...blockProps]);
    const values = new Map<string, number>();
    for (const prop of WINDOW_DENSITY_TOKENS) {
      if (!blockProps.has(prop)) {
        report(`${spec.value} ${prop}: 선언이 없다`);
        continue;
      }
      const px = resolveCssPx(prop, merged);
      if (px === null) {
        report(`${spec.value} ${prop}: px로 풀 수 없다 (${blockProps.get(prop)})`);
        continue;
      }
      values.set(prop, px);
    }
    resolvedByDensity.set(spec.value, values);
    const expectedWindowPairs: readonly (readonly [string, number])[] = [
      ["--win-colhead-h", spec.winColheadPx],
      ["--win-pad-x", spec.winPadXPx],
      ["--win-pad-xs", spec.winPadXsPx],
      ["--win-gap", spec.winGapPx],
      ["--win-chip-h", spec.winChipPx],
    ];
    for (const [prop, expectedPx] of expectedWindowPairs) {
      const actualPx = values.get(prop);
      if (actualPx !== undefined && actualPx !== expectedPx) {
        report(`${spec.value} ${prop}: CSS ${actualPx}px !== density.ts ${expectedPx}px`);
      }
    }
    const chipH = values.get("--win-chip-h");
    if (chipH !== undefined && spec.rowSubFontPx > chipH * MAX_ROW_FONT_TO_HEIGHT_RATIO) {
      report(`${spec.value} --win-chip-h: ${spec.rowSubFontPx}px > ${chipH}px * ${MAX_ROW_FONT_TO_HEIGHT_RATIO}`);
    }
    const colheadH = values.get("--win-colhead-h");
    if (colheadH !== undefined && spec.rowSubFontPx > colheadH * MAX_ROW_FONT_TO_HEIGHT_RATIO) {
      report(`${spec.value} --win-colhead-h: ${spec.rowSubFontPx}px > ${colheadH}px * ${MAX_ROW_FONT_TO_HEIGHT_RATIO}`);
    }
  }

  const compactValues = resolvedByDensity.get("compact");
  if (compactValues) {
    for (const prop of WINDOW_DENSITY_TOKENS) {
      const rootPx = resolveCssPx(prop, rootProps);
      const compactPx = compactValues.get(prop);
      if (compactPx !== undefined && rootPx !== compactPx) {
        report(`:root ${prop}: ${rootPx ?? "없음"} !== compact ${compactPx}px`);
      }
    }
  }

  for (let index = 1; index < scale.length; index += 1) {
    const prevSpec = scale[index - 1]!;
    const nextSpec = scale[index]!;
    const prev = resolvedByDensity.get(prevSpec.value);
    const next = resolvedByDensity.get(nextSpec.value);
    if (!prev || !next) continue;
    for (const prop of WINDOW_DENSITY_TOKENS) {
      const prevPx = prev.get(prop);
      const nextPx = next.get(prop);
      if (prevPx === undefined || nextPx === undefined) continue;
      const strict = prop === "--win-colhead-h" || prop === "--win-chip-h";
      if (strict ? nextPx <= prevPx : nextPx < prevPx) {
        report(`${prevSpec.value}→${nextSpec.value} ${prop}: ${prevPx}px ${strict ? ">=" : ">"} ${nextPx}px`);
      }
    }
  }

  return violations;
}

export function findDensityScaleViolations(tokensPath: string, tokensCss: string, scale: readonly DensitySpec[]): RuleViolation[] {
  const css = tokensCss.replace(BLOCK_COMMENT, "");
  const rootProps = parseBlockCustomProperties(css, ":root");
  if (!rootProps) {
    return [{ path: tokensPath, rule: "밀도 표 정합", detail: ":root 블록이 없다" }];
  }
  const violations: RuleViolation[] = [];
  const report = (detail: string) => violations.push({ path: tokensPath, rule: "밀도 표 정합", detail });

  for (const spec of scale) {
    if (!ALLOWED_FONT_SIZES_PX.includes(spec.rowFontPx)) report(`${spec.value} rowFontPx: 허용 밖 ${spec.rowFontPx}px`);
    if (!ALLOWED_FONT_SIZES_PX.includes(spec.rowSubFontPx)) report(`${spec.value} rowSubFontPx: 허용 밖 ${spec.rowSubFontPx}px`);

    const heights: readonly [string, number][] = [
      ["--row-h", spec.listRowPx],
      ["--tape-row-h", spec.tapeRowPx],
      ["--mw-row-h", spec.ladderRowPx],
    ];
    for (const [label, heightPx] of heights) {
      if (spec.rowFontPx > heightPx * MAX_ROW_FONT_TO_HEIGHT_RATIO) {
        report(`${spec.value} ${label}: ${spec.rowFontPx}px > ${heightPx}px * ${MAX_ROW_FONT_TO_HEIGHT_RATIO}`);
      }
    }

    const stepFont = resolveCssPx(`--fs-row-${spec.step}`, rootProps);
    if (stepFont !== spec.rowFontPx) report(`--fs-row-${spec.step}: ${stepFont ?? "없음"} !== ${spec.rowFontPx}px`);
    const stepSubFont = resolveCssPx(`--fs-row-sub-${spec.step}`, rootProps);
    if (stepSubFont !== spec.rowSubFontPx) report(`--fs-row-sub-${spec.step}: ${stepSubFont ?? "없음"} !== ${spec.rowSubFontPx}px`);

    const blockProps = parseBlockCustomProperties(css, `[data-density="${spec.value}"]`);
    if (!blockProps) {
      report(`[data-density="${spec.value}"] 블록이 없다`);
      continue;
    }
    const merged = new Map([...rootProps, ...blockProps]);
    const expected: readonly [string, number][] = [
      ["--row-h", spec.listRowPx],
      ["--row-h-sm", spec.tapeRowPx],
      ["--tape-row-h", spec.tapeRowPx],
      ["--fs-row", spec.rowFontPx],
      ["--fs-row-sub", spec.rowSubFontPx],
    ];
    for (const [prop, px] of expected) {
      const actual = resolveCssPx(prop, merged);
      if (actual !== px) report(`${spec.value} ${prop}: ${actual ?? "없음"} !== ${px}px`);
    }
  }
  return violations;
}

export function findLadderScaleViolations(marketWindowPath: string, marketWindowCss: string, tokensCss: string, scale: readonly DensitySpec[]): RuleViolation[] {
  const tokensClean = tokensCss.replace(BLOCK_COMMENT, "");
  const rootProps = parseBlockCustomProperties(tokensClean, ":root");
  if (!rootProps) {
    return [{ path: marketWindowPath, rule: "호가 밀도 표 정합", detail: "tokens.css에 :root 블록이 없다" }];
  }
  const marketClean = marketWindowCss.replace(BLOCK_COMMENT, "");
  const baseProps = parseBlockCustomProperties(marketClean, ".bk, .od");
  if (!baseProps) {
    return [{ path: marketWindowPath, rule: "호가 밀도 표 정합", detail: ".bk, .od 블록이 없다" }];
  }
  const violations: RuleViolation[] = [];
  const report = (detail: string) => violations.push({ path: marketWindowPath, rule: "호가 밀도 표 정합", detail });

  for (const spec of scale) {
    const selector = spec.value === "normal" ? ".bk, .od" : `.bk[data-ladder-density=${spec.value}], .od[data-ladder-density=${spec.value}]`;
    const blockProps = spec.value === "normal" ? baseProps : parseBlockCustomProperties(marketClean, selector);
    if (!blockProps) {
      report(`${selector} 블록이 없다`);
      continue;
    }
    if (blockProps.get("--mw-row-fs") !== `var(--fs-row-${spec.step})`) {
      report(`${spec.value} --mw-row-fs: ${blockProps.get("--mw-row-fs") ?? "없음"} !== var(--fs-row-${spec.step})`);
    }
    if (blockProps.get("--mw-card-fs") !== `var(--fs-row-sub-${spec.step})`) {
      report(`${spec.value} --mw-card-fs: ${blockProps.get("--mw-card-fs") ?? "없음"} !== var(--fs-row-sub-${spec.step})`);
    }
    const merged = new Map([...rootProps, ...baseProps, ...blockProps]);
    const expected: readonly [string, number][] = [
      ["--mw-row-h", spec.ladderRowPx],
      ["--mw-row-fs", spec.rowFontPx],
      ["--mw-card-fs", spec.rowSubFontPx],
    ];
    for (const [prop, px] of expected) {
      const actual = resolveCssPx(prop, merged);
      if (actual !== px) report(`${spec.value} ${prop}: ${actual ?? "없음"} !== ${px}px`);
    }
  }
  return violations;
}
