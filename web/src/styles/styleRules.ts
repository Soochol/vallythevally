export interface SourceFile { path: string; text: string }

export interface RuleViolation { path: string; rule: string; detail: string }

export const ALLOWED_FONT_WEIGHTS: readonly number[] = [400, 500, 600, 700];
export const ALLOWED_FONT_SIZES_PX: readonly number[] = [12, 13, 14, 15, 17, 20, 28];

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

export function scanScript(text: string): ScannedScript {
  let code = "";
  const literals: string[] = [];
  let index = 0;
  let copied = 0;
  while (index < text.length) {
    const char = text[index]!;
    const next = text[index + 1];
    if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      code += text.slice(copied, index);
      index = end < 0 ? text.length : end + 2;
      copied = index;
    } else if (char === "/" && next === "/") {
      const end = text.indexOf("\n", index);
      code += text.slice(copied, index);
      index = end < 0 ? text.length : end;
      copied = index;
    } else if (char === '"' || char === "'" || char === "`") {
      let end = index + 1;
      while (end < text.length && text[end] !== char && !(char !== "`" && text[end] === "\n")) end += text[end] === "\\" ? 2 : 1;
      literals.push(text.slice(index + 1, end));
      index = end + 1;
    } else {
      index += 1;
    }
  }
  return { code: code + text.slice(copied), literals };
}

const codeByFile = new WeakMap<SourceFile, string>();

