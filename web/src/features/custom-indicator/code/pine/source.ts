import type { ExprToken } from "../expression";

export interface PineStatement {
  readonly kind: "statement";
  readonly lines: readonly string[];
  readonly rows: readonly SourceLine[];
  readonly tokens: readonly ExprToken[];
  readonly comments: readonly string[];
  readonly block: boolean;
  readonly unindented: boolean;
}

export interface PineGap {
  readonly kind: "gap";
  readonly line: string;
  readonly comment: string | null;
}

export type PineItem = PineStatement | PineGap;

export interface SourceLine {
  readonly raw: string;
  readonly indent: number;
  readonly tokens: readonly ExprToken[];
  readonly comment: string | null;
}

const PATTERN = /([^\S\n]+)|(\/\/.*)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(#[0-9a-fA-F]{8}|#[0-9a-fA-F]{6})|((?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)|([\p{L}_][\p{L}\p{M}\p{N}_]*)|(:=|=>|==|!=|<=|>=|\+=|-=|\*=|\/=|%=|[^])/gu;
const KINDS: readonly (ExprToken["kind"] | null)[] = [null, "comment", "string", "color", "number", "name", "op"];
const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);
const BLOCK_HEADS = new Set(["if", "for", "while", "switch", "type", "enum", "method", "else"]);
const BLOCK_VALUES = new Set(["if", "switch", "for", "while"]);
const BODY_HEADS = new Set(["if", "for", "while", "switch", "else", "type", "enum"]);
export const LEADING = new Set(["+", "-", "*", "/", "%", "?", ":", ".", ",", "==", "!=", "<", ">", "<=", ">=", "and", "or"]);
export const DANGLING = new Set(["+", "-", "*", "/", "%", "=", ":=", "+=", "-=", "*=", "/=", "%=", "?", ":", ",", "==", "!=", "<", ">", "<=", ">=", "and", "or", "not"]);

export function pineTokens(line: string, offset = 0): { tokens: ExprToken[]; comment: string | null } {
  const tokens: ExprToken[] = [];
  let comment: string | null = null;
  for (const match of line.matchAll(PATTERN)) {
    const kind = KINDS[match.findIndex((group, index) => index > 0 && group !== undefined) - 1];
    if (kind === "comment") comment = match[0].slice(2).trim();
    else if (kind) tokens.push({ kind, text: match[0], from: offset + match.index, to: offset + match.index + match[0].length });
  }
  return { tokens, comment };
}

export const pineLines = (text: string) => text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").replace(/[\u2028\u2029]/g, "\n").split("\n");

function sourceLines(text: string): SourceLine[] {
  let offset = 0;
  return pineLines(text).map((raw) => {
    const { tokens, comment } = pineTokens(raw, offset);
    offset += raw.length + 1;
    const indent = /^[^\S\n]*/.exec(raw)![0].replaceAll("\t", "    ").length;
    return { raw, indent, tokens, comment };
  });
}

export function matchedBrackets(lines: readonly SourceLine[]): ReadonlyMap<ExprToken, 1 | -1> {
  const steps = new Map<ExprToken, 1 | -1>();
  const open: ExprToken[] = [];
  for (const line of lines) {
    for (const token of line.tokens) {
      if (token.kind !== "op") continue;
      if (OPENERS.has(token.text)) open.push(token);
      else if (CLOSERS.has(token.text) && open.length > 0) {
        steps.set(open.pop()!, 1);
        steps.set(token, -1);
      }
    }
  }
  return steps;
}

interface Building {
  readonly rows: SourceLine[];
  readonly tokens: ExprToken[];
  readonly comments: string[];
  depth: number;
  block: boolean;
  awaiting: boolean;
}

function opensBlock({ tokens }: Building, added: number): boolean {
  const [first] = tokens;
  if (first && first.kind === "name" && BLOCK_HEADS.has(first.text)) return true;
  if (tokens.at(-1)?.text === "=>") return true;
  for (let i = Math.max(1, tokens.length - added - 1); i < tokens.length; i += 1) {
    const before = tokens[i - 1]!.text;
    if ((before === "=" || before === ":=") && BLOCK_VALUES.has(tokens[i]!.text)) return true;
  }
  return false;
}

export const holdsBlock = (tokens: readonly ExprToken[]): boolean =>
  tokens.some((token, i) => (token.text === "=" || token.text === ":=") && BLOCK_VALUES.has(tokens[i + 1]?.text ?? ""));

const needsBody = ({ tokens }: Building): boolean => BODY_HEADS.has(tokens[0]!.text) || tokens.at(-1)!.text === "=>" || holdsBlock(tokens);

export function pineItems(text: string): PineItem[] {
  const lines = sourceLines(text);
  const steps = matchedBrackets(lines);
  const base = lines.reduce((least, line) => (line.tokens.length > 0 ? Math.min(least, line.indent) : least), Number.POSITIVE_INFINITY);
  const items: PineItem[] = [];
  let building: Building | null = null;
  let waiting: SourceLine[] = [];

  const flush = () => {
    if (building) items.push({ kind: "statement", lines: building.rows.map(({ raw }) => raw), rows: building.rows, tokens: building.tokens, comments: building.comments, block: building.block, unindented: building.awaiting });
    building = null;
    items.push(...waiting.map((line): PineGap => ({ kind: "gap", line: line.raw, comment: line.comment })));
    waiting = [];
  };
  const add = (target: Building, line: SourceLine) => {
    target.rows.push(line);
    if (line.comment !== null) target.comments.push(line.comment);
    for (const token of line.tokens) {
      target.tokens.push(token);
      target.depth += steps.get(token) ?? 0;
    }
  };
  const continues = (held: Building, line: SourceLine) => {
    if (held.depth > 0) return true;
    if (held.block) return line.indent > base || line.tokens[0]?.text === "else";
    return line.indent > base || DANGLING.has(held.tokens.at(-1)!.text) || LEADING.has(line.tokens[0]!.text);
  };

  for (const line of lines) {
    if (line.tokens.length === 0) {
      if (building) waiting.push(line);
      else items.push({ kind: "gap", line: line.raw, comment: line.comment });
      continue;
    }
    let target: Building;
    if (building && continues(building, line)) {
      target = building;
      for (const held of waiting) add(target, held);
      waiting = [];
      if (target.block && line.indent > base) target.awaiting = false;
      else if (target.block && line.tokens[0]!.text === "else") target.awaiting = true;
    } else {
      flush();
      target = { rows: [], tokens: [], comments: [], depth: 0, block: false, awaiting: false };
      building = target;
    }
    add(target, line);
    if (!target.block && target.depth === 0 && opensBlock(target, line.tokens.length)) {
      target.block = true;
      target.awaiting = needsBody(target);
    }
  }
  flush();
  return items;
}
