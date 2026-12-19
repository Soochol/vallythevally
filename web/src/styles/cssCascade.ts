export type Combinator = " " | ">" | "+" | "~";
export type AttrOperator = "=" | "~=" | "|=" | "^=" | "$=" | "*=";
export type Specificity = readonly [number, number, number];

export type SimpleSelector =
  | { readonly kind: "universal" }
  | { readonly kind: "type"; readonly name: string }
  | { readonly kind: "id"; readonly name: string }
  | { readonly kind: "class"; readonly name: string }
  | { readonly kind: "attr"; readonly name: string; readonly op: AttrOperator | null; readonly value: string | null; readonly ignoreCase: boolean }
  | { readonly kind: "pseudo-class"; readonly name: string; readonly args: readonly ComplexSelector[] | null; readonly rawArgs: string | null }
  | { readonly kind: "pseudo-element"; readonly name: string };

export interface CompoundSelector {
  readonly parts: readonly SimpleSelector[];
}

export interface ComplexSelector {
  readonly compounds: readonly CompoundSelector[];
  readonly combinators: readonly Combinator[];
}

export interface CssRule {
  readonly order: number;
  readonly media: string | null;
  readonly selectors: readonly ComplexSelector[];
  readonly props: ReadonlyMap<string, string>;
}

export interface ElementState {
  readonly tag: string;
  readonly isRoot: boolean;
  readonly attrs: ReadonlyMap<string, string>;
  readonly classes: ReadonlySet<string>;
  readonly ids: ReadonlySet<string>;
  readonly pseudos: ReadonlySet<string>;
}

interface MatchedEntry {
  readonly specificity: Specificity;
  readonly order: number;
  readonly props: ReadonlyMap<string, string>;
}

const EXACT_VAR_REF = /^var\(\s*(--[\w-]+)\s*\)$/;
const EXACT_PX_VALUE = /^([\d.]+)px$/i;
const MIN_MAX_FUNC = /^(min|max)\(([\s\S]+)\)$/i;

function isWhitespace(char: string | undefined): boolean {
  return char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f";
}

function isIdentChar(char: string | undefined): boolean {
  return char !== undefined && /[\w\-\u00a0-\uffff]/.test(char);
}

function skipComment(input: string, index: number): number {
  const end = input.indexOf("*/", index + 2);
  return end < 0 ? input.length : end + 2;
}

function skipString(input: string, index: number): number {
  const quote = input[index];
  for (let cursor = index + 1; cursor < input.length; cursor += 1) {
    if (input[cursor] === "\\") cursor += 1;
    else if (input[cursor] === quote) return cursor + 1;
  }
  return input.length;
}

function skipWhitespaceAndComments(input: string, start: number): number {
  let index = start;
  while (index < input.length) {
    if (isWhitespace(input[index])) index += 1;
    else if (input[index] === "/" && input[index + 1] === "*") index = skipComment(input, index);
    else break;
  }
  return index;
}

function stripCommentsPreserveStrings(input: string): string {
  let out = "";
  for (let index = 0; index < input.length; ) {
    const char = input[index]!;
    if (char === "\"" || char === "'") {
      const next = skipString(input, index);
      out += input.slice(index, next);
      index = next;
    } else if (char === "/" && input[index + 1] === "*") {
      index = skipComment(input, index);
      out += " ";
    } else {
      out += char;
      index += 1;
    }
  }
  return out;
}

function findMatchingClose(input: string, openIndex: number, openChar: string, closeChar: string): number {
  let depth = 1;
  for (let index = openIndex + 1; index < input.length && depth > 0; ) {
    const char = input[index]!;
    if (char === "\"" || char === "'") index = skipString(input, index);
    else if (char === "/" && input[index + 1] === "*") index = skipComment(input, index);
    else {
      if (char === openChar) depth += 1;
      else if (char === closeChar) depth -= 1;
      index += 1;
      if (depth === 0) return index;
    }
  }
  return input.length;
}

