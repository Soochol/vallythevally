import { declarationsOf, scanScript, type SourceFile } from "./styleRules";

export const SCALE_RULES = ["size-token", "raw-spacing", "backdrop-filter", "bold-weight", "unnamed-z"] as const;
export type ScaleRule = (typeof SCALE_RULES)[number];
export type ScaleCounts = Partial<Record<ScaleRule, number>>;
export type ScaleBaseline = Readonly<Record<string, ScaleCounts>>;

const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;
const SIZE_TOKEN = /var\(\s*--size-\d+/g;
const SPACING_PROPERTY = /^(?:(?:padding|margin)(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?|(?:row-|column-)?gap)$/;
const RAW_LENGTH = /(?<![\w.-])-?(?:\d*\.)?\d+(?:px|rem)\b/gi;
const BACKDROP_PROPERTY = /^(?:-webkit-)?backdrop-filter$/;
const HEAVY_WEIGHT = /(?<![\w.-])(?:700|800|900|bold|bolder)(?![\w.-])/i;
const NAMED_Z = /var\(\s*--z-/;
const UNLAYERED_Z = /^\s*(?:0|auto|inherit|initial|unset|revert)\s*(?:!important)?\s*$/i;
const SPACING_UTILITY = /(?<![\w])-?(?:p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy])-\[-?(?:\d*\.)?\d+(?:px|rem)\]/g;
const BACKDROP_UTILITY = /(?<![\w-])backdrop-blur(?![\w])/g;
const HEAVY_UTILITY = /(?<![\w-])font-(?:bold|extrabold|black|\[(?:700|800|900)\])(?![\w-])/g;
const Z_UTILITY = /(?<![\w-])-?z-(?:[1-9]\d*|\[-?\d+\])(?![\w-])/g;
const SPACING_KEY = "\\b(?:padding|margin|gap|rowGap|columnGap|(?:padding|margin)(?:Top|Right|Bottom|Left|Block|Inline))\\s*:\\s*";
const SCRIPT_SPACING_TEXT = new RegExp(`${SPACING_KEY}["'\`][^"'\`]*[1-9]\\d*(?:px|rem)[^"'\`]*["'\`]`, "g");
const SCRIPT_SPACING_NUMBER = new RegExp(`${SPACING_KEY}[1-9]\\d*(?:\\.\\d+)?(?=\\s*[,}\\n])`, "g");
const SCRIPT_WEIGHT = /\bfontWeight\s*:\s*["'`]?(?:700|800|900|bold|bolder)\b/g;
const SCRIPT_Z = /\bzIndex\s*:\s*["'`]?-?[1-9]\d*/g;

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
  ["backdrop-filter", BACKDROP_UTILITY],
  ["bold-weight", HEAVY_UTILITY],
  ["bold-weight", SCRIPT_WEIGHT],
  ["unnamed-z", Z_UTILITY],
  ["unnamed-z", SCRIPT_Z],
];

export function countScaleViolations(file: SourceFile): ScaleCounts {
  const isCss = file.path.endsWith(".css");
  const code = isCss ? file.text.replace(BLOCK_COMMENT, "") : scanScript(file.text).code;
  const counts: ScaleCounts = {};
  const add = (rule: ScaleRule, amount = 1) => {
    if (amount > 0) counts[rule] = (counts[rule] ?? 0) + amount;
  };
  add("size-token", [...code.matchAll(SIZE_TOKEN)].length);
  if (isCss) {
    for (const { property, value } of declarationsOf(code, true)) {
      const rule = declarationRule(property, value);
      if (rule) add(rule);
    }
  } else {
    for (const [rule, pattern] of SCRIPT_PATTERNS) add(rule, [...code.matchAll(pattern)].length);
    if (file.path.endsWith(".tsx")) add("raw-spacing", [...code.matchAll(SCRIPT_SPACING_NUMBER)].length);
  }
  return counts;
}

export function measureScaleBaseline(files: readonly SourceFile[]): ScaleBaseline {
  const measured: Record<string, ScaleCounts> = {};
  for (const file of files) {
    const counts = countScaleViolations(file);
    if (Object.keys(counts).length > 0) measured[file.path] = counts;
  }
  return measured;
}

export function findScaleRegressions(files: readonly SourceFile[], baseline: ScaleBaseline): string[] {
  const measured = measureScaleBaseline(files);
  const paths = [...new Set([...Object.keys(measured), ...Object.keys(baseline)])].sort();
  return paths.flatMap((path) =>
    SCALE_RULES.flatMap((rule) => {
      const found = measured[path]?.[rule] ?? 0;
      const allowed = baseline[path]?.[rule] ?? 0;
      if (found > allowed) return [`${path} ${rule}: ${found}건 > 기준 ${allowed}건`];
      if (found < allowed) return [`${path} ${rule}: ${found}건 < 기준 ${allowed}건, 기준을 낮추세요`];
      return [];
    }),
  );
}
