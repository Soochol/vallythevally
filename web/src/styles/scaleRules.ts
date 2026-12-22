import { declarationsOf, scanScript, type SourceFile, withoutPageTitleWeight } from "./styleRules";

export const SCALE_RULES = ["size-token", "raw-spacing", "backdrop-filter", "bold-weight", "unnamed-z"] as const;
export type ScaleRule = (typeof SCALE_RULES)[number];
export type ScaleCounts = Partial<Record<ScaleRule, number>>;
export type ScaleBaseline = Readonly<Record<string, ScaleCounts>>;

export const REGENERATE_SCALE_BASELINE = "cd web && WRITE_SCALE_BASELINE=1 pnpm exec vitest run src/styles/scaleBaseline.node.test.ts";

const SCALED_SOURCE = /\.(?:css|ts|tsx)$/;
const UNSCALED_SOURCE = /\.test\.tsx?$|^\/src\/styles\/(?:[^/]+\.ts|tokens\.css)$/;
export const isScaledSource = (path: string): boolean => SCALED_SOURCE.test(path) && !UNSCALED_SOURCE.test(path);

const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;
const SIZE_TOKEN = /var\(\s*--size-\d+/g;
const SPACING_NAME = "(?:(?:padding|margin)(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?|(?:grid-)?(?:row-|column-)?gap)";
const SPACING_PROPERTY = new RegExp(`^${SPACING_NAME}$`);
const RAW_LENGTH = /(?<![\w.-])-?(?:\d*\.)?\d+(?:px|rem)\b/gi;
const BACKDROP_PROPERTY = /^(?:-webkit-)?backdrop-filter$/;
const HEAVY_VALUE = "(?:[7-9]\\d\\d|1000|bold|bolder)";
const HEAVY_WEIGHT = new RegExp(`(?<![\\w.-])${HEAVY_VALUE}(?![\\w.-])`, "i");
const NAMED_Z = /var\(\s*--z-/;
const UNLAYERED_Z = /^\s*(?:0|auto|inherit|initial|unset|revert)\s*(?:!important)?\s*$/i;
const SPACING_PREFIX = "(?:p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy])";
const SPACING_UTILITY = new RegExp(`(?<![\\w])-?${SPACING_PREFIX}-\\[-?(?:\\d*\\.)?\\d+(?:px|rem)\\]`, "g");
const SPACING_STEP_UTILITY = new RegExp(`(?<![\\w-])-?${SPACING_PREFIX}-(px|\\d+(?:\\.\\d+)?)(?![\\w./%\\]-])`, "g");
const SCALE_STEPS = new Set(["0", "0.5", "1", "2", "3", "4", "6", "8"]);
const BACKDROP_UTILITY = /(?<![\w-])backdrop-blur(?![\w])/g;
const HEAVY_UTILITY = /(?<![\w-])font-(?:bold|extrabold|black|\[(?:[7-9]\d\d|1000)\])(?![\w-])/g;
const Z_UTILITY = /(?<![\w-])-?z-(?:[1-9]\d*|\[-?\d+\])(?![\w-])/g;
const SPACING_KEY = "\\b(?:padding|margin|gap|rowGap|columnGap|(?:padding|margin)(?:Top|Right|Bottom|Left|Block|Inline))\\s*:\\s*";
const SCRIPT_SPACING_TEXT = new RegExp(`${SPACING_KEY}["'\`][^"'\`]*[1-9]\\d*(?:px|rem)[^"'\`]*["'\`]`, "g");
const SCRIPT_SPACING_NUMBER = new RegExp(`${SPACING_KEY}[1-9]\\d*(?:\\.\\d+)?(?=\\s*[,}\\n])`, "g");
const SCRIPT_WEIGHT = new RegExp(`\\bfontWeight\\s*[:=]\\s*["'\`]?${HEAVY_VALUE}\\b`, "g");
const SCRIPT_Z = /\bzIndex\s*[:=]\s*["'`]?-?[1-9]\d*/g;
const RAW_TEXT = `["'\`][^"'\`]*[1-9]\\d*(?:px|rem)[^"'\`]*["'\`]`;
const STYLE_SPACING_ASSIGN = new RegExp(`\\.style\\.(?:(?:padding|margin)(?:Top|Right|Bottom|Left|Block|Inline)?(?:Start|End)?|gap|rowGap|columnGap)\\s*=\\s*${RAW_TEXT}`, "g");
const SET_SPACING = new RegExp(`\\bsetProperty\\(\\s*["'\`]${SPACING_NAME}["'\`]\\s*,\\s*${RAW_TEXT}`, "g");
const SET_WEIGHT = new RegExp(`\\bsetProperty\\(\\s*["'\`]font-weight["'\`]\\s*,\\s*["'\`]?${HEAVY_VALUE}\\b`, "g");
const SET_Z = /\bsetProperty\(\s*["'`]z-index["'`]\s*,\s*["'`]?-?[1-9]\d*/g;
const VARIABLE_USE = /var\(\s*(--[\w-]+)/g;
const SCRIPT_SPACING_VARIABLE_USE = new RegExp(`(?<![\\w])-?${SPACING_PREFIX}-(?:\\[[^\\]\\s]*\\]|\\(--[\\w-]+\\))|${SPACING_KEY}["'\`][^"'\`]*["'\`]`, "g");
const SCRIPT_VARIABLE_VALUE = /(?:\[(--[\w-]+):([^\]]*)\]|["'`](--[\w-]+)["'`]\s*\]?\s*[:,]\s*["'`]([^"'`]*)["'`])/g;

const sourceCode = (file: SourceFile): string => (file.path.endsWith(".css") ? file.text.replace(BLOCK_COMMENT, "") : scanScript(file.text).code);

export function collectSpacingVariables(files: readonly SourceFile[]): ReadonlySet<string> {
  const used = new Set<string>();
  const references = new Map<string, string[]>();
  const namesIn = (text: string): string[] => [...text.matchAll(VARIABLE_USE)].map((match) => match[1]!.toLowerCase());
  for (const file of files) {
    const code = sourceCode(file);
    for (const { property, value } of declarationsOf(code, file.path.endsWith(".css"))) {
      if (SPACING_PROPERTY.test(property)) for (const name of namesIn(value)) used.add(name);
      else if (property.startsWith("--")) references.set(property, [...(references.get(property) ?? []), ...namesIn(value)]);
    }
    if (file.path.endsWith(".css")) continue;
    for (const [use] of code.matchAll(SCRIPT_SPACING_VARIABLE_USE)) {
      for (const match of use.matchAll(/(?:var\(|-\()\s*(--[\w-]+)/g)) used.add(match[1]!.toLowerCase());
    }
  }
  for (const name of used) for (const next of references.get(name) ?? []) used.add(next);
  return used;
}

const hasRawLength = (value: string): boolean => [...value.matchAll(RAW_LENGTH)].some((match) => Number.parseFloat(match[0]) !== 0);

function declarationRule(property: string, value: string): ScaleRule | null {
  if (SPACING_PROPERTY.test(property)) return hasRawLength(value) ? "raw-spacing" : null;
  if (BACKDROP_PROPERTY.test(property)) return value.trim().startsWith("none") ? null : "backdrop-filter";
  if (property === "font-weight" || property === "font") return HEAVY_WEIGHT.test(value) ? "bold-weight" : null;
  if (property === "z-index") return NAMED_Z.test(value) || UNLAYERED_Z.test(value) ? null : "unnamed-z";
  return null;
}

const SCRIPT_PATTERNS: readonly (readonly [ScaleRule, RegExp])[] = [
  ["raw-spacing", SPACING_UTILITY],
  ["raw-spacing", SCRIPT_SPACING_TEXT],
  ["raw-spacing", STYLE_SPACING_ASSIGN],
  ["raw-spacing", SET_SPACING],
  ["bold-weight", SET_WEIGHT],
  ["unnamed-z", SET_Z],
  ["backdrop-filter", BACKDROP_UTILITY],
  ["bold-weight", HEAVY_UTILITY],
  ["bold-weight", SCRIPT_WEIGHT],
  ["unnamed-z", Z_UTILITY],
  ["unnamed-z", SCRIPT_Z],
];

export function countScaleViolations(file: SourceFile, spacingVariables: ReadonlySet<string> = collectSpacingVariables([file])): ScaleCounts {
  const isCss = file.path.endsWith(".css");
  const code = sourceCode(withoutPageTitleWeight(file));
  const counts: ScaleCounts = {};
  const add = (rule: ScaleRule, amount = 1) => {
    if (amount > 0) counts[rule] = (counts[rule] ?? 0) + amount;
  };
  add("size-token", [...code.matchAll(SIZE_TOKEN)].length);
  if (isCss) {
    for (const { property, value } of declarationsOf(code, true)) {
      const rule = declarationRule(property, value);
      if (rule) add(rule);
      else if (spacingVariables.has(property) && hasRawLength(value)) add("raw-spacing");
    }
  } else {
    for (const [rule, pattern] of SCRIPT_PATTERNS) add(rule, [...code.matchAll(pattern)].length);
    add("raw-spacing", [...code.matchAll(SPACING_STEP_UTILITY)].filter((match) => !SCALE_STEPS.has(match[1]!)).length);
    const bypasses = [...code.matchAll(SCRIPT_VARIABLE_VALUE)].filter((match) => spacingVariables.has((match[1] ?? match[3]!).toLowerCase()) && hasRawLength(match[2] ?? match[4]!));
    add("raw-spacing", bypasses.length);
    if (file.path.endsWith(".tsx")) add("raw-spacing", [...code.matchAll(SCRIPT_SPACING_NUMBER)].length);
  }
  return counts;
}

export function measureScaleBaseline(files: readonly SourceFile[]): ScaleBaseline {
  const measured: Record<string, ScaleCounts> = {};
  const spacingVariables = collectSpacingVariables(files);
  for (const file of files) {
    const counts = countScaleViolations(file, spacingVariables);
    if (Object.keys(counts).length > 0) measured[file.path] = counts;
  }
  return measured;
}

const STYLE_SHEET = /^\/src\/styles\/([^/]+)\.css$/;
const SOURCE_AREA = /^\/src\/((?:features\/)?(?:[^/]+\/)?)/;

export function scaleBaselineFileOf(sourcePath: string): string {
  const styleSheet = STYLE_SHEET.exec(sourcePath)?.[1];
  if (styleSheet) return `/src/styles/scale-baseline/${styleSheet}.json`;
  return `/src/${SOURCE_AREA.exec(sourcePath)![1]}scale-baseline.json`;
}

export function splitScaleBaseline(baseline: ScaleBaseline): Readonly<Record<string, ScaleBaseline>> {
  const areas: Record<string, Record<string, ScaleCounts>> = {};
  for (const path of Object.keys(baseline).sort((a, b) => a.localeCompare(b))) (areas[scaleBaselineFileOf(path)] ??= {})[path] = baseline[path]!;
  return areas;
}

export function formatScaleBaseline(baseline: ScaleBaseline): string {
  const lines = Object.entries(baseline).map(([path, counts]) => {
    const fields = SCALE_RULES.filter((rule) => counts[rule] !== undefined).map((rule) => `"${rule}":${counts[rule]}`);
    return `  ${JSON.stringify(path)}: {${fields.join(",")}}`;
  });
  return `{\n${lines.join(",\n")}\n}\n`;
}

export function findScaleRegressions(files: readonly SourceFile[], baseline: ScaleBaseline): string[] {
  const measured = measureScaleBaseline(files);
  const paths = [...new Set([...Object.keys(measured), ...Object.keys(baseline)])].sort();
  return paths.flatMap((path) =>
    SCALE_RULES.flatMap((rule) => {
      const found = measured[path]?.[rule] ?? 0;
      const allowed = baseline[path]?.[rule] ?? 0;
      if (found > allowed) return [`${path} ${rule}: ${found}건 > 기준 ${allowed}건`];
      if (found < allowed) return [`${path} ${rule}: ${found}건 < 기준 ${allowed}건, 기준을 낮추세요 (${REGENERATE_SCALE_BASELINE})`];
      return [];
    }),
  );
}