function scanTopLevelStop(input: string, start: number, stopChars: string): number {
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  for (let index = start; index < input.length; ) {
    const char = input[index]!;
    if (char === "\"" || char === "'") index = skipString(input, index);
    else if (char === "/" && input[index + 1] === "*") index = skipComment(input, index);
    else if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && stopChars.includes(char)) return index;
    else {
      if (char === "(") parenDepth += 1;
      else if (char === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (char === "[") bracketDepth += 1;
      else if (char === "]") bracketDepth = Math.max(0, bracketDepth - 1);
      else if (char === "{") braceDepth += 1;
      else if (char === "}") braceDepth = Math.max(0, braceDepth - 1);
      index += 1;
    }
  }
  return input.length;
}

export function splitTopLevel(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let start = 0;
  while (start <= input.length) {
    const stop = scanTopLevelStop(input, start, delimiter);
    parts.push(input.slice(start, stop));
    if (stop >= input.length) break;
    start = stop + 1;
  }
  return parts;
}

function readIdent(input: string, start: number): { ident: string; next: number } {
  let index = start;
  while (index < input.length && isIdentChar(input[index])) index += 1;
  return { ident: input.slice(start, index), next: index };
}

function readQuoted(input: string, index: number): { value: string; next: number } {
  const quote = input[index];
  let value = "";
  for (let cursor = index + 1; cursor < input.length; cursor += 1) {
    const char = input[cursor]!;
    if (char === "\\" && cursor + 1 < input.length) {
      value += input[cursor + 1]!;
      cursor += 1;
    } else if (char === quote) {
      return { value, next: cursor + 1 };
    } else {
      value += char;
    }
  }
  return { value, next: input.length };
}

function parseDeclarations(blockBody: string, includeStandardProps: boolean): Map<string, string> {
  const props = new Map<string, string>();
  const cleaned = stripCommentsPreserveStrings(blockBody);
  let start = 0;
  const flushDecl = (raw: string) => {
    const trimmed = raw.trim();
    const colon = trimmed.indexOf(":");
    if (colon < 0) return;
    const rawName = trimmed.slice(0, colon).trim();
    const value = trimmed.slice(colon + 1).trim();
    if (!rawName || !value) return;
    const name = rawName.startsWith("--") ? rawName : rawName.toLowerCase();
    if (includeStandardProps || name.startsWith("--")) props.set(name, value);
  };
  while (start < cleaned.length) {
    const stop = scanTopLevelStop(cleaned, start, ";{");
    if (stop >= cleaned.length) {
      flushDecl(cleaned.slice(start));
      break;
    }
    if (cleaned[stop] === "{") {
      start = findMatchingClose(cleaned, stop, "{", "}");
    } else {
      flushDecl(cleaned.slice(start, stop));
      start = stop + 1;
    }
  }
  return props;
}

function parseAttrSelector(input: string, start: number): { part: SimpleSelector; next: number } {
  let index = skipWhitespaceAndComments(input, start + 1);
  const { ident, next: afterName } = readIdent(input, index);
  const name = ident.toLowerCase();
  index = skipWhitespaceAndComments(input, afterName);
  if (index >= input.length || input[index] === "]") {
    return { part: { kind: "attr", name, op: null, value: null, ignoreCase: false }, next: Math.min(input.length, index + 1) };
  }
  const two = input.slice(index, index + 2);
  let op: AttrOperator | null = null;
  if (two === "~=" || two === "|=" || two === "^=" || two === "$=" || two === "*=") {
    op = two;
    index += 2;
  } else if (input[index] === "=") {
    op = "=";
    index += 1;
  }
  index = skipWhitespaceAndComments(input, index);
  let value: string | null = null;
  if (input[index] === "\"" || input[index] === "'") {
    const quoted = readQuoted(input, index);
    value = quoted.value;
    index = quoted.next;
  } else {
    const valStart = index;
    while (index < input.length && input[index] !== "]" && !isWhitespace(input[index])) index += 1;
    value = input.slice(valStart, index);
  }
  index = skipWhitespaceAndComments(input, index);
  const ignoreCase = input[index] === "i" || input[index] === "I";
  while (index < input.length && input[index] !== "]") index += 1;
  return { part: { kind: "attr", name, op, value, ignoreCase }, next: Math.min(input.length, index + 1) };
}

