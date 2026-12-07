import type { DensitySpec } from "../persist/density";

export interface SourceFile { path: string; text: string }

export interface RuleViolation { path: string; rule: string; detail: string }

export const ALLOWED_FONT_WEIGHTS: readonly number[] = [400, 500, 600, 700];
export const ALLOWED_FONT_SIZES_PX: readonly number[] = [11, 12, 13, 14, 17, 20, 28];

const CUSTOM_PROPERTY_USE = /var\(\s*(--[\w-]+)(?![\w-]|\$\{)/g;
const CSS_DECLARATION = /(?<![\w-])(--[\w-]+)\s*:(?!\s*var\(\s*\1\s*\))/g;
const SCRIPT_DECLARATION = /["'`](--[\w-]+)["'`](?:\s+as\s+\w+\s*\])?\s*:|setProperty\(\s*["'`](--[\w-]+)["'`]/g;
const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;
const IMPORT_SPECIFIER = /(?:\bimport\s*(?:[^"'`;]*?\bfrom\s*)?|\bimport\s*\(\s*|@import\s+(?:url\(\s*)?)["']([^"']+)["']/g;
const APP_ENTRY = /\/main\.tsx?$/;
const RESOLVED_SUFFIXES = ["", ".ts", ".tsx", ".css", "/index.ts", "/index.tsx", "/index.css"];

const isStyleSheet = (path: string): boolean => path.endsWith(".css");

export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

const isInside = (path: string, folder: string): boolean => path.startsWith(`${folder}/`);

interface ScannedScript { code: string; literals: string[] }

function scanScript(text: string): ScannedScript {
  let code = "";
  const literals: string[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    const next = text[index + 1];
    if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end < 0 ? text.length : end + 2;
    } else if (char === "/" && next === "/") {
      const end = text.indexOf("\n", index);
      index = end < 0 ? text.length : end;
    } else if (char === '"' || char === "'" || char === "`") {
      let end = index + 1;
      while (end < text.length && text[end] !== char && !(char !== "`" && text[end] === "\n")) end += text[end] === "\\" ? 2 : 1;
      literals.push(text.slice(index + 1, end));
      code += text.slice(index, end + 1);
      index = end + 1;
    } else {
      code += char;
      index += 1;
    }
  }
  return { code, literals };
}

const sourceCode = (file: SourceFile): string => (isStyleSheet(file.path) ? file.text.replace(BLOCK_COMMENT, "") : scanScript(file.text).code);

function localDeclarations(file: SourceFile): Set<string> {
  const names = new Set<string>();
  const code = sourceCode(file);
  const patterns = isStyleSheet(file.path) ? [CSS_DECLARATION] : [SCRIPT_DECLARATION, CSS_DECLARATION];
  for (const pattern of patterns) for (const match of code.matchAll(pattern)) names.add((match[1] ?? match[2])!);
  return names;
}

function resolveImports(file: SourceFile, knownPaths: ReadonlySet<string>): string[] {
  const folder = folderOf(file.path);
  const resolved: string[] = [];
  for (const match of sourceCode(file).matchAll(IMPORT_SPECIFIER)) {
    const specifier = match[1]!.replace(/[?#].*$/, "");
    if (!specifier.startsWith(".")) continue;
    const segments = `${folder}/${specifier}`.split("/");
    const normalized: string[] = [];
    for (const segment of segments) {
      if (segment === "..") normalized.pop();
      else if (segment !== ".") normalized.push(segment);
    }
    const base = normalized.join("/");
    const target = RESOLVED_SUFFIXES.map((suffix) => `${base}${suffix}`).find((candidate) => knownPaths.has(candidate));
    if (target !== undefined) resolved.push(target);
  }
  return resolved;
}

export function findUndefinedTokens(files: readonly SourceFile[], tokensPath: string, tokensText: string): RuleViolation[] {
  const tokens = localDeclarations({ path: tokensPath, text: tokensText });
  const all: SourceFile[] = [...files.filter((candidate) => candidate.path !== tokensPath), { path: tokensPath, text: tokensText }];
  const knownPaths = new Set(all.map((file) => file.path));
  const declarations = new Map(all.map((file) => [file.path, localDeclarations(file)]));
  const importsOf = new Map(all.map((file) => [file.path, resolveImports(file, knownPaths)]));
  const importers = new Map<string, string[]>();
  for (const [importer, targets] of importsOf) for (const target of targets) importers.set(target, [...(importers.get(target) ?? []), importer]);
  const globalSheets = new Set<string>();
  const pending = all.filter((file) => APP_ENTRY.test(file.path)).flatMap((entry) => importsOf.get(entry.path)!).filter(isStyleSheet);
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    if (globalSheets.has(path)) continue;
    globalSheets.add(path);
    pending.push(...importsOf.get(path)!.filter(isStyleSheet));
  }
  const namesOf = (paths: Iterable<string>): string[] => [...paths].flatMap((path) => [...declarations.get(path)!]);
  const globalNames = namesOf(globalSheets);
  const everyName = namesOf(declarations.keys());
  const visibleFrom = (file: SourceFile): Set<string> => {
    if (globalSheets.has(file.path)) return new Set(everyName);
    const folder = folderOf(file.path);
    const sameFolder = all.filter((other) => folderOf(other.path) === folder).map((other) => other.path);
    return new Set([...tokens, ...globalNames, ...namesOf(sameFolder), ...namesOf(importers.get(file.path) ?? [])]);
  };
  const violations: RuleViolation[] = [];
  for (const file of all) {
    const visible = visibleFrom(file);
    const reported = new Set<string>();
    for (const match of sourceCode(file).matchAll(CUSTOM_PROPERTY_USE)) {
      const name = match[1]!;
      if (visible.has(name) || reported.has(name)) continue;
      reported.add(name);
      violations.push({ path: file.path, rule: "정의되지 않은 토큰", detail: name });
    }
  }
  return violations;
}

const GLOBAL_KEYWORDS = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);
const WEIGHT_KEYWORDS = new Set(["normal", "bold"]);
const IMPORTANT = /\s*!\s*important\s*$/i;
const VARIABLE_CALL = /^var\(\s*(--[\w-]+)\s*(?:,([\s\S]*))?\)$/i;
const LENGTH_START = /^(?:[\d.]+[a-z%]+|(?:calc|clamp|min|max)\()/i;

const NAMED_COLORS = `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen`.split(" ");

const NAMED_COLOR = new RegExp(`(?<![\\w-])(?:${NAMED_COLORS.join("|")})(?![\\w(-])`, "gi");
const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(|\bcolor\(\s*(?:srgb|srgb-linear|display-p3|a98-rgb|prophoto-rgb|rec2020|xyz|xyz-d50|xyz-d65|from)\b/gi;
const COLOR_PROPERTY = /^(?:--[\w-]+|color|fill|stroke|[\w-]*-color|background(?:-image)?|border(?:-[a-z]+)*|outline|box-shadow|text-shadow|text-decoration|text-emphasis|column-rule|filter|backdrop-filter)$/;
const SCRIPT_COLOR_KEY = /\b(color|background|backgroundColor|borderColor|border|outline|outlineColor|fill|stroke|stopColor|boxShadow|textShadow|caretColor|accentColor)\s*[:=]\s*(?:\{\s*)?(["'`])([^"'`]*)\2/g;
const SCRIPT_WEIGHT_KEY = /\bfontWeight\s*:\s*(?:(["'`])((?:(?!\1)[^\\])*)\1|(\d+(?:\.\d+)?)(?=\s*(?:[,})\n]|$)))/g;
const SCRIPT_SIZE_KEY = /\bfontSize\s*:\s*(?:(["'`])((?:(?!\1)[^\\])*)\1|(\d+(?:\.\d+)?)(?=\s*(?:[,})\n]|$)))/g;
const TAILWIND_WEIGHT = /\bfont-\[(\d+)\]/g;
const TAILWIND_SIZE = /\btext-\[([\d.]+(?:px|r?em))\]/g;

const withoutImportant = (value: string): string => value.replace(IMPORTANT, "").trim();

function splitTopLevel(value: string, separator: string | RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of value) {
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    const isSeparator = depth === 0 && (typeof separator === "string" ? char === separator : separator.test(char));
    if (isSeparator) {
      parts.push(current);
      current = "";
    } else current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

const whitespaceTokens = (value: string): string[] => splitTopLevel(value, /\s/);

function weightViolations(value: string): string[] {
  return whitespaceTokens(withoutImportant(value)).flatMap((token) => {
    const variable = VARIABLE_CALL.exec(token);
    if (variable) return variable[2] === undefined ? [] : weightViolations(variable[2]);
    const keyword = token.toLowerCase();
    if (GLOBAL_KEYWORDS.has(keyword) || WEIGHT_KEYWORDS.has(keyword)) return [];
    return ALLOWED_FONT_WEIGHTS.includes(Number(token)) ? [] : [token];
  });
}

function sizeViolations(value: string): string[] {
  const text = withoutImportant(value);
  if (text === "") return [];
  const variable = VARIABLE_CALL.exec(text);
  if (variable) {
    if (variable[1]!.startsWith("--size-")) return [variable[1]!];
    return variable[2] === undefined ? [] : sizeViolations(variable[2]);
  }
  if (GLOBAL_KEYWORDS.has(text.toLowerCase())) return [];
  const pixels = /^([\d.]+)(?:px)?$/i.exec(text);
  if (pixels) return ALLOWED_FONT_SIZES_PX.includes(Number(pixels[1])) ? [] : [`${pixels[1]}px`];
  return [text];
}

function fontShorthandViolations(value: string): { rule: string; detail: string }[] {
  const tokens = whitespaceTokens(withoutImportant(value));
  const lengthIndex = tokens.findIndex((token) => LENGTH_START.test(token));
  const sizeIndex = lengthIndex >= 0 ? lengthIndex : tokens.findIndex((token) => token.toLowerCase().startsWith("var("));
  if (sizeIndex < 0) return [];
  const weightTokens = tokens.slice(0, sizeIndex).filter((token) => /^[\d.]+$/.test(token) || /^(?:bolder|lighter)$/i.test(token) || token.toLowerCase().startsWith("var("));
  const size = splitTopLevel(tokens[sizeIndex]!, "/")[0] ?? "";
  return [
    ...weightViolations(weightTokens.join(" ")).map((detail) => ({ rule: "글자 굵기", detail })),
    ...sizeViolations(size).map((detail) => ({ rule: "글자 크기", detail })),
  ];
}

function namedColorsIn(value: string): string[] {
  return [...value.replace(/url\([^)]*\)/gi, "").matchAll(NAMED_COLOR)].map((match) => match[0]);
}

function declarationsOf(text: string, isStyleSheetText: boolean): { property: string; value: string }[] {
  const pattern = isStyleSheetText
    ? /(?:^|[{;])\s*([a-z-][\w-]*)\s*:\s*([^;{}]+)/gi
    : /(?<![\w-])([a-z-][\w-]*)\s*:\s*([^;}\n"'`]+)/gi;
  return [...text.matchAll(pattern)].map((match) => ({ property: match[1]!.toLowerCase(), value: match[2]! }));
}

function scriptValues(code: string, pattern: RegExp): string[] {
  const values: string[] = [];
  for (const match of code.matchAll(pattern)) {
    const text = match[2] ?? match[3];
    if (text !== undefined && !text.includes("${")) values.push(text);
  }
  return values;
}

function checkFile(file: SourceFile): RuleViolation[] {
  const isCss = isStyleSheet(file.path);
  const scanned = isCss ? { code: file.text.replace(BLOCK_COMMENT, ""), literals: [] } : scanScript(file.text);
  const { code } = scanned;
  const violations: RuleViolation[] = [];
  const report = (rule: string, detail: string) => violations.push({ path: file.path, rule, detail });
  const cssTexts = isCss ? [code] : scanned.literals;

  for (const { property, value } of declarationsOf(code, isCss)) {
    if (property === "font-weight") for (const detail of weightViolations(value)) report("글자 굵기", detail);
    else if (property === "font-size") for (const detail of sizeViolations(value)) report("글자 크기", detail);
    else if (property === "font") for (const { rule, detail } of fontShorthandViolations(value)) report(rule, detail);
  }
  for (const value of scriptValues(code, SCRIPT_WEIGHT_KEY)) for (const detail of weightViolations(value)) report("글자 굵기", detail);
  for (const value of scriptValues(code, SCRIPT_SIZE_KEY)) for (const detail of sizeViolations(value)) report("글자 크기", detail);
  for (const match of code.matchAll(TAILWIND_WEIGHT)) for (const detail of weightViolations(match[1]!)) report("글자 굵기", detail);
  for (const match of code.matchAll(TAILWIND_SIZE)) for (const detail of sizeViolations(match[1]!)) report("글자 크기", detail);

  for (const text of cssTexts) {
    for (const match of text.matchAll(COLOR_LITERAL)) report("색 직접 값", match[0]);
    for (const { property, value } of declarationsOf(text, isCss)) {
      if (COLOR_PROPERTY.test(property)) for (const name of namedColorsIn(value)) report("색 직접 값", name);
    }
  }
  if (!isCss) {
    for (const match of code.matchAll(SCRIPT_COLOR_KEY)) for (const name of namedColorsIn(match[3]!)) report("색 직접 값", name);
  }
  return violations;
}

export function findUi2Violations(files: readonly SourceFile[], markedFolders: readonly string[], tokensPath: string): RuleViolation[] {
  return files
    .filter((file) => file.path !== tokensPath && markedFolders.some((folder) => isInside(file.path, folder)))
    .flatMap(checkFile);
}

export const MOTION_STRICT_PATHS: readonly string[] = ["/src/styles/motion.css", "/src/features/premarket/premarket.css", "/src/styles/screener-live.css"];

const MOTION_PROPERTIES = new Set(["animation", "animation-duration", "animation-timing-function", "transition", "transition-duration", "transition-timing-function"]);
const RAW_DURATION = /(?<![\w.-])\d*\.?\d+m?s\b/i;
const RAW_EASING = /(?<![\w-])(?:ease|linear)(?![\w-])/i;
const VAR_CALL = /var\([^()]*\)/gi;

export function findMotionLiteralViolations(files: readonly SourceFile[], strictPaths: readonly string[] = MOTION_STRICT_PATHS): RuleViolation[] {
  const violations: RuleViolation[] = [];
  for (const file of files) {
    if (!isStyleSheet(file.path) || !strictPaths.includes(file.path)) continue;
    const css = file.text.replace(BLOCK_COMMENT, "");
    for (const { property, value } of declarationsOf(css, true)) {
      if (!MOTION_PROPERTIES.has(property)) continue;
      const literal = value.replace(VAR_CALL, "");
      if (RAW_DURATION.test(literal)) violations.push({ path: file.path, rule: "모션 값 직접 쓰기 금지", detail: `${property}: ${value.trim()}` });
      else if (RAW_EASING.test(literal)) violations.push({ path: file.path, rule: "모션 곡선 직접 쓰기 금지", detail: `${property}: ${value.trim()}` });
    }
  }
  return violations;
}

const CSS_RULE_BLOCK = /([^{}]+)\{([^{}]*)\}/g;
const STICKY_POSITION = /\bposition\s*:\s*sticky\b/i;
const STRIP_BG_USE = /var\(\s*--strip-bg\b/;

export function findStickyStripBgViolations(files: readonly SourceFile[]): RuleViolation[] {
  const violations: RuleViolation[] = [];
  for (const file of files) {
    if (!isStyleSheet(file.path)) continue;
    const css = file.text.replace(BLOCK_COMMENT, "");
    for (const match of css.matchAll(CSS_RULE_BLOCK)) {
      const selector = match[1]!.trim();
      const body = match[2]!;
      if (STICKY_POSITION.test(body) && STRIP_BG_USE.test(body)) {
        violations.push({ path: file.path, rule: "붙박이 면에 --strip-bg 금지", detail: selector });
      }
    }
  }
  return violations;
}

const WINDOW_ROW_SELECTORS = new Set([
  ".rk-window",
  ".scn-row",
  ".thm-row",
  ".tr-row",
  ".tr-gap",
  ".pg-table",
  ".pg-gap",
  ".pm-day-row",
  ".br-row",
  ".br-tbl-row",
  ".inv-tr",
  ".wh-table tbody tr",
  ".mw-lr",
  ".bk .mw-qty-value",
  ".od .mw-qty-value",
  ".tm-book",
  ".tm-qty",
  ".hm-list-name",
  ".hm-list-price",
  ".hm-list-rate",
  ".hm-list-traded",
]);
const ALLOWED_ROW_FONT_SIZE = /^var\(\s*(?:--fs-row-sub|--fs-row-note|--fs-row|--mw-row-fs|--mw-card-fs)(?=\s*[,)])/;

export function findWindowRowFontSizeViolations(files: readonly SourceFile[]): RuleViolation[] {
  const violations: RuleViolation[] = [];
  for (const file of files) {
    if (!isStyleSheet(file.path)) continue;
    const css = file.text.replace(BLOCK_COMMENT, "");
    for (const match of css.matchAll(CSS_RULE_BLOCK)) {
      const selectors = match[1]!.split(",").map((part) => part.trim().replace(/\s+/g, " "));
      const matched = selectors.filter((selector) => WINDOW_ROW_SELECTORS.has(selector));
      if (matched.length === 0) continue;
      for (const { property, value } of declarationsOf(match[2]!, true)) {
        if (property !== "font-size") continue;
        const clean = withoutImportant(value);
        if (!ALLOWED_ROW_FONT_SIZE.test(clean)) {
          violations.push({ path: file.path, rule: "창 행 글자 크기 토큰", detail: `${matched.join(", ")}: ${clean}` });
        }
      }
    }
  }
  return violations;
}

const CONTAINER_RULE = /@container\s+([^{]*)\{/g;
const NAMED_QUERY = /^(?!not\b|style\b)([\w-]+)\s*(.*)$/s;
const RANGE_FEATURE = /\(\s*(width|height)\s*(<=|>=|<|>)\s*([\d.]+)(px|[a-z%]+)\s*\)/g;
const MIN_MAX_FEATURE = /\(\s*(min|max)-(width|height)\s*:\s*([\d.]+)(px|[a-z%]+)\s*\)/g;

type QueryAxis = "width" | "height";
interface ContainerCondition { readonly axis: QueryAxis; readonly op: "<" | "<=" | ">" | ">="; readonly value: number; readonly unit: string; readonly text: string }
interface ContainerQuery { readonly path: string; readonly name: string; readonly prelude: string; readonly understood: boolean; readonly conditions: readonly ContainerCondition[] }

function parseContainerQuery(path: string, query: string): ContainerQuery {
  const named = query.match(NAMED_QUERY);
  const name = named ? named[1]! : "";
  const prelude = (named ? named[2]! : query).trim();
  const conditions: ContainerCondition[] = [
    ...[...prelude.matchAll(RANGE_FEATURE)].map(([text, axis, op, value, unit]) => ({ axis: axis as QueryAxis, op: op as ContainerCondition["op"], value: Number(value), unit: unit!, text: text! })),
    ...[...prelude.matchAll(MIN_MAX_FEATURE)].map(([text, bound, axis, value, unit]) => ({ axis: axis as QueryAxis, op: bound === "max" ? "<=" as const : ">=" as const, value: Number(value), unit: unit!, text: text! })),
  ];
  const understood = prelude.replace(RANGE_FEATURE, "").replace(MIN_MAX_FEATURE, "").replace(/\band\b/g, "").trim() === "" && conditions.every((condition) => condition.unit === "px");
  return { path, name, prelude, understood, conditions };
}

function containerQueries(files: readonly SourceFile[]): ContainerQuery[] {
  return files
    .filter((file) => isStyleSheet(file.path))
    .flatMap((file) => [...file.text.replace(BLOCK_COMMENT, "").matchAll(CONTAINER_RULE)]
      .flatMap(([, list]) => splitTopLevel(list!, ",").map((query) => parseContainerQuery(file.path, query.trim()))));
}

export interface WindowSteps { readonly width: readonly number[]; readonly height: readonly number[] }

export function findWindowStepViolations(files: readonly SourceFile[], container: string, steps: WindowSteps): RuleViolation[] {
  return containerQueries(files)
    .filter((query) => query.name === container)
    .flatMap((query) => query.understood
      ? query.conditions
        .filter((condition) => !steps[condition.axis].includes(condition.value))
        .map((condition) => ({ path: query.path, rule: "창 폭·높이 단계 토큰", detail: `${container} ${condition.text}` }))
      : [{ path: query.path, rule: "창 폭·높이 단계 토큰", detail: `${container} ${query.prelude}` }]);
}

export interface ContainerMinSize { readonly w: number; readonly h: number }

export function findUnreachableContainerQueries(files: readonly SourceFile[], minSizes: ReadonlyMap<string, ContainerMinSize>): RuleViolation[] {
  return containerQueries(files).flatMap((query) => {
    const min = minSizes.get(query.name);
    if (!min) return [];
    if (!query.understood) return [{ path: query.path, rule: "해석할 수 없는 창 컨테이너 질의", detail: `${query.name} ${query.prelude}` }];
    return query.conditions.flatMap((condition) => {
      if (condition.op === ">" || condition.op === ">=") return [];
      const floor = condition.axis === "width" ? min.w : min.h;
      const reachable = condition.op === "<" ? floor < condition.value : floor <= condition.value;
      return reachable ? [] : [{ path: query.path, rule: "최소 크기에서 닿지 않는 창 규칙", detail: `${query.name} ${condition.text} · 최소 ${floor}px` }];
    });
  });
}

export const FORBIDDEN_SEGMENT_CLASSES: readonly string[] = ["wh-seg", "rk-kind", "od-tab"];
const FORBIDDEN_SEGMENT_PATTERN = new RegExp(`(?:^|[^\\w-])\\.(${FORBIDDEN_SEGMENT_CLASSES.join("|")})(?![\\w-])`, "g");

export function findCustomSegmentViolations(files: readonly SourceFile[]): RuleViolation[] {
  const violations: RuleViolation[] = [];
  for (const file of files) {
    if (!isStyleSheet(file.path)) continue;
    const css = file.text.replace(BLOCK_COMMENT, "");
    const reported = new Set<string>();
    for (const match of css.matchAll(FORBIDDEN_SEGMENT_PATTERN)) {
      const name = match[1]!;
      if (reported.has(name)) continue;
      reported.add(name);
      violations.push({ path: file.path, rule: "자체 세그먼트 클래스 금지", detail: `.${name}` });
    }
  }
  return violations;
}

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

const CUSTOM_PROPERTY_DECL = /(?:^|[;\s])(--[\w-]+)\s*:\s*([^;{}]+)/g;
const EXACT_VAR_REF = /^var\(\s*(--[\w-]+)\s*\)$/;
const EXACT_PX_VALUE = /^([\d.]+)px$/i;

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

interface CustomPropertyRule {
  readonly selectors: readonly string[];
  readonly props: ReadonlyMap<string, string>;
}

const DENSITY_VALUE_ATTR = /\[data-density="([^"]+)"\]/;
const UNCONDITIONAL_ROOT = /^(?::root|html)$/;
const UNCONDITIONAL_DENSITY_ANY = /^(?::root|html)?\[data-density\]$/;
const UNCONDITIONAL_DENSITY_VALUE = /^(?::root|html)?\[data-density="([^"]+)"\]$/;

function isRootSelector(selector: string): boolean {
  return UNCONDITIONAL_ROOT.test(selector);
}

function isUnconditionalDensityAny(selector: string): boolean {
  return UNCONDITIONAL_DENSITY_ANY.test(selector);
}

function unconditionalDensityValue(selector: string): string | null {
  return UNCONDITIONAL_DENSITY_VALUE.exec(selector)?.[1] ?? null;
}

function referencedDensityValue(selector: string): string | null {
  return DENSITY_VALUE_ATTR.exec(selector)?.[1] ?? null;
}

function isScopedOrCustomSelector(selector: string): boolean {
  return !isRootSelector(selector) && !isUnconditionalDensityAny(selector) && unconditionalDensityValue(selector) === null;
}

function ruleAffectsControlTokens(props: ReadonlyMap<string, string>): boolean {
  for (const key of props.keys()) {
    if (key.startsWith("--ctrl-") || key.startsWith("--fs-")) return true;
  }
  return false;
}

function normalizeDensitySelector(selector: string): string {
  return selector
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\[data-density=(?:'([^']+)'|"([^"]+)"|([^\]]+))\]/g, (_, single?: string, double?: string, bare?: string) => `[data-density="${(single ?? double ?? bare ?? "").trim()}"]`);
}

function parseCustomPropertyRules(css: string): CustomPropertyRule[] {
  const rules: CustomPropertyRule[] = [];
  for (const match of css.matchAll(CSS_RULE_BLOCK)) {
    const selectors = match[1]!.split(",").map(normalizeDensitySelector);
    const props = new Map<string, string>();
    for (const decl of match[2]!.matchAll(CUSTOM_PROPERTY_DECL)) {
      props.set(decl[1]!, decl[2]!.trim());
    }
    rules.push({ selectors, props });
  }
  return rules;
}

function collectRuleProps(rules: readonly CustomPropertyRule[], matches: (selectors: readonly string[]) => boolean): Map<string, string> {
  const props = new Map<string, string>();
  for (const rule of rules) {
    if (!matches(rule.selectors)) continue;
    for (const [key, value] of rule.props) props.set(key, value);
  }
  return props;
}

function parseMatchingCustomProperties(css: string, selector: string): Map<string, string> {
  const target = normalizeDensitySelector(selector);
  return collectRuleProps(parseCustomPropertyRules(splitAtMediaBlocks(css).topLevel), (selectors) => selectors.includes(target));
}

function checkControlTokenValues(
  merged: ReadonlyMap<string, string>,
  report: (detail: string) => void,
  required?: ReadonlyMap<string, string>,
): Map<string, number> {
  const values = new Map<string, number>();
  for (const prop of CONTROL_DENSITY_TOKENS) {
    if (required && !required.has(prop)) {
      report(`${prop}: 선언이 없다`);
      continue;
    }
    const px = resolveCssPx(prop, merged);
    if (px === null) {
      report(`${prop}: px로 풀 수 없다 (${required?.get(prop) ?? merged.get(prop)})`);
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

function parseBlockCustomProperties(css: string, selector: string): Map<string, string> | null {
  const pattern = new RegExp(`(?:^|[\\n}])\\s*${escapeSelectorRegExp(selector)}\\s*\\{([^}]*)\\}`, "g");
  const props = new Map<string, string>();
  let found = false;
  for (const match of css.matchAll(pattern)) {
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

export function findControlDensityViolations(tokensPath: string, tokensCss: string, scale: readonly DensitySpec[]): RuleViolation[] {
  const css = tokensCss.replace(BLOCK_COMMENT, "");
  const { topLevel, mediaBlocks } = splitAtMediaBlocks(css);
  const topRules = parseCustomPropertyRules(topLevel);
  if (!topRules.some((rule) => rule.selectors.includes(":root"))) {
    return [{ path: tokensPath, rule: "조작 밀도 표 정합", detail: ":root 블록이 없다" }];
  }
  const rootProps = collectRuleProps(topRules, (selectors) => selectors.some(isRootSelector));
  const violations: RuleViolation[] = [];
  const reported = new Set<string>();
  const report = (detail: string) => {
    if (reported.has(detail)) return;
    reported.add(detail);
    violations.push({ path: tokensPath, rule: "조작 밀도 표 정합", detail });
  };
  const topTierMerged = new Map<string, Map<string, string>>();
  const resolvedByDensity = new Map<string, Map<string, number>>();

  for (const spec of scale) {
    const merged = new Map<string, string>(rootProps);
    const tierRequired = new Map<string, string>();
    for (const rule of topRules) {
      const matchesTier = rule.selectors.some((selector) => unconditionalDensityValue(selector) === spec.value);
      const matchesAny = rule.selectors.some(isUnconditionalDensityAny);
      if (!matchesTier && !matchesAny) continue;
      for (const [key, value] of rule.props) {
        merged.set(key, value);
        if (matchesTier) tierRequired.set(key, value);
      }
    }
    topTierMerged.set(spec.value, merged);
    const values = checkControlTokenValues(merged, (detail) => report(`${spec.value} ${detail}`), tierRequired);
    resolvedByDensity.set(spec.value, values);
  }

  const checkScopedOverlays = (
    rules: readonly CustomPropertyRule[],
    baseByTier: ReadonlyMap<string, ReadonlyMap<string, string>>,
    prefix: string,
    skipDetails?: ReadonlySet<string>,
  ) => {
    const format = (tier: string, detail: string) => `${prefix}${tier} ${detail}`;
    for (const rule of rules) {
      if (!ruleAffectsControlTokens(rule.props)) continue;
      for (const selector of rule.selectors) {
        if (!isScopedOrCustomSelector(selector)) continue;
        const targetTier = referencedDensityValue(selector);
        const tiers = targetTier !== null
          ? (baseByTier.has(targetTier) ? [targetTier] : [])
          : scale.map((spec) => spec.value);
        for (const tier of tiers) {
          const base = baseByTier.get(tier);
          if (!base) continue;
          checkControlTokenValues(new Map([...base, ...rule.props]), (detail) => {
            if (!skipDetails?.has(detail)) report(format(tier, detail));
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
      const strict = (CONTROL_STRICT_MONOTONIC_TOKENS as readonly string[]).includes(prop);
      if (strict ? nextPx <= prevPx : nextPx < prevPx) {
        report(`${prevName}→${nextName} ${prop}: ${prevPx}px ${strict ? ">=" : ">"} ${nextPx}px`);
      }
    }
  }

  for (const media of mediaBlocks) {
    const mediaRules = parseCustomPropertyRules(media.body);
    if (mediaRules.every((rule) => rule.props.size === 0)) continue;
    const mediaRootProps = collectRuleProps(mediaRules, (selectors) => selectors.some(isRootSelector));
    const mediaRootReported = new Set<string>();
    const reportMediaRoot = (detail: string) => {
      if (mediaRootReported.has(detail)) return;
      mediaRootReported.add(detail);
      report(`${media.prelude} ${detail}`);
    };
    if (mediaRootProps.size > 0) {
      checkControlTokenValues(new Map([...rootProps, ...mediaRootProps]), reportMediaRoot);
    }
    const mediaTierMerged = new Map<string, Map<string, string>>();
    for (const spec of scale) {
      const tierMerged = new Map<string, string>(topTierMerged.get(spec.value) ?? rootProps);
      for (const rule of mediaRules) {
        if (!rule.selectors.some((selector) => isRootSelector(selector) || isUnconditionalDensityAny(selector) || unconditionalDensityValue(selector) === spec.value)) continue;
        for (const [key, value] of rule.props) tierMerged.set(key, value);
      }
      mediaTierMerged.set(spec.value, tierMerged);
      checkControlTokenValues(tierMerged, (detail) => {
        if (!mediaRootReported.has(detail)) report(`${media.prelude} ${spec.value} ${detail}`);
      });
    }
    checkScopedOverlays(mediaRules, mediaTierMerged, `${media.prelude} `, mediaRootReported);
  }

  return violations;
}

export const WINDOW_DENSITY_TOKENS = [
  "--win-colhead-h",
  "--win-pad-x",
  "--win-pad-xs",
  "--win-gap",
  "--win-chip-h",
] as const;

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

export const LIST_ROW_TSX_PATHS: readonly string[] = [
  "/src/features/watch/WatchRow.tsx",
  "/src/features/watch/QuoteCells.tsx",
  "/src/features/list/listRow.tsx",
  "/src/features/screener/ResultTable.tsx",
];

const FORBIDDEN_ROW_TEXT_UTILITY = /(?:^|[\s"'`:])(text-(?:xs|s|b|m|l|h|xl|display|title|lead))(?![\w-])/g;
const FORBIDDEN_ROW_ARBITRARY_TEXT_SIZE = /(?:^|[\s"'`:])(text-\[(?:[\d.]+(?:px|r?em)|length:[^\]]+|var\(\s*--(?:fs|list-fs|size)[\w-]*\s*\))\])/g;
const ALLOWED_INLINE_ROW_FONT_SIZE = /^var\(\s*--fs-row(?:-sub|-note)?\s*\)$/;

export function findListRowTsxFontViolations(files: readonly SourceFile[], targetPaths: readonly string[] = LIST_ROW_TSX_PATHS): RuleViolation[] {
  const targets = new Set(targetPaths);
  const violations: RuleViolation[] = [];
  for (const file of files) {
    if (!targets.has(file.path)) continue;
    const scanned = scanScript(file.text);
    for (const literal of scanned.literals) {
      for (const match of literal.matchAll(FORBIDDEN_ROW_TEXT_UTILITY)) {
        violations.push({ path: file.path, rule: "목록 행 TSX 글자 유틸리티", detail: match[1]! });
      }
      for (const match of literal.matchAll(FORBIDDEN_ROW_ARBITRARY_TEXT_SIZE)) {
        violations.push({ path: file.path, rule: "목록 행 TSX 글자 유틸리티", detail: match[1]! });
      }
    }
    for (const value of scriptValues(scanned.code, SCRIPT_SIZE_KEY)) {
      if (!ALLOWED_INLINE_ROW_FONT_SIZE.test(withoutImportant(value))) {
        violations.push({ path: file.path, rule: "목록 행 TSX 글자 유틸리티", detail: `fontSize: ${value}` });
      }
    }
  }
  return violations;
}