export function sourceCode(file: SourceFile): string {
  const known = codeByFile.get(file);
  if (known !== undefined) return known;
  const code = isStyleSheet(file.path) ? file.text.replace(BLOCK_COMMENT, "") : scanScript(file.text).code;
  codeByFile.set(file, code);
  return code;
}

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
  const namesOf = (paths: Iterable<string>): Set<string> => new Set([...paths].flatMap((path) => [...declarations.get(path)!]));
  const globalNames = namesOf(globalSheets);
  const everyName = namesOf(declarations.keys());
  const namesByFolder = new Map<string, Set<string>>();
  for (const [path, names] of declarations) {
    const inFolder = namesByFolder.get(folderOf(path)) ?? new Set<string>();
    for (const name of names) inFolder.add(name);
    namesByFolder.set(folderOf(path), inFolder);
  }
  const isVisibleFrom = (file: SourceFile, name: string): boolean =>
    tokens.has(name)
    || globalNames.has(name)
    || namesByFolder.get(folderOf(file.path))!.has(name)
    || (importers.get(file.path) ?? []).some((path) => declarations.get(path)!.has(name))
    || (globalSheets.has(file.path) && everyName.has(name));
  const violations: RuleViolation[] = [];
  for (const file of all) {
    const reported = new Set<string>();
    for (const match of sourceCode(file).matchAll(CUSTOM_PROPERTY_USE)) {
      const name = match[1]!;
      if (reported.has(name) || isVisibleFrom(file, name)) continue;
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

export function declarationsOf(text: string, isStyleSheetText: boolean): { property: string; value: string }[] {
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

export {
  CONTROL_DENSITY_TOKENS,
  type ControlDensityToken,
  findControlDensityViolations,
  findDensityScaleViolations,
  findLadderScaleViolations,
  findWindowDensityViolations,
  MAX_ROW_FONT_TO_HEIGHT_RATIO,
  MIN_CONTROL_TARGET_PX,
  parseControlDensityTable,
  WINDOW_DENSITY_TOKENS,
} from "./densityRules";

export const LIST_ROW_TSX_PATHS: readonly string[] = [
  "/src/features/watch/WatchRow.tsx",
  "/src/features/watch/QuoteCells.tsx",
  "/src/features/list/listRow.tsx",
  "/src/features/screener/ResultTable.tsx",
];

const FORBIDDEN_ROW_TEXT_UTILITY = /(?:^|[\s"'`:])(text-(?:xs|s|b|m|l|h|xl|display|title|lead))(?![\w-])/g;
const FORBIDDEN_ROW_ARBITRARY_TEXT_SIZE = /(?:^|[\s"'`:])(text-\[(?:[\d.]+(?:px|r?em)|length:[^\]]+|var\(\s*--(?:fs|list-fs|size)[\w-]*\s*\))\])/g;
const UNHINTED_TEXT_SIZE = /(?<![\w-])text-(?:\[\s*var\(\s*--[\w-]*\bfs-[\w-]+\s*\)\s*\]|\(\s*--[\w-]*\bfs-[\w-]+\s*\))/g;
const ALLOWED_INLINE_ROW_FONT_SIZE = /^var\(\s*--fs-row(?:-sub|-note)?\s*\)$/;

export const findUnhintedTextSizes = (files: readonly SourceFile[]): RuleViolation[] =>
  files.flatMap((file) => [...file.text.matchAll(UNHINTED_TEXT_SIZE)].map((match) => ({ path: file.path, rule: "length: 없는 글자 크기 유틸리티", detail: match[0] })));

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

const FEATURE_ROOT = "/src/features/";
export const TITLE_HEAD_CLASSES: readonly string[] = [
  "bt-preview-head",
  "hm-add-pop-head",
  "hm-atlas-head",
  "hm-cat-diffrow-head",
  "hm-group-head",
  "hm-theme-head",
  "hm-skeleton-head",
  "hm-sticky-head",
  "inv-head",
  "jrn-gm-head",
  "jrn-tl-head",
  "mk-card-head",
  "mk-ma-spark-head",
  "phone-flow-stream-head",
  "sys-head",
  "tm-card-head",
];
export const COLUMN_HEAD_EXCEPTION_CLASSES: readonly string[] = ["etf-butterfly-head"];

const NOT_COLUMN_HEAD_CLASSES = new Set([...TITLE_HEAD_CLASSES, ...COLUMN_HEAD_EXCEPTION_CLASSES]);
const HEAD_COMPOUND = /^(?:th|thead)(?![\w-])|\.[\w-]*colhead[\w-]*|\.[\w-]+-(?:th|lhead)(?![\w-])|\[role=["']?columnheader["']?\]/;
const HEAD_SUFFIX_CLASS = /\.([\w-]+-head)(?![\w-])/g;
const SHARED_HEAD_ELEMENT = /<(?:ColHead|TableHead)\b[^<>]*?\bclassName="([^"]*)"/g;
const COLUMN_CELL_ELEMENT = /<th\b(?![^<>]*\bscope="row")[^<>]*?\bclassName="([^"]*)"/g;
const BODY_CELL_COMPOUND = /^td(?![\w-])|:(?:where|is)\(td\)/;
const HEAD_LOOK_PROPERTIES = new Set(["font", "font-size", "font-weight", "line-height", "color", "background", "background-color", "height", "min-height"]);
const SHARED_HEAD_VALUE = /^(?:var\(\s*--colhead-|inherit$)/;

const NEGATION = /:not\((?:[^()]|\([^()]*\))*\)/g;
const ROW_HEADER = /\[scope=["']?row["']?\]/;
const OUTSIDE_THEAD = /(?<![\w.#-])(?:tbody|tfoot)(?![\w-])/;
const INSIDE_THEAD = /(?<![\w.#-])thead(?![\w-])/;
const TABLE_ROW = /^tr(?![\w-])/;

const classNamesIn = (selector: string): string[] => [...selector.matchAll(/\.([\w-]+)/g)].map((match) => match[1]!);

function sharedHeadClasses(files: readonly SourceFile[]): Set<string> {
  const names = files
    .filter((file) => file.path.endsWith(".tsx"))
    .flatMap((file) => [...file.text.matchAll(SHARED_HEAD_ELEMENT), ...file.text.matchAll(COLUMN_CELL_ELEMENT)])
    .flatMap((match) => whitespaceTokens(match[1]!));
  return new Set(names);
}

const SELECTOR_COMBINATOR = /(?<![(\s])\s*[>+~]\s*|\s+(?![^()]*\))/;

const lastCompoundOf = (selector: string): string => selector.trim().split(SELECTOR_COMBINATOR).at(-1) ?? "";
const stripPseudoWrappers = (compound: string): string => compound.replace(NEGATION, "").replace(/:where\(\)/g, "");
const targetCompoundOf = (selector: string): string => stripPseudoWrappers(lastCompoundOf(selector));

function targetsColumnHead(selector: string, headClasses: ReadonlySet<string>): boolean {
  const compounds = selector.trim().split(SELECTOR_COMBINATOR);
  const written = compounds.at(-1) ?? "";
  const compound = stripPseudoWrappers(written);
  if (ROW_HEADER.test(compound) || BODY_CELL_COMPOUND.test(compound) || OUTSIDE_THEAD.test(selector)) return false;
  const isHeadName = (name: string) => headClasses.has(name) || HEAD_COMPOUND.test(`.${name}`);
  const excludesHead = [...written.matchAll(NEGATION)].some((negation) => classNamesIn(negation[0]).some(isHeadName));
  if (excludesHead) return false;
  return HEAD_COMPOUND.test(compound)
    || [...compound.matchAll(HEAD_SUFFIX_CLASS)].some((match) => !NOT_COLUMN_HEAD_CLASSES.has(match[1]!))
    || classNamesIn(compound).some((name) => headClasses.has(name))
    || (TABLE_ROW.test(compound) && compounds.slice(0, -1).some((ancestor) => INSIDE_THEAD.test(ancestor)));
}

const ACCENT_VAR_VALUE = /^var\(\s*--accent\s*(?:,|\))/;
const ACCENT_TEXT_UTILITY = /(?<![\w-])text-(?:accent(?![\w-])|\[\s*var\(\s*--accent\s*(?:,[^)]*)?\)\s*\]|\(\s*--accent\s*\))/g;
const SCRIPT_COLOR_VALUE = /(?<![\w-])color\s*[:=]\s*(?:\{\s*)?(["'`])([^"'`]*)\1/g;

export function findAccentTextViolations(files: readonly SourceFile[]): RuleViolation[] {
  const violations: RuleViolation[] = [];
  for (const file of files) {
    if (isStyleSheet(file.path)) {
      const css = file.text.replace(BLOCK_COMMENT, "");
      for (const { property, value } of declarationsOf(css, true)) {
        if (property === "color" && ACCENT_VAR_VALUE.test(withoutImportant(value))) {
          violations.push({ path: file.path, rule: "강조색 글자 사용 금지", detail: `color: ${value.trim()}` });
        }
      }
      continue;
    }
    const scanned = scanScript(file.text);
    for (const literal of scanned.literals) {
      for (const match of literal.matchAll(ACCENT_TEXT_UTILITY)) {
        violations.push({ path: file.path, rule: "강조색 글자 사용 금지", detail: match[0] });
      }
    }
    for (const match of scanned.code.matchAll(SCRIPT_COLOR_VALUE)) {
      const value = match[2]!.trim();
      if (ACCENT_VAR_VALUE.test(withoutImportant(value))) {
        violations.push({ path: file.path, rule: "강조색 글자 사용 금지", detail: `color: ${value}` });
      }
    }
  }
  return violations;
}

export function findColumnHeadViolations(files: readonly SourceFile[]): RuleViolation[] {
  const violations: RuleViolation[] = [];
  const headClasses = sharedHeadClasses(files);
  for (const file of files) {
    if (!isStyleSheet(file.path) || !file.path.startsWith(FEATURE_ROOT)) continue;
    const css = file.text.replace(BLOCK_COMMENT, "");
    for (const match of css.matchAll(CSS_RULE_BLOCK)) {
      const selectors = splitTopLevel(match[1]!, ",").filter((selector) => targetsColumnHead(selector, headClasses));
      if (selectors.length === 0) continue;
      for (const { property, value } of declarationsOf(match[2]!, true)) {
        if (!HEAD_LOOK_PROPERTIES.has(property) || SHARED_HEAD_VALUE.test(withoutImportant(value))) continue;
        violations.push({ path: file.path, rule: "열 머리 모양 직접 정하기", detail: `${selectors.join(", ")}: ${property}` });
      }
    }
  }
  return violations;
}

const WORKSPACE_WINDOW_FEATURES: readonly string[] = [
  "book",
  "brokers",
  "index-intraday",
  "investors",
  "market-window",
  "news",
  "order",
  "premarket",
  "program",
  "ranking",
  "screener",
  "similar",
  "tape-matrix",
  "themes",
  "trades",
  "watch",
  "whale",
];
const WORKSPACE_WINDOW_SHARED_SHEETS = new Set([
  "/src/styles/market-window.css",
  "/src/styles/order-window.css",
  "/src/styles/window-rows.css",
  "/src/styles/chart-cell.css",
  "/src/styles/screener.css",
  "/src/styles/screener-live.css",
]);
export const PAGE_TEXT_TIER_FEATURES: readonly string[] = [
  "pages",
  "market-page",
  "heatmap-page",
  "etf-page",
  "journal-page",
  "backtest-page",
];
const TEXT_TIER_FEATURE_SHEET = new RegExp(`^/src/features/(?:${[...WORKSPACE_WINDOW_FEATURES, ...PAGE_TEXT_TIER_FEATURES].join("|")})/.+\\.css$`);

const isTextTierSheet = (path: string): boolean =>
  WORKSPACE_WINDOW_SHARED_SHEETS.has(path) || TEXT_TIER_FEATURE_SHEET.test(path);

export interface TextTierRule {
  readonly kind: string;
  readonly matchesCompound: (compound: string) => boolean;
  readonly forbiddenTokens: ReadonlySet<string>;
  readonly expectedToken: string;
}

const LABEL_TIER_SUFFIX = /-(?:label|unit|desc|description|help|caption|subtitle)$/;
const AXIS_OR_FLAT_SUFFIX = /-(?:axis|axis-text|axis-x|axis-y|axis-right|yaxis|xaxis|tick|ticks|legend|flat)$/;
const FLAT_TONE_ATTRIBUTE = /\[data-(?:tone|side|direction)=["']?(?:flat|none)["']?\]/;
const TEXT_TIER_PROPERTIES = new Set(["color", "fill"]);
const TEXT_TIER_VAR = /^var\(\s*(--[\w-]+)(?:\s*,|\s*\))/;

export const TEXT_TIER_RULES: readonly TextTierRule[] = [
  {
    kind: "축 눈금·범례·보합 값",
    matchesCompound: (compound) =>
      classNamesIn(compound).some((name) => AXIS_OR_FLAT_SUFFIX.test(name)) || FLAT_TONE_ATTRIBUTE.test(compound),
    forbiddenTokens: new Set(["--text-3", "--text"]),
    expectedToken: "--text-2",
  },
  {
    kind: "이름표·단위·설명",
    matchesCompound: (compound) => classNamesIn(compound).some((name) => LABEL_TIER_SUFFIX.test(name)),
    forbiddenTokens: new Set(["--text-2"]),
    expectedToken: "--text-3",
  },
];

export const TEXT_TIER_EXCEPTIONS: ReadonlySet<string> = new Set(["od-account-label"]);

export function findTextTierViolations(files: readonly SourceFile[]): RuleViolation[] {
  const violations: RuleViolation[] = [];
  for (const file of files) {
    if (!isStyleSheet(file.path) || !isTextTierSheet(file.path)) continue;
    const css = file.text.replace(BLOCK_COMMENT, "");
    for (const match of css.matchAll(CSS_RULE_BLOCK)) {
      const selectors = splitTopLevel(match[1]!, ",").map((part) => part.trim().replace(/\s+/g, " "));
      const declarations = declarationsOf(match[2]!, true);
      for (const selector of selectors) {
        const compound = targetCompoundOf(selector);
        if (classNamesIn(compound).some((name) => TEXT_TIER_EXCEPTIONS.has(name))) continue;
        const rule = TEXT_TIER_RULES.find((candidate) => candidate.matchesCompound(compound));
        if (rule === undefined) continue;
        for (const { property, value } of declarations) {
          if (!TEXT_TIER_PROPERTIES.has(property)) continue;
          const token = TEXT_TIER_VAR.exec(withoutImportant(value))?.[1];
          if (token === undefined || !rule.forbiddenTokens.has(token)) continue;
          violations.push({
            path: file.path,
            rule: `글자 위계(${rule.kind})`,
            detail: `${selector}: ${property}: var(${token}) (기대: var(${rule.expectedToken}))`,
          });
        }
      }
    }
  }
  return violations;
}

export const PAGE_TITLE_SHEET = "/src/features/pages/pageFrame.css";
const PAGE_TITLE_WEIGHT = "700";
const PAGE_TITLE_WEIGHT_DECLARATION = "font-weight: 700";
export const PAGE_TITLE_SIZES: Readonly<Record<string, string>> = {
  "[data-cardless] .page-frame-title": "--fs-xl",
  "[data-cardless] .page-stage .page-section-title": "--fs-section",
  "[data-cardless] .page-stage .page-part-title": "--fs-part",
};
const PAGE_TITLE_ONLY_SIZE = /--fs-(?:section|part)(?![\w-])/g;

function splitPageTitleRules(file: SourceFile): { titles: ReadonlyMap<string, string>; rest: string } {
  const titles = new Map<string, string>();
  if (file.path !== PAGE_TITLE_SHEET) return { titles, rest: file.text };
  const rest = file.text.replace(BLOCK_COMMENT, "").replace(CSS_RULE_BLOCK, (block: string, selector: string, body: string) => {
    const name = selector.trim();
    if (!Object.hasOwn(PAGE_TITLE_SIZES, name)) return block;
    titles.set(name, body);
    return "";
  });
  return { titles, rest };
}

export function withoutPageTitleWeight(file: SourceFile): SourceFile {
  const { titles, rest } = splitPageTitleRules(file);
  const kept = [...titles].map(([selector, body]) => `${selector} {${body.split(";").filter((declaration) => declaration.trim() !== PAGE_TITLE_WEIGHT_DECLARATION).join(";")}}`);
  return titles.size === 0 ? file : { path: file.path, text: [rest, ...kept].join("\n") };
}

export function findPageTitleViolations(files: readonly SourceFile[], tokensPath: string): RuleViolation[] {
  const violations: RuleViolation[] = [];
  for (const file of files) {
    if (file.path === tokensPath) continue;
    const { titles, rest } = splitPageTitleRules(file);
    const code = isStyleSheet(file.path) ? rest.replace(BLOCK_COMMENT, "") : scanScript(rest).code;
    for (const [token] of code.matchAll(PAGE_TITLE_ONLY_SIZE)) violations.push({ path: file.path, rule: "페이지 제목 전용 글자 크기", detail: token });
    if (file.path !== PAGE_TITLE_SHEET) continue;
    for (const [selector, size] of Object.entries(PAGE_TITLE_SIZES)) {
      const declared = new Map(declarationsOf(`{${titles.get(selector) ?? ""}}`, true).map(({ property, value }) => [property, value.trim()]));
      const shown = `${declared.get("font-size") ?? "없음"} ${declared.get("font-weight") ?? "없음"}`;
      const expected = `var(${size}) ${PAGE_TITLE_WEIGHT}`;
      if (shown !== expected) violations.push({ path: file.path, rule: "페이지 제목 모양", detail: `${selector}: ${shown} (기대: ${expected})` });
    }
  }
  return violations;
}

export const POPOVER_FRAME_EXCEPTIONS: Readonly<Record<string, string>> = {
  "/src/features/ui/HelpTip.tsx": "풍선 도움말",
  "/src/ui/DialogParts.tsx": "대화 상자 바탕",
  "/src/features/drawings/DrawingTextEditor.tsx": "차트 위 글자 자리에서 바로 고치는 칸",
  "/src/features/landing/LoginPopover.tsx": "소개 페이지",
  "/src/features/indicator-command/IndicatorWindow.tsx": "지표·차트 설정 탭 두 개가 머리이고 바닥 줄은 탭마다 다름",
  "/src/features/capture/CaptureOverlay.tsx": "캡처할 곳을 고르는 화면 전체 덮개",
  "/src/features/session-moments/SessionMoments.tsx": "토스트·상태 안내(pointer-events: none)",
};

export const POPOVER_FRAME_DELEGATES: Readonly<Record<string, readonly string[]>> = {
  "/src/features/status/ShellAlertButton.tsx": [
    "/src/features/status/ShellAlertPanel.tsx",
  ],
};

const POPOVER_OPEN_START = /<Popover(?=[\s>])/g;
const POPOVER_FRAME_TAG = /<PopoverFrame(?=[\s>])/g;
const POPOVER_TOOLBAR_ROLE = /\brole=["']toolbar["']/;

function popoverOpeningTags(text: string): string[] {
  const tags: string[] = [];
  for (const match of text.matchAll(POPOVER_OPEN_START)) {
    let i = match.index!;
    let brace = 0;
    let quote: string | null = null;
    while (i < text.length) {
      const ch = text[i]!;
      if (quote !== null) {
        if (ch === "\\") i += 1;
        else if (ch === quote) quote = null;
      } else if (ch === "\"" || ch === "'" || ch === "`") {
        quote = ch;
      } else if (ch === "{") {
        brace += 1;
      } else if (ch === "}") {
        brace = Math.max(0, brace - 1);
      } else if (ch === ">" && brace === 0) {
        tags.push(text.slice(match.index!, i + 1));
        break;
      }
      i += 1;
    }
  }
  return tags;
}
const OVERLAY_HOST_CLASSES: ReadonlySet<string> = new Set(["ui-popover", "ui-dialog"]);
const OVERLAY_SKIP_CLASSES: ReadonlySet<string> = new Set(["ui-dialog-backdrop", "tip-drop", "ip-sheet-host"]);
const FORBIDDEN_OVERLAY_BG = /\bvar\(\s*--(?:raised|surface)(?=\s*[,)])/;
const MENU_HEADING_TOKEN = /(?:\.ui-menu-heading|\.pop-group-label)(?![\w-])|\[data-menu-group-label\]/;
const COLOR_TEXT3_VALUE = /^var\(--text-3\)$/;

export function findPopoverFrameViolations(
  files: readonly SourceFile[],
  exceptions: Readonly<Record<string, string>> = POPOVER_FRAME_EXCEPTIONS,
  delegates: Readonly<Record<string, readonly string[]>> = POPOVER_FRAME_DELEGATES,
): RuleViolation[] {
  const byPath = new Map(files.map((file) => [file.path, file.text]));
  const violations: RuleViolation[] = [];
  for (const file of files) {
    if (!file.path.endsWith(".tsx")) continue;
    const popoverTags = popoverOpeningTags(file.text);
    if (popoverTags.length === 0) continue;
    if (file.path in exceptions) continue;
    const delegateTargets = delegates[file.path];
    if (delegateTargets !== undefined) {
      for (const target of delegateTargets) {
        const text = byPath.get(target);
        if (text === undefined || [...text.matchAll(POPOVER_FRAME_TAG)].length === 0) {
          violations.push({ path: file.path, rule: "PopoverFrame 위임 대상 누락", detail: target });
        }
      }
      continue;
    }
    const requiredCount = popoverTags.filter((tag) => !POPOVER_TOOLBAR_ROLE.test(tag)).length;
    const frameCount = [...file.text.matchAll(POPOVER_FRAME_TAG)].length;
    if (frameCount < requiredCount) {
      violations.push({ path: file.path, rule: "PopoverFrame 누락", detail: `${file.path} (${frameCount}/${requiredCount})` });
    }
  }
  return violations;
}

export function findOverlaySurfaceViolations(files: readonly SourceFile[]): RuleViolation[] {
  const violations: RuleViolation[] = [];
  for (const file of files) {
    if (!isStyleSheet(file.path)) continue;
    const css = file.text.replace(BLOCK_COMMENT, "");
    for (const match of css.matchAll(CSS_RULE_BLOCK)) {
      const selectors = splitTopLevel(match[1]!, ",").map((part) => part.trim().replace(/\s+/g, " "));
      const declarations = declarationsOf(match[2]!, true);
      for (const selector of selectors) {
        if (selector.includes("::backdrop")) continue;
        const compound = targetCompoundOf(selector);
        const classes = classNamesIn(compound);
        if (!classes.some((name) => OVERLAY_HOST_CLASSES.has(name))) continue;
        if (classes.some((name) => OVERLAY_SKIP_CLASSES.has(name))) continue;
        for (const { property, value } of declarations) {
          if (property !== "background" && property !== "background-color") continue;
          if (!FORBIDDEN_OVERLAY_BG.test(value)) continue;
          violations.push({ path: file.path, rule: "뜨는 면 배경 금지", detail: `${selector}: ${property}: ${value.trim()}` });
        }
      }
    }
  }
  return violations;
}

export const TIP_SHEET = "/src/styles/tooltip-drop.css";
const TIP_CLASS = /(?:^|-)(?:tip|tooltip)$/;
const TIP_FACE_PROPERTY = /^(?:background(?:-color)?|box-shadow|border-radius)$/;
const SVG_TITLE_TAG = /<title>/g;

export function findOwnTipViolations(files: readonly SourceFile[]): RuleViolation[] {
  const violations: RuleViolation[] = [];
  for (const file of files) {
    if (file.path === TIP_SHEET) continue;
    if (file.path.endsWith(".tsx")) {
      for (const _ of file.text.matchAll(SVG_TITLE_TAG)) violations.push({ path: file.path, rule: "브라우저 기본 풍선 금지", detail: "<title>" });
      continue;
    }
    if (!isStyleSheet(file.path)) continue;
    for (const match of file.text.replace(BLOCK_COMMENT, "").matchAll(CSS_RULE_BLOCK)) {
      const selectors = splitTopLevel(match[1]!, ",").map((part) => part.trim().replace(/\s+/g, " "));
      const faces = declarationsOf(match[2]!, true).filter(({ property }) => TIP_FACE_PROPERTY.test(property));
      for (const selector of selectors) {
        if (!classNamesIn(targetCompoundOf(selector)).some((name) => TIP_CLASS.test(name))) continue;
        for (const { property } of faces) violations.push({ path: file.path, rule: "툴팁 모양은 TipDrop만", detail: `${selector}: ${property}` });
      }
    }
  }
  return violations;
}

function replacePseudoCall(selector: string, pseudo: string, replacement: string): string {
  const start = selector.indexOf(`${pseudo}(`);
  if (start < 0) return selector;
  let depth = 0;
  let end = start + pseudo.length;
  do {
    if (selector[end] === "(") depth++;
    if (selector[end] === ")") depth--;
    end++;
  } while (depth > 0 && end < selector.length);
  return replacePseudoCall(`${selector.slice(0, start)}${replacement}${selector.slice(end)}`, pseudo, replacement);
}

const NAMED_TARGET = /^[a-z&]|[.#[]/;

export function findUnnamedHasTargetViolations(files: readonly SourceFile[]): RuleViolation[] {
  return files.filter((file) => isStyleSheet(file.path)).flatMap((file) =>
    [...file.text.replace(BLOCK_COMMENT, "").matchAll(CSS_RULE_BLOCK)]
      .flatMap((match) => splitTopLevel(match[1]!, ","))
      .map((selector) => selector.trim().replace(/\s+/g, " "))
      .filter((selector) => selector.includes(":has("))
      .filter((selector) => {
        const flat = [[":not", ""], [":has", ""], [":is", ".any"], [":where", ".any"]].reduce((text, [pseudo, replacement]) => replacePseudoCall(text, pseudo!, replacement!), selector);
        return !NAMED_TARGET.test(flat.trim().split(/\s*[>+~]\s*|\s+/).at(-1)!);
      })
      .map((selector) => ({ path: file.path, rule: ":has() 규칙의 대상 이름", detail: selector })));
}

export function findMenuHeadingColorViolations(files: readonly SourceFile[]): RuleViolation[] {
  const violations: RuleViolation[] = [];
  for (const file of files) {
    if (!isStyleSheet(file.path)) continue;
    const css = file.text.replace(BLOCK_COMMENT, "");
    for (const match of css.matchAll(CSS_RULE_BLOCK)) {
      const selectors = splitTopLevel(match[1]!, ",").map((part) => part.trim().replace(/\s+/g, " "));
      const declarations = declarationsOf(match[2]!, true);
      for (const selector of selectors) {
        const compound = targetCompoundOf(selector);
        if (!MENU_HEADING_TOKEN.test(compound)) continue;
        for (const { property, value } of declarations) {
          if (property !== "color") continue;
          const cleaned = withoutImportant(value).trim();
          if (COLOR_TEXT3_VALUE.test(cleaned)) continue;
          violations.push({ path: file.path, rule: "묶음 이름표 색", detail: `${selector}: color: ${cleaned} (기대: var(--text-3))` });
        }
      }
    }
  }
  return violations;
}