function parseComplexSelector(raw: string): ComplexSelector | null {
  const input = stripCommentsPreserveStrings(raw).trim();
  if (!input) return null;
  const compounds: CompoundSelector[] = [];
  const combinators: Combinator[] = [];
  let index = 0;

  while (index < input.length) {
    const parts: SimpleSelector[] = [];
    while (index < input.length) {
      const char = input[index]!;
      if (isWhitespace(char) || char === ">" || char === "+" || char === "~") break;
      if (char === "*") {
        parts.push({ kind: "universal" });
        index += 1;
      } else if (char === "#" || char === ".") {
        const { ident, next } = readIdent(input, index + 1);
        parts.push({ kind: char === "#" ? "id" : "class", name: ident });
        index = next;
      } else if (char === "[") {
        const attr = parseAttrSelector(input, index);
        parts.push(attr.part);
        index = attr.next;
      } else if (char === ":") {
        const isElement = input[index + 1] === ":";
        const { ident, next } = readIdent(input, index + (isElement ? 2 : 1));
        const name = ident.toLowerCase();
        index = next;
        let rawArgs: string | null = null;
        let args: readonly ComplexSelector[] | null = null;
        if (input[index] === "(") {
          const close = findMatchingClose(input, index, "(", ")");
          rawArgs = input.slice(index + 1, close - 1).trim();
          if (!isElement && (name === "is" || name === "where" || name === "not" || name === "has")) {
            args = parseSelectorList(rawArgs);
          }
          index = close;
        }
        parts.push(isElement ? { kind: "pseudo-element", name } : { kind: "pseudo-class", name, args, rawArgs });
      } else if (isIdentChar(char)) {
        const { ident, next } = readIdent(input, index);
        parts.push({ kind: "type", name: ident.toLowerCase() });
        index = next;
      } else {
        index += 1;
      }
    }

    if (parts.length > 0) compounds.push({ parts });
    const beforeSep = index;
    while (index < input.length && isWhitespace(input[index])) index += 1;
    if (index >= input.length) break;
    const sep = input[index]!;
    if (sep === ">" || sep === "+" || sep === "~") {
      if (compounds.length > 0) combinators.push(sep);
      index += 1;
      while (index < input.length && isWhitespace(input[index])) index += 1;
    } else if (index > beforeSep && compounds.length > 0) {
      combinators.push(" ");
    } else {
      index += 1;
    }
  }

  return compounds.length > 0 ? { compounds, combinators: combinators.slice(0, compounds.length - 1) } : null;
}

export function parseSelectorList(prelude: string): ComplexSelector[] {
  const result: ComplexSelector[] = [];
  for (const part of splitTopLevel(prelude, ",")) {
    const parsed = parseComplexSelector(part);
    if (parsed) result.push(parsed);
  }
  return result;
}

export function parseStylesheet(css: string, options?: { readonly includeStandardProps?: boolean }): CssRule[] {
  const includeStandardProps = options?.includeStandardProps ?? false;
  const rules: CssRule[] = [];
  let order = 0;

  const parseChunk = (chunk: string, media: string | null) => {
    let index = skipWhitespaceAndComments(chunk, 0);
    while (index < chunk.length) {
      const stop = scanTopLevelStop(chunk, index, "{;");
      if (stop >= chunk.length) break;
      if (chunk[stop] === ";") {
        index = skipWhitespaceAndComments(chunk, stop + 1);
        continue;
      }
      const close = findMatchingClose(chunk, stop, "{", "}");
      const body = chunk.slice(stop + 1, close - 1);
      if (chunk[index] === "@") {
        const prelude = stripCommentsPreserveStrings(chunk.slice(index, stop)).trim().replace(/\s+/g, " ");
        if (/^@media\b/i.test(prelude)) {
          const nextMedia = media ? `${media} and ${prelude.replace(/^@media\s*/i, "")}` : prelude;
          parseChunk(body, nextMedia);
        } else if (/^@(?:supports|layer|container|scope)\b/i.test(prelude)) {
          parseChunk(body, media);
        }
      } else {
        const selectors = parseSelectorList(chunk.slice(index, stop));
        if (selectors.length > 0) {
          rules.push({ order, media, selectors, props: parseDeclarations(body, includeStandardProps) });
          order += 1;
        }
      }
      index = skipWhitespaceAndComments(chunk, close);
    }
  };

  parseChunk(css, null);
  return rules;
}

