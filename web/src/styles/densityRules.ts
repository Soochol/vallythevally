import type { DensitySpec } from "../persist/density";
import {
  type ComplexSelector,
  type CompoundSelector,
  type CssRule,
  type ElementState,
  type SimpleSelector,
  collectCascadedProps,
  groupMediaRules,
  matchesCompound,
  parseStylesheet,
  pseudoKey,
  resolveCssPx,
  tokenDependencies,
} from "./cssCascade";
import { ALLOWED_FONT_SIZES_PX, type RuleViolation } from "./styleRules";

export const MAX_ROW_FONT_TO_HEIGHT_RATIO = 0.8;
export const MIN_CONTROL_TARGET_PX = 24;

export const CONTROL_HEIGHT_TOKENS = ["--ctl-s", "--ctl-m", "--ctl-l"] as const;

export const CONTROL_DENSITY_TOKENS = [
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
export type ControlToken = (typeof CONTROL_HEIGHT_TOKENS)[number] | ControlDensityToken;
const CONTROL_TOKENS: readonly ControlToken[] = [...CONTROL_HEIGHT_TOKENS, ...CONTROL_DENSITY_TOKENS];

export const WINDOW_DENSITY_TOKENS = [
  "--win-colhead-h",
  "--win-pad-x",
  "--win-pad-xs",
  "--win-gap",
  "--win-chip-h",
] as const;

const CONTROL_TARGET_TOKENS = [...CONTROL_HEIGHT_TOKENS, "--ctrl-row"] as const;
const CONTROL_FONT_TOKENS = ["--ctrl-fs-sub", "--ctrl-fs-s", "--ctrl-fs-b", "--ctrl-fs-m"] as const;
const CONTROL_STRICT_MONOTONIC_TOKENS = ["--ctrl-row", "--ctrl-gap-s", "--ctrl-gap", "--ctrl-pad-x", "--ctrl-pad", "--ctrl-dlg-pad"] as const;
const CONTROL_FONT_HEIGHT_PAIRS: readonly [string, string][] = [
  ["--ctrl-fs-sub", "--ctl-s"],
  ["--ctrl-fs-s", "--ctl-s"],
  ["--ctrl-fs-b", "--ctl-m"],
  ["--ctrl-fs-m", "--ctl-l"],
  ["--ctrl-fs-b", "--ctrl-row"],
];
const CONTROL_TIERS = ["micro", "ultra", "compact", "normal"] as const;
const CONTROL_SHARED_TIERS: readonly (readonly [tier: string, sameAs: string])[] = [["nano", "micro"], ["spacious", "normal"]];
const MIN_WIN_CHIP_PX = 14;
const DENSITY_ROW_HEIGHT_TOKENS = ["--row-h", "--row-h-sm", "--tape-row-h"] as const;
const DENSITY_ROW_FONT_TOKENS = ["--fs-row", "--fs-row-sub"] as const;
const UNKNOWN_DENSITY_SENTINEL = "__unknown_density__";
const MAX_COMBINED_PREDICATE_AXES = 4;

interface RootEnv {
  readonly attrs: ReadonlyMap<string, string>;
  readonly classes: ReadonlySet<string>;
  readonly ids: ReadonlySet<string>;
  readonly pseudos: ReadonlySet<string>;
}

type PredicateAxis =
  | { readonly kind: "attr"; readonly name: string; readonly values: readonly (string | null)[] }
  | { readonly kind: "class"; readonly name: string }
  | { readonly kind: "id"; readonly name: string }
  | { readonly kind: "pseudo"; readonly key: string };

const EMPTY_ROOT_ENV: RootEnv = { attrs: new Map(), classes: new Set(), ids: new Set(), pseudos: new Set() };

function rootElement(tier: string | null, env: RootEnv = EMPTY_ROOT_ENV): ElementState {
  const attrs = new Map(env.attrs);
  if (tier !== null) attrs.set("data-density", tier);
  else attrs.delete("data-density");
  return { tag: "html", isRoot: true, attrs, classes: env.classes, ids: env.ids, pseudos: env.pseudos };
}

function matchesRootSelector(selector: ComplexSelector, tier: string | null, env: RootEnv = EMPTY_ROOT_ENV): boolean {
  return selector.compounds.length === 1 && matchesCompound(selector.compounds[0]!, rootElement(tier, env));
}

function isPositiveTierSelector(selector: ComplexSelector, tier: string): boolean {
  return (
    matchesRootSelector(selector, tier, EMPTY_ROOT_ENV) &&
    !matchesRootSelector(selector, null, EMPTY_ROOT_ENV) &&
    !matchesRootSelector(selector, UNKNOWN_DENSITY_SENTINEL, EMPTY_ROOT_ENV)
  );
}

function hasRootRule(rules: readonly CssRule[]): boolean {
  return rules.some((rule) => rule.selectors.some((selector) => matchesRootSelector(selector, null, EMPTY_ROOT_ENV)));
}

function ruleTouchesDeps(props: ReadonlyMap<string, string>, deps: ReadonlySet<string>): boolean {
  for (const key of props.keys()) {
    if (deps.has(key)) return true;
  }
  return false;
}

function compoundReferencesRootOrDensity(compound: CompoundSelector): boolean {
  for (const part of compound.parts) {
    if ((part.kind === "type" && part.name === "html") || (part.kind === "attr" && part.name === "data-density")) return true;
    if (part.kind === "pseudo-class" && (part.name === "root" || part.args?.some((arg) => arg.compounds.some(compoundReferencesRootOrDensity)))) return true;
  }
  return false;
}

function compoundRequiresRoot(compound: CompoundSelector): boolean {
  return compound.parts.some((part) => (part.kind === "type" && part.name === "html") || (part.kind === "pseudo-class" && part.name === "root"));
}

function compoundHasDescendantSubject(compound: CompoundSelector): boolean {
  for (const part of compound.parts) {
    if (part.kind === "class" || part.kind === "id" || (part.kind === "type" && part.name !== "html")) return true;
    if (part.kind === "pseudo-class" && (part.name === "is" || part.name === "where") && part.args?.some((arg) => arg.compounds.length === 1 && compoundHasDescendantSubject(arg.compounds[0]!))) {
      return true;
    }
  }
  return false;
}

function isDescendantSelector(selector: ComplexSelector): boolean {
  if (selector.compounds.length > 1) return true;
  const only = selector.compounds[0];
  return only !== undefined && !compoundRequiresRoot(only) && compoundHasDescendantSubject(only);
}

function matchesDescendantSelector(selector: ComplexSelector, rootEl: ElementState, descEl: ElementState): boolean {
  if (!isDescendantSelector(selector)) return false;
  const lastIndex = selector.compounds.length - 1;
  if (!matchesCompound(selector.compounds[lastIndex]!, descEl)) return false;
  for (let index = 0; index < lastIndex; index += 1) {
    const ancestor = selector.compounds[index]!;
    const combinator = selector.combinators[index];
    if (index > 0 && compoundRequiresRoot(ancestor)) return false;
    if ((combinator === "+" || combinator === "~") && compoundRequiresRoot(ancestor)) return false;
    if (compoundReferencesRootOrDensity(ancestor) || (!compoundHasDescendantSubject(ancestor) && ancestor.parts.some((part) => part.kind === "attr"))) {
      if (!matchesCompound(ancestor, rootEl)) return false;
    }
  }
  return true;
}

function sampleAttrValue(part: Extract<SimpleSelector, { kind: "attr" }>): string {
  return part.op === null || !part.value ? "1" : part.value;
}

function collectCompoundPredicates(
  compound: CompoundSelector,
  attrValues: Map<string, Set<string>>,
  classes: Set<string>,
  ids: Set<string>,
  pseudos: Set<string>,
): void {
  for (const part of compound.parts) {
    if (part.kind === "attr" && part.name !== "data-density") {
      const bucket = attrValues.get(part.name) ?? new Set<string>();
      bucket.add(sampleAttrValue(part));
      attrValues.set(part.name, bucket);
    } else if (part.kind === "class") {
      classes.add(part.name);
    } else if (part.kind === "id") {
      ids.add(part.name);
    } else if (part.kind === "pseudo-class" && part.name !== "root") {
      if (part.args) {
        for (const arg of part.args) {
          for (const nested of arg.compounds) collectCompoundPredicates(nested, attrValues, classes, ids, pseudos);
        }
      } else {
        pseudos.add(pseudoKey(part));
      }
    }
  }
}

function rootEnvsForRules(rules: readonly CssRule[], deps: ReadonlySet<string>): RootEnv[] {
  const attrValues = new Map<string, Set<string>>();
  const classes = new Set<string>();
  const ids = new Set<string>();
  const pseudos = new Set<string>();

  for (const rule of rules) {
    if (!ruleTouchesDeps(rule.props, deps)) continue;
    for (const selector of rule.selectors) {
      if (selector.compounds.length === 1 && isDescendantSelector(selector)) continue;
      const candidate = selector.compounds[0];
      if (!candidate || candidate.parts.some((part) => part.kind === "type" && part.name !== "html")) continue;
      collectCompoundPredicates(candidate, attrValues, classes, ids, pseudos);
    }
  }

  const axes: PredicateAxis[] = [
    ...[...attrValues.entries()].map(([name, values]) => ({ kind: "attr", name, values: [null, ...values] }) as const),
    ...[...classes].map((name) => ({ kind: "class", name }) as const),
    ...[...ids].map((name) => ({ kind: "id", name }) as const),
    ...[...pseudos].map((key) => ({ kind: "pseudo", key }) as const),
  ];
  if (axes.length === 0) return [];

  const withAxis = (base: RootEnv, axis: PredicateAxis, choice: string | boolean | null): RootEnv => {
    const attrs = new Map(base.attrs);
    const nextClasses = new Set(base.classes);
    const nextIds = new Set(base.ids);
    const nextPseudos = new Set(base.pseudos);
    if (axis.kind === "attr") {
      if (typeof choice === "string") attrs.set(axis.name, choice);
      else attrs.delete(axis.name);
    } else if (axis.kind === "class" && choice === true) nextClasses.add(axis.name);
    else if (axis.kind === "id" && choice === true) nextIds.add(axis.name);
    else if (axis.kind === "pseudo" && choice === true) nextPseudos.add(axis.key);
    return { attrs, classes: nextClasses, ids: nextIds, pseudos: nextPseudos };
  };

  if (axes.length <= MAX_COMBINED_PREDICATE_AXES) {
    let envs: RootEnv[] = [EMPTY_ROOT_ENV];
    for (const axis of axes) {
      const choices: readonly (string | boolean | null)[] = axis.kind === "attr" ? axis.values : [false, true];
      envs = envs.flatMap((env) => choices.map((choice) => withAxis(env, axis, choice)));
    }
    return envs.slice(1);
  }

  return axes.flatMap((axis) =>
    axis.kind === "attr"
      ? axis.values.filter((v): v is string => v !== null).map((value) => withAxis(EMPTY_ROOT_ENV, axis, value))
      : [withAxis(EMPTY_ROOT_ENV, axis, true)],
  );
}

function elementKey(el: ElementState): string {
  const attrs = [...el.attrs.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `[${k}=${v}]`).join("");
  return `${el.tag}${[...el.ids].sort().map((i) => `#${i}`).join("")}${[...el.classes].sort().map((c) => `.${c}`).join("")}${attrs}${[...el.pseudos].sort().join("")}`;
}

function elementFromDescendantCompound(compound: CompoundSelector): ElementState[] {
  const baseTag = compound.parts.find((part): part is Extract<SimpleSelector, { kind: "type" }> => part.kind === "type" && part.name !== "html")?.name ?? "div";
  const attrs = new Map<string, string>();
  const classes = new Set<string>();
  const ids = new Set<string>();
  const pseudos = new Set<string>();
  const branches: CompoundSelector[] = [];

  for (const part of compound.parts) {
    if (part.kind === "attr" && part.name !== "data-density") attrs.set(part.name, sampleAttrValue(part));
    else if (part.kind === "class") classes.add(part.name);
    else if (part.kind === "id") ids.add(part.name);
    else if (part.kind === "pseudo-class") {
      if (part.name === "is" || part.name === "where") {
        for (const arg of part.args ?? []) {
          if (arg.compounds.length === 1 && !compoundRequiresRoot(arg.compounds[0]!) && compoundHasDescendantSubject(arg.compounds[0]!)) {
            branches.push(arg.compounds[0]!);
          }
        }
      } else if (part.name !== "root" && part.name !== "not") {
        pseudos.add(pseudoKey(part));
      }
    }
  }

  if (branches.length === 0) return [{ tag: baseTag, isRoot: false, attrs, classes, ids, pseudos }];
  return branches.flatMap((branch) =>
    elementFromDescendantCompound(branch).map((nested) => ({
      tag: nested.tag !== "div" ? nested.tag : baseTag,
      isRoot: false,
      attrs: new Map([...attrs, ...nested.attrs]),
      classes: new Set([...classes, ...nested.classes]),
      ids: new Set([...ids, ...nested.ids]),
      pseudos: new Set([...pseudos, ...nested.pseudos]),
    })),
  );
}

function descendantTargetsForRules(rules: readonly CssRule[], deps: ReadonlySet<string>): ElementState[] {
  const seen = new Map<string, ElementState>();
  for (const rule of rules) {
    if (!ruleTouchesDeps(rule.props, deps)) continue;
    for (const selector of rule.selectors) {
      if (!isDescendantSelector(selector)) continue;
      for (const el of elementFromDescendantCompound(selector.compounds[selector.compounds.length - 1]!)) {
        const key = elementKey(el);
        if (!seen.has(key)) seen.set(key, el);
      }
    }
  }
  return [...seen.values()];
}

function checkControlTokenValues(
  merged: ReadonlyMap<string, string>,
  report: (detail: string) => void,
  required?: ReadonlySet<string>,
): Map<string, number> {
  const values = new Map<string, number>();
  const resolve = (prop: ControlToken) => {
    const px = resolveCssPx(prop, merged);
    if (px === null) report(`${prop}: px로 풀 수 없다 (${merged.get(prop)})`);
    else values.set(prop, px);
  };
  CONTROL_HEIGHT_TOKENS.forEach(resolve);
  for (const prop of CONTROL_DENSITY_TOKENS) {
    if (required && !required.has(prop)) report(`${prop}: 선언이 없다`);
    else resolve(prop);
  }
  for (const prop of CONTROL_FONT_TOKENS) {
    const px = values.get(prop);
    if (px !== undefined && !ALLOWED_FONT_SIZES_PX.includes(px)) report(`${prop}: 허용 밖 ${px}px`);
  }
  for (const prop of CONTROL_TARGET_TOKENS) {
    const px = values.get(prop);
    if (px !== undefined && px < MIN_CONTROL_TARGET_PX) report(`${prop}: ${px}px < ${MIN_CONTROL_TARGET_PX}px`);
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

function checkSharedTiersAndMonotonicity(
  resolvedByDensity: ReadonlyMap<string, ReadonlyMap<string, number>>,
  report: (detail: string) => void,
  strictMonotonic: boolean,
): void {
  for (const [tier, sameAs] of CONTROL_SHARED_TIERS) {
    const tierValues = resolvedByDensity.get(tier);
    const sharedValues = resolvedByDensity.get(sameAs);
    if (!tierValues || !sharedValues) continue;
    for (const prop of CONTROL_TOKENS) {
      const expected = sharedValues.get(prop);
      const actual = tierValues.get(prop);
      if (expected !== undefined && actual !== undefined && actual !== expected) {
        report(`${tier} ${prop}: ${actual}px !== ${sameAs} ${expected}px`);
      }
    }
  }
  for (let index = 1; index < CONTROL_TIERS.length; index += 1) {
    const prevName = CONTROL_TIERS[index - 1]!;
    const nextName = CONTROL_TIERS[index]!;
    const prev = resolvedByDensity.get(prevName);
    const next = resolvedByDensity.get(nextName);
    if (!prev || !next) continue;
    for (const prop of CONTROL_HEIGHT_TOKENS) {
      const prevPx = prev.get(prop);
      const nextPx = next.get(prop);
      if (prevPx !== undefined && nextPx !== undefined && nextPx !== prevPx) report(`${prevName}→${nextName} ${prop}: 고정 높이 ${prevPx}px !== ${nextPx}px`);
    }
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

function createReporter(path: string, rule: string): { violations: RuleViolation[]; report: (detail: string) => void } {
  const violations: RuleViolation[] = [];
  const reported = new Set<string>();
  const report = (detail: string) => {
    if (reported.has(detail)) return;
    reported.add(detail);
    violations.push({ path, rule, detail });
  };
  return { violations, report };
}

export function parseControlDensityTable(tokensCss: string, scale: readonly DensitySpec[]): Map<string, Record<ControlToken, number>> {
  const { topRules } = groupMediaRules(parseStylesheet(tokensCss));
  if (!hasRootRule(topRules)) throw new Error(":root 블록이 없다");
  const table = new Map<string, Record<ControlToken, number>>();
  for (const spec of scale) {
    const merged = collectCascadedProps(topRules, (selector) => matchesRootSelector(selector, spec.value, EMPTY_ROOT_ENV));
    const row = {} as Record<ControlToken, number>;
    for (const prop of CONTROL_TOKENS) {
      const px = resolveCssPx(prop, merged);
      if (px === null) throw new Error(`${spec.value} ${prop}을 px로 풀 수 없다`);
      row[prop] = px;
    }
    table.set(spec.value, row);
  }
  return table;
}

export function findControlDensityViolations(tokensPath: string, tokensCss: string, scale: readonly DensitySpec[]): RuleViolation[] {
  const { topRules, mediaGroups } = groupMediaRules(parseStylesheet(tokensCss));
  if (!hasRootRule(topRules)) {
    return [{ path: tokensPath, rule: "조작 밀도 표 정합", detail: ":root 블록이 없다" }];
  }
  const { violations, report } = createReporter(tokensPath, "조작 밀도 표 정합");

  const evaluateContext = (
    activeRules: readonly CssRule[],
    prefix: string,
    strictMonotonic: boolean,
    checkRequired: boolean,
    skipDetails?: ReadonlySet<string>,
  ): Map<string, Map<string, number>> => {
    const resolvedByDensity = new Map<string, Map<string, number>>();
    for (const spec of scale) {
      const merged = collectCascadedProps(activeRules, (selector) => matchesRootSelector(selector, spec.value, EMPTY_ROOT_ENV));
      let tierDeclared: Set<string> | undefined;
      if (checkRequired) {
        tierDeclared = new Set<string>();
        for (const rule of activeRules) {
          if (rule.selectors.some((selector) => isPositiveTierSelector(selector, spec.value))) {
            for (const key of rule.props.keys()) tierDeclared.add(key);
          }
        }
      }
      resolvedByDensity.set(
        spec.value,
        checkControlTokenValues(merged, (detail) => { if (!skipDetails?.has(detail)) report(`${prefix}${spec.value} ${detail}`); }, tierDeclared),
      );
    }
    checkSharedTiersAndMonotonicity(resolvedByDensity, (detail) => report(`${prefix}${detail}`), strictMonotonic);

    const deps = tokenDependencies(activeRules, CONTROL_TOKENS);
    const extraRootEnvs = rootEnvsForRules(activeRules, deps);
    for (const env of extraRootEnvs) {
      const envResolved = new Map<string, Map<string, number>>();
      for (const spec of scale) {
        const merged = collectCascadedProps(activeRules, (selector) => matchesRootSelector(selector, spec.value, env));
        envResolved.set(spec.value, checkControlTokenValues(merged, (detail) => { if (!skipDetails?.has(detail)) report(`${prefix}${spec.value} ${detail}`); }));
      }
      checkSharedTiersAndMonotonicity(envResolved, (detail) => report(`${prefix}${detail}`), strictMonotonic);
    }

    for (const descEl of descendantTargetsForRules(activeRules, deps)) {
      for (const env of [EMPTY_ROOT_ENV, ...extraRootEnvs]) {
        const descResolved = new Map<string, Map<string, number>>();
        for (const spec of scale) {
          const rootEl = rootElement(spec.value, env);
          const rootMerged = collectCascadedProps(activeRules, (selector) => matchesRootSelector(selector, spec.value, env));
          const descMerged = collectCascadedProps(activeRules, (selector) => matchesDescendantSelector(selector, rootEl, descEl), rootMerged);
          descResolved.set(spec.value, checkControlTokenValues(descMerged, (detail) => { if (!skipDetails?.has(detail)) report(`${prefix}${spec.value} ${detail}`); }));
        }
        checkSharedTiersAndMonotonicity(descResolved, (detail) => report(`${prefix}${detail}`), false);
      }
    }

    return resolvedByDensity;
  };

  const resolvedTop = evaluateContext(topRules, "", true, true);
  const rootProps = collectCascadedProps(topRules, (selector) => matchesRootSelector(selector, null, EMPTY_ROOT_ENV));
  const compactValues = resolvedTop.get("compact");
  if (compactValues) {
    for (const prop of CONTROL_TOKENS) {
      const rootPx = resolveCssPx(prop, rootProps);
      const compactPx = compactValues.get(prop);
      if (compactPx !== undefined && rootPx !== compactPx) report(`:root ${prop}: ${rootPx ?? "없음"} !== compact ${compactPx}px`);
    }
  }

  for (const [prelude, mediaRules] of mediaGroups) {
    if (mediaRules.every((rule) => rule.props.size === 0)) continue;
    const combinedRules = [...topRules, ...mediaRules];
    const mediaRootProps = collectCascadedProps(mediaRules, (selector) => matchesRootSelector(selector, null, EMPTY_ROOT_ENV));
    const mediaRootReported = new Set<string>();
    if (mediaRootProps.size > 0) {
      const cascadedRoot = collectCascadedProps(combinedRules, (selector) => matchesRootSelector(selector, null, EMPTY_ROOT_ENV));
      checkControlTokenValues(cascadedRoot, (detail) => {
        if (mediaRootReported.has(detail)) return;
        mediaRootReported.add(detail);
        report(`${prelude} ${detail}`);
      });
    }
    evaluateContext(combinedRules, `${prelude} `, false, false, mediaRootReported);
  }

  return violations;
}

function checkWindowMonotonicity(
  scale: readonly DensitySpec[],
  resolvedByDensity: ReadonlyMap<string, ReadonlyMap<string, number>>,
  report: (detail: string) => void,
  strictColsAndChips: boolean,
): void {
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
      const strict = strictColsAndChips && (prop === "--win-colhead-h" || (prop === "--win-chip-h" && nextPx > MIN_WIN_CHIP_PX));
      if (strict ? nextPx <= prevPx : nextPx < prevPx) {
        report(`${prevSpec.value}→${nextSpec.value} ${prop}: ${prevPx}px ${strict ? ">=" : ">"} ${nextPx}px`);
      }
    }
  }
}

export function findWindowDensityViolations(tokensPath: string, tokensCss: string, scale: readonly DensitySpec[]): RuleViolation[] {
  const { topRules, mediaGroups } = groupMediaRules(parseStylesheet(tokensCss));
  if (!hasRootRule(topRules)) {
    return [{ path: tokensPath, rule: "창 본문 밀도 표 정합", detail: ":root 블록이 없다" }];
  }
  const { violations, report } = createReporter(tokensPath, "창 본문 밀도 표 정합");
  const rootProps = collectCascadedProps(topRules, (selector) => matchesRootSelector(selector, null, EMPTY_ROOT_ENV));
  const resolvedByDensity = new Map<string, Map<string, number>>();

  for (const spec of scale) {
    const merged = collectCascadedProps(topRules, (selector) => matchesRootSelector(selector, spec.value, EMPTY_ROOT_ENV));
    const tierDeclared = new Set<string>();
    for (const rule of topRules) {
      if (rule.selectors.some((selector) => isPositiveTierSelector(selector, spec.value))) {
        for (const key of rule.props.keys()) tierDeclared.add(key);
      }
    }
    const values = new Map<string, number>();
    for (const prop of WINDOW_DENSITY_TOKENS) {
      if (!tierDeclared.has(prop)) {
        report(`${spec.value} ${prop}: 선언이 없다`);
        continue;
      }
      const px = resolveCssPx(prop, merged);
      if (px === null) {
        report(`${spec.value} ${prop}: px로 풀 수 없다 (${merged.get(prop)})`);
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
      if (actualPx !== undefined && actualPx !== expectedPx) report(`${spec.value} ${prop}: CSS ${actualPx}px !== density.ts ${expectedPx}px`);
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
      if (compactPx !== undefined && rootPx !== compactPx) report(`:root ${prop}: ${rootPx ?? "없음"} !== compact ${compactPx}px`);
    }
  }

  checkWindowMonotonicity(scale, resolvedByDensity, report, true);

  for (const [prelude, mediaRules] of mediaGroups) {
    const combinedRules = [...topRules, ...mediaRules];
    const windowDeps = tokenDependencies(combinedRules, [...WINDOW_DENSITY_TOKENS, "--fs-row-sub"]);
    if (!mediaRules.some((rule) => ruleTouchesDeps(rule.props, windowDeps))) continue;
    const mediaResolved = new Map<string, Map<string, number>>();
    for (const spec of scale) {
      const merged = collectCascadedProps(combinedRules, (selector) => matchesRootSelector(selector, spec.value, EMPTY_ROOT_ENV));
      const values = new Map<string, number>();
      for (const prop of WINDOW_DENSITY_TOKENS) {
        const px = resolveCssPx(prop, merged);
        if (px === null) report(`${prelude} ${spec.value} ${prop}: px로 풀 수 없다 (${merged.get(prop)})`);
        else values.set(prop, px);
      }
      mediaResolved.set(spec.value, values);
      const subFontPx = resolveCssPx("--fs-row-sub", merged) ?? spec.rowSubFontPx;
      const chipH = values.get("--win-chip-h");
      if (chipH !== undefined && subFontPx > chipH * MAX_ROW_FONT_TO_HEIGHT_RATIO) {
        report(`${prelude} ${spec.value} --win-chip-h: ${subFontPx}px > ${chipH}px * ${MAX_ROW_FONT_TO_HEIGHT_RATIO}`);
      }
      const colheadH = values.get("--win-colhead-h");
      if (colheadH !== undefined && subFontPx > colheadH * MAX_ROW_FONT_TO_HEIGHT_RATIO) {
        report(`${prelude} ${spec.value} --win-colhead-h: ${subFontPx}px > ${colheadH}px * ${MAX_ROW_FONT_TO_HEIGHT_RATIO}`);
      }
    }
    checkWindowMonotonicity(scale, mediaResolved, (detail) => report(`${prelude} ${detail}`), false);
  }

  return violations;
}

const isAllowedRowFontPx = (px: number): boolean => px === 11 || ALLOWED_FONT_SIZES_PX.includes(px);

export function findDensityScaleViolations(tokensPath: string, tokensCss: string, scale: readonly DensitySpec[]): RuleViolation[] {
  const { topRules, mediaGroups } = groupMediaRules(parseStylesheet(tokensCss));
  if (!hasRootRule(topRules)) {
    return [{ path: tokensPath, rule: "밀도 표 정합", detail: ":root 블록이 없다" }];
  }
  const { violations, report } = createReporter(tokensPath, "밀도 표 정합");
  const rootProps = collectCascadedProps(topRules, (selector) => matchesRootSelector(selector, null, EMPTY_ROOT_ENV));

  for (const spec of scale) {
    if (!isAllowedRowFontPx(spec.rowFontPx)) report(`${spec.value} rowFontPx: 허용 밖 ${spec.rowFontPx}px`);
    if (!isAllowedRowFontPx(spec.rowSubFontPx)) report(`${spec.value} rowSubFontPx: 허용 밖 ${spec.rowSubFontPx}px`);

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

    if (!topRules.some((rule) => rule.selectors.some((selector) => isPositiveTierSelector(selector, spec.value)))) {
      report(`[data-density="${spec.value}"] 블록이 없다`);
      continue;
    }
    const merged = collectCascadedProps(topRules, (selector) => matchesRootSelector(selector, spec.value, EMPTY_ROOT_ENV));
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

  for (const [prelude, mediaRules] of mediaGroups) {
    const combinedRules = [...topRules, ...mediaRules];
    const rowDeps = tokenDependencies(combinedRules, [...DENSITY_ROW_HEIGHT_TOKENS, ...DENSITY_ROW_FONT_TOKENS]);
    if (!mediaRules.some((rule) => ruleTouchesDeps(rule.props, rowDeps))) continue;
    const overriddenHeights = new Set<string>();
    for (const rule of mediaRules) {
      for (const prop of DENSITY_ROW_HEIGHT_TOKENS) {
        if (rule.props.has(prop)) overriddenHeights.add(prop);
      }
    }
    for (const spec of scale) {
      const merged = collectCascadedProps(combinedRules, (selector) => matchesRootSelector(selector, spec.value, EMPTY_ROOT_ENV));
      for (const fontProp of DENSITY_ROW_FONT_TOKENS) {
        const fontPx = resolveCssPx(fontProp, merged);
        if (fontPx === null) report(`${prelude} ${spec.value} ${fontProp}: px로 풀 수 없다 (${merged.get(fontProp)})`);
        else if (!isAllowedRowFontPx(fontPx)) report(`${prelude} ${spec.value} ${fontProp}: 허용 밖 ${fontPx}px`);
      }
      const rowFontPx = resolveCssPx("--fs-row", merged) ?? spec.rowFontPx;
      for (const heightProp of overriddenHeights) {
        const heightPx = resolveCssPx(heightProp, merged);
        if (heightPx === null) report(`${prelude} ${spec.value} ${heightProp}: px로 풀 수 없다 (${merged.get(heightProp)})`);
        else if (rowFontPx > heightPx * MAX_ROW_FONT_TO_HEIGHT_RATIO) {
          report(`${prelude} ${spec.value} ${heightProp}: ${rowFontPx}px > ${heightPx}px * ${MAX_ROW_FONT_TO_HEIGHT_RATIO}`);
        }
      }
    }
  }

  return violations;
}

function ladderElement(className: "bk" | "od", tier: string | null): ElementState {
  const attrs = new Map<string, string>();
  if (tier !== null) attrs.set("data-ladder-density", tier);
  return { tag: "div", isRoot: false, attrs, classes: new Set([className]), ids: new Set(), pseudos: new Set() };
}

function matchesLadderSelector(selector: ComplexSelector, className: "bk" | "od", tier: string | null): boolean {
  return selector.compounds.length === 1 && matchesCompound(selector.compounds[0]!, ladderElement(className, tier));
}

export function findLadderScaleViolations(marketWindowPath: string, marketWindowCss: string, tokensCss: string, scale: readonly DensitySpec[]): RuleViolation[] {
  const { topRules: tokenRules } = groupMediaRules(parseStylesheet(tokensCss));
  if (!hasRootRule(tokenRules)) {
    return [{ path: marketWindowPath, rule: "호가 밀도 표 정합", detail: "tokens.css에 :root 블록이 없다" }];
  }
  const rootProps = collectCascadedProps(tokenRules, (selector) => matchesRootSelector(selector, null, EMPTY_ROOT_ENV));
  const { topRules: marketRules } = groupMediaRules(parseStylesheet(marketWindowCss));
  const hasBase =
    marketRules.some((rule) => rule.selectors.some((selector) => matchesLadderSelector(selector, "bk", null))) &&
    marketRules.some((rule) => rule.selectors.some((selector) => matchesLadderSelector(selector, "od", null)));
  if (!hasBase) {
    return [{ path: marketWindowPath, rule: "호가 밀도 표 정합", detail: ".bk, .od 블록이 없다" }];
  }
  const { violations, report } = createReporter(marketWindowPath, "호가 밀도 표 정합");

  for (const spec of scale) {
    const tier = spec.value === "normal" ? null : spec.value;
    const selectorLabel = spec.value === "normal" ? ".bk, .od" : `.bk[data-ladder-density=${spec.value}], .od[data-ladder-density=${spec.value}]`;
    const hasTier =
      spec.value === "normal" ||
      (marketRules.some((rule) => rule.selectors.some((selector) => matchesLadderSelector(selector, "bk", spec.value) && !matchesLadderSelector(selector, "bk", null))) &&
        marketRules.some((rule) => rule.selectors.some((selector) => matchesLadderSelector(selector, "od", spec.value) && !matchesLadderSelector(selector, "od", null))));
    if (!hasTier) {
      report(`${selectorLabel} 블록이 없다`);
      continue;
    }
    for (const className of ["bk", "od"] as const) {
      const ladderProps = collectCascadedProps(marketRules, (selector) => matchesLadderSelector(selector, className, tier));
      if (ladderProps.get("--mw-row-fs") !== `var(--fs-row-${spec.step})`) {
        report(`${spec.value} --mw-row-fs: ${ladderProps.get("--mw-row-fs") ?? "없음"} !== var(--fs-row-${spec.step})`);
      }
      if (ladderProps.get("--mw-card-fs") !== `var(--fs-row-sub-${spec.step})`) {
        report(`${spec.value} --mw-card-fs: ${ladderProps.get("--mw-card-fs") ?? "없음"} !== var(--fs-row-sub-${spec.step})`);
      }
      const merged = new Map([...rootProps, ...ladderProps]);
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
  }
  return violations;
}
