import { NAME_PATTERN } from "../../../lib/codeName";

export type CodeTokenKind = "name" | "number" | "string" | "comment" | "op" | "newline";

export interface CodeToken {
  readonly kind: CodeTokenKind;
  readonly text: string;
  readonly from: number;
  readonly to: number;
}

export interface CodeArg {
  readonly keyword: string | null;
  readonly from: number;
  readonly to: number;
  readonly tokens: readonly CodeToken[];
}

export interface CodeCall {
  readonly name: string;
  readonly from: number;
  readonly open: number;
  readonly to: number;
  readonly closed: boolean;
  readonly args: readonly CodeArg[];
}

export interface CodeLine {
  readonly from: number;
  readonly to: number;
  readonly indented: boolean;
  readonly tokens: readonly CodeToken[];
}

const PATTERN = new RegExp(String.raw`(\n)|([^\S\n]+)|(#[^\n]*)|("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)|(\d[\d_]*(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+)|(` + NAME_PATTERN + String.raw`)|(\*\*|\/\/|==|!=|<=|>=|\+=|-=|\*=|\/=|[^])`, "g");
const KINDS: readonly (CodeTokenKind | null)[] = ["newline", null, "comment", "string", "number", "name", "op"];

export function tokenize(source: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  for (const match of source.matchAll(PATTERN)) {
    const kind = KINDS[match.findIndex((group, index) => index > 0 && group !== undefined) - 1];
    if (kind) tokens.push({ kind, text: kind === "name" ? match[0].normalize("NFC") : match[0], from: match.index, to: match.index + match[0].length });
  }
  return tokens;
}

export const isCode = (token: CodeToken) => token.kind !== "comment" && token.kind !== "newline";
const depthStep = (token: CodeToken) => (token.kind !== "op" ? 0 : token.text === "(" || token.text === "[" ? 1 : token.text === ")" || token.text === "]" ? -1 : 0);

export function codeCalls(source: string): CodeCall[] {
  const tokens = tokenize(source).filter(isCode);
  return tokens.flatMap((token, index) => {
    const open = tokens[index + 1];
    if (token.kind !== "name" || open?.text !== "(") return [];
    const args: CodeArg[] = [];
    let part: CodeToken[] = [];
    let depth = 0;
    let close: CodeToken | null = null;
    const finish = () => {
      if (part.length === 0) return;
      const named = part[0]!.kind === "name" && part[1]?.text === "=";
      const value = named ? part.slice(2) : part;
      if (value.length > 0) args.push({ keyword: named ? part[0]!.text : null, from: value[0]!.from, to: value.at(-1)!.to, tokens: value });
      part = [];
    };
    for (let at = index + 2; at < tokens.length; at += 1) {
      const next = tokens[at]!;
      if (depth === 0 && next.text === ")") {
        close = next;
        break;
      }
      if (depth === 0 && next.text === ",") finish();
      else part.push(next);
      depth += depthStep(next);
    }
    finish();
    return [{ name: token.text, from: token.from, open: open.from, to: close ? close.to : source.length, closed: close !== null, args }];
  });
}

export function codeLines(source: string): CodeLine[] {
  const lines: CodeLine[] = [];
  let tokens: CodeToken[] = [];
  let from = 0;
  let depth = 0;
  const finish = (to: number) => {
    lines.push({ from, to, indented: /^[ \t]/.test(source.slice(from, to)), tokens });
    tokens = [];
  };
  for (const token of tokenize(source)) {
    if (token.kind === "newline") {
      if (depth > 0) continue;
      finish(token.from);
      from = token.to;
    } else {
      tokens.push(token);
      depth = Math.max(0, depth + depthStep(token));
    }
  }
  finish(source.length);
  return lines;
}

export function lineAt(lines: readonly CodeLine[], offset: number): number {
  const index = lines.findIndex((line) => offset <= line.to);
  return index < 0 ? lines.length - 1 : index;
}

export const continuesBlock = (line: CodeLine) => line.indented || line.tokens[0]?.text === "elif" || line.tokens[0]?.text === "else";
const hasCode = (line: CodeLine) => line.tokens.some(isCode);

export function blockEnd(lines: readonly CodeLine[], index: number): number {
  let end = index;
  for (let next = index + 1; next < lines.length; next += 1) {
    if (!hasCode(lines[next]!)) continue;
    if (!continuesBlock(lines[next]!)) break;
    end = next;
  }
  return lines[end]!.to;
}

export const isBlankLine = (line: CodeLine) => line.tokens.length === 0;

export const ASSIGN_OPS: readonly string[] = ["=", "+=", "-=", "*=", "/="];

function assignedIn(tokens: readonly CodeToken[]): CodeToken[] {
  const names: CodeToken[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (depth === 0 && ASSIGN_OPS.includes(token.text)) return names;
    if (depth === 0 && token.kind === "name") names.push(token);
    depth += depthStep(token);
  }
  return [];
}

function afterColon(tokens: readonly CodeToken[]): readonly CodeToken[] {
  let depth = 0;
  const colon = tokens.findIndex((token) => {
    depth += depthStep(token);
    return depth === 0 && token.text === ":";
  });
  return colon < 0 ? [] : tokens.slice(colon + 1);
}

export function targetsOf(line: CodeLine): CodeToken[] {
  const tokens = line.tokens.filter(isCode);
  const head = tokens[0]?.text ?? "";
  if (!["if", "elif", "else", "for", "def"].includes(head)) return assignedIn(tokens);
  return [...(head === "for" ? tokens.slice(1, 2) : []), ...assignedIn(afterColon(tokens))];
}

function paramsOf(line: CodeLine): string[] {
  let depth = 0;
  return line.tokens.filter(isCode).flatMap((token, index, tokens) => {
    const before = tokens[index - 1]?.text;
    const named = token.kind === "name" && depth === 1 && (before === "(" || before === ",");
    depth += depthStep(token);
    return named ? [token.text] : [];
  });
}

interface DefScope {
  readonly from: number;
  readonly to: number;
  readonly names: ReadonlySet<string>;
}

export interface UserNames {
  readonly outside: ReadonlySet<string>;
  at(offset: number): ReadonlySet<string>;
}

export function userNames(source: string): UserNames {
  const lines = codeLines(source);
  const outside = new Set<string>();
  const defs: DefScope[] = [];
  for (const [index, line] of lines.entries()) {
    const [first, name] = line.tokens.filter(isCode);
    const inside = defs.at(-1);
    const targets = targetsOf(line).map((token) => token.text);
    if (first?.text === "def") {
      if (name?.kind === "name") outside.add(name.text);
      defs.push({ from: line.from, to: blockEnd(lines, index), names: new Set([...paramsOf(line), ...targets]) });
    } else if (inside && line.from < inside.to) {
      defs[defs.length - 1] = { ...inside, names: new Set([...inside.names, ...targets]) };
    } else {
      targets.forEach((target) => outside.add(target));
    }
  }
  return {
    outside,
    at(offset) {
      const scope = defs.find((def) => def.from <= offset && offset <= def.to);
      return scope ? new Set([...outside, ...scope.names]) : outside;
    },
  };
}

export const definedNames = (source: string): ReadonlySet<string> => userNames(source).outside;

export const isStatement = (source: string) => codeLines(source).some((line) => targetsOf(line).length > 0 || ["def", "if", "for"].includes(line.tokens[0]?.text ?? ""));