export function compareSpecificity(left: Specificity, right: Specificity): number {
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

export function selectorSpecificity(selector: ComplexSelector): Specificity {
  let ids = 0;
  let classes = 0;
  let types = 0;
  for (const compound of selector.compounds) {
    for (const part of compound.parts) {
      if (part.kind === "id") ids += 1;
      else if (part.kind === "class" || part.kind === "attr") classes += 1;
      else if (part.kind === "type" || part.kind === "pseudo-element") types += 1;
      else if (part.kind === "pseudo-class" && part.name !== "where") {
        if (part.name === "is" || part.name === "not" || part.name === "has") {
          const inner = maxSpecificity((part.args ?? []).map(selectorSpecificity));
          ids += inner[0];
          classes += inner[1];
          types += inner[2];
        } else {
          classes += 1;
        }
      }
    }
  }
  return [ids, classes, types];
}

export function pseudoKey(part: Extract<SimpleSelector, { kind: "pseudo-class" }>): string {
  return part.rawArgs === null ? `:${part.name}` : `:${part.name}(${part.rawArgs})`;
}

function matchAttrValue(actual: string | undefined, op: AttrOperator | null, expected: string | null, ignoreCase: boolean): boolean {
  if (actual === undefined) return false;
  if (op === null) return true;
  if (expected === null) return false;
  const left = ignoreCase ? actual.toLowerCase() : actual;
  const right = ignoreCase ? expected.toLowerCase() : expected;
  switch (op) {
    case "=": return left === right;
    case "~=": return right.length > 0 && !/\s/.test(right) && left.split(/\s+/).includes(right);
    case "|=": return left === right || left.startsWith(`${right}-`);
    case "^=": return right.length > 0 && left.startsWith(right);
    case "$=": return right.length > 0 && left.endsWith(right);
    case "*=": return right.length > 0 && left.includes(right);
  }
}

export function matchesCompound(compound: CompoundSelector, el: ElementState): boolean {
  for (const part of compound.parts) {
    switch (part.kind) {
      case "universal":
        break;
      case "type":
        if (part.name !== el.tag) return false;
        break;
      case "id":
        if (!el.ids.has(part.name)) return false;
        break;
      case "class":
        if (!el.classes.has(part.name)) return false;
        break;
      case "attr":
        if (!matchAttrValue(el.attrs.get(part.name), part.op, part.value, part.ignoreCase)) return false;
        break;
      case "pseudo-element":
        return false;
      case "pseudo-class":
        if (part.name === "root") {
          if (!el.isRoot) return false;
        } else if (part.name === "is" || part.name === "where") {
          if (!part.args?.some((arg) => arg.compounds.length === 1 && matchesCompound(arg.compounds[0]!, el))) return false;
        } else if (part.name === "not") {
          if (part.args?.some((arg) => arg.compounds.length === 1 && matchesCompound(arg.compounds[0]!, el))) return false;
        } else if (!el.pseudos.has(pseudoKey(part))) {
          return false;
        }
        break;
    }
  }
  return true;
}

export function elementState(
  tag: string,
  classes: readonly string[] = [],
  attrs: readonly (readonly [string, string])[] = [],
): ElementState {
  return {
    tag,
    isRoot: false,
    attrs: new Map(attrs),
    classes: new Set(classes),
    ids: new Set(),
    pseudos: new Set(),
  };
}

function matchesChainAt(
  selector: ComplexSelector,
  ancestors: readonly ElementState[],
  compoundIndex: number,
  ancestorIndex: number,
): boolean {
  if (compoundIndex < 0) return true;
  const compound = selector.compounds[compoundIndex];
  const combinator = selector.combinators[compoundIndex];
  if (compound === undefined) return false;
  if (combinator === ">") {
    const parent = ancestors[ancestorIndex];
    return parent !== undefined && matchesCompound(compound, parent) && matchesChainAt(selector, ancestors, compoundIndex - 1, ancestorIndex - 1);
  }
  if (combinator !== " ") return false;
  for (let index = ancestorIndex; index >= 0; index -= 1) {
    const candidate = ancestors[index];
    if (candidate !== undefined && matchesCompound(compound, candidate) && matchesChainAt(selector, ancestors, compoundIndex - 1, index - 1)) {
      return true;
    }
  }
  return false;
}

export function matchesSelectorChain(
  selector: ComplexSelector,
  ancestors: readonly ElementState[],
  target: ElementState,
): boolean {
  const lastIndex = selector.compounds.length - 1;
  const last = selector.compounds[lastIndex];
  if (last === undefined || !matchesCompound(last, target)) return false;
  return matchesChainAt(selector, ancestors, lastIndex - 1, ancestors.length - 1);
}

export function collectCascadedProps(
  rules: readonly CssRule[],
  matches: (selector: ComplexSelector) => boolean,
  base?: ReadonlyMap<string, string>,
): Map<string, string> {
  const entries: MatchedEntry[] = [];
  for (const rule of rules) {
    if (rule.props.size === 0) continue;
    let best: Specificity | null = null;
    for (const selector of rule.selectors) {
      if (!matches(selector)) continue;
      const spec = selectorSpecificity(selector);
      if (best === null || compareSpecificity(spec, best) > 0) best = spec;
    }
    if (best !== null) entries.push({ specificity: best, order: rule.order, props: rule.props });
  }
  entries.sort((left, right) => compareSpecificity(left.specificity, right.specificity) || left.order - right.order);
  const merged = new Map<string, string>(base);
  for (const entry of entries) {
    for (const [key, value] of entry.props) {
      if (key === "background") merged.delete("background-color");
      merged.set(key, value);
    }
  }
  return merged;
}

function resolveExprPx(expr: string, props: ReadonlyMap<string, string>, seen: ReadonlySet<string>): number | null {
  const trimmed = expr.trim();
  const px = EXACT_PX_VALUE.exec(trimmed);
  if (px) return Number(px[1]);
  const ref = EXACT_VAR_REF.exec(trimmed);
  if (ref) return resolveCssPx(ref[1]!, props, new Set(seen));
  const fn = MIN_MAX_FUNC.exec(trimmed);
  if (fn) {
    const nums: number[] = [];
    for (const arg of splitTopLevel(fn[2]!, ",")) {
      const resolved = resolveExprPx(arg, props, seen);
      if (resolved === null) return null;
      nums.push(resolved);
    }
    if (nums.length === 0) return null;
    return fn[1]!.toLowerCase() === "min" ? Math.min(...nums) : Math.max(...nums);
  }
  return null;
}

export function resolveCssVar(raw: string, props: ReadonlyMap<string, string>, seen: ReadonlySet<string> = new Set()): string | null {
  const trimmed = raw.trim();
  const ref = EXACT_VAR_REF.exec(trimmed);
  const name = ref?.[1];
  if (name === undefined) return trimmed;
  if (seen.has(name)) return null;
  const next = props.get(name);
  if (next === undefined) return null;
  return resolveCssVar(next, props, new Set([...seen, name]));
}

export function resolveCssPx(name: string, props: ReadonlyMap<string, string>, seen = new Set<string>()): number | null {
  if (seen.has(name)) return null;
  const raw = props.get(name);
  if (raw === undefined) return null;
  seen.add(name);
  return resolveExprPx(raw, props, seen);
}

export function tokenDependencies(rules: readonly CssRule[], seedTokens: readonly string[]): Set<string> {
  const deps = new Set<string>(seedTokens);
  let changed = true;
  while (changed) {
    changed = false;
    for (const rule of rules) {
      for (const [key, value] of rule.props) {
        if (!deps.has(key)) continue;
        for (const match of value.matchAll(/var\(\s*(--[\w-]+)\s*(?:,|\))/g)) {
          const ref = match[1]!;
          if (!deps.has(ref)) {
            deps.add(ref);
            changed = true;
          }
        }
      }
    }
  }
  return deps;
}

export function groupMediaRules(allRules: readonly CssRule[]): { topRules: CssRule[]; mediaGroups: Map<string, CssRule[]> } {
  const topRules: CssRule[] = [];
  const mediaGroups = new Map<string, CssRule[]>();
  for (const rule of allRules) {
    if (rule.media === null) topRules.push(rule);
    else {
      const group = mediaGroups.get(rule.media);
      if (group) group.push(rule);
      else mediaGroups.set(rule.media, [rule]);
    }
  }
  return { topRules, mediaGroups };
}
