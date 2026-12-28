import { NAME_PATTERN } from "../../../lib/codeName";
import { ASSIGN_OPS, definedNames } from "../../custom-indicator/code/lexer";

export interface Span {
  start: number;
  end: number;
}

export type Expr = Span & { outer?: Span } & (
    | { kind: "number"; value: number }
    | { kind: "string"; value: string }
    | { kind: "name"; name: string }
    | { kind: "call"; name: string; args: Expr[]; named: Record<string, Expr> }
    | { kind: "binary"; op: string; left: Expr; right: Expr }
    | { kind: "compare"; op: string; left: Expr; right: Expr }
    | { kind: "logic"; op: "and" | "or"; left: Expr; right: Expr }
    | { kind: "not"; operand: Expr }
    | { kind: "opaque"; choice?: Choice }
  );

export interface Choice {
  then: Expr;
  test: Expr;
  otherwise: Expr;
}

export const outerOf = (expr: Expr): Span => expr.outer ?? expr;

export function childrenOf(expr: Expr): Expr[] {
  if (expr.kind === "call") return [...expr.args, ...Object.values(expr.named)];
  if (expr.kind === "not") return [expr.operand];
  return expr.kind === "binary" || expr.kind === "compare" || expr.kind === "logic" ? [expr.left, expr.right] : [];
}

export type Statement = { line: number; endLine: number } & (
  | { kind: "assign"; name: string; value: Expr }
  | { kind: "unpack"; names: string[]; values: Expr[] }
  | { kind: "define"; name: string; params: string[]; body: Statement[] | null }
  | { kind: "call"; call: Expr & { kind: "call" } }
  | { kind: "return"; value: Expr }
  | { kind: "unreadable"; assigns: string[] }
);

interface Token extends Span {
  kind: "number" | "name" | "string" | "operator";
  text: string;
}

const TOKEN = new RegExp(String.raw`[ \t\r\n]+|#[^\n]*|((?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)|(` + NAME_PATTERN + String.raw`)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|(\*\*|\/\/|<=|>=|==|!=|\+=|-=|\*=|\/=|[+\-*/%<>=(),:\[\]]|[^])`, "y");
const BLOCK_HEAD = /^(if|for|while|elif|else)\b/;
const BRANCH_HEAD = /^(elif|else)\b/;
const DEF_NAME = new RegExp(String.raw`^def\s+(` + NAME_PATTERN + `)`);
const DEF_LINE = new RegExp(String.raw`^def\s+(` + NAME_PATTERN + String.raw`)\s*\(([^()=]*)\)\s*:\s*(?:#[^\n]*)?$`);

function lex(source: string, from: number, to: number): Token[] {
  const tokens: Token[] = [];
  TOKEN.lastIndex = from;
  while (TOKEN.lastIndex < to) {
    const start = TOKEN.lastIndex;
    const [text, number, name, string, operator] = TOKEN.exec(source)!;
    const kind = number ? "number" : name ? "name" : string ? "string" : operator ? "operator" : null;
    if (kind) tokens.push({ kind, text: kind === "name" ? text.normalize("NFC") : text, start, end: start + text.length });
  }
  return tokens;
}

class Unreadable extends Error {}

const COMPARISON = /^(<|>|<=|>=|==|!=)$/;
const STOPS = new Set(["and", "or", "if", "else", ",", ")", "]"]);
const DEPTH: Record<string, number> = { "(": 1, "[": 1, "{": 1, ")": -1, "]": -1, "}": -1 };

function reader(tokens: Token[]) {
  let at = 0;
  const peek = (offset = 0) => tokens[at + offset]?.text;
  const take = (): Token => {
    const token = tokens[at++];
    if (!token) throw new Unreadable();
    return token;
  };
  const eat = (text: string) => {
    if (peek() !== text) return false;
    at += 1;
    return true;
  };
  const need = (text: string) => {
    const token = take();
    if (token.text !== text) throw new Unreadable();
    return token;
  };
  const join = (left: Expr, right: Expr) => ({ start: outerOf(left).start, end: outerOf(right).end });

  const recovered = (read: () => Expr): Expr => {
    const from = at;
    try {
      const value = read();
      if (at === tokens.length || STOPS.has(peek()!)) return value;
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
    }
    at = from;
    for (let depth = 0; at < tokens.length && (depth > 0 || !STOPS.has(peek()!)); at += 1) depth += DEPTH[peek()!] ?? 0;
    if (at === from) throw new Unreadable();
    return { kind: "opaque", start: tokens[from]!.start, end: tokens[at - 1]!.end };
  };

  const expression = (): Expr => {
    const value = or();
    if (!eat("if")) return value;
    const test = or();
    need("else");
    const otherwise = expression();
    return { kind: "opaque", choice: { then: value, test, otherwise }, ...join(value, otherwise) };
  };

  const or = (): Expr => {
    let left = and();
    while (eat("or")) {
      const right = and();
      left = { kind: "logic", op: "or", left, right, ...join(left, right) };
    }
    return left;
  };
  const and = (): Expr => {
    let left = recovered(not);
    while (eat("and")) {
      const right = recovered(not);
      left = { kind: "logic", op: "and", left, right, ...join(left, right) };
    }
    return left;
  };
  const not = (): Expr => {
    const start = tokens[at]?.start ?? 0;
    if (!eat("not")) return compare();
    const operand = not();
    return { kind: "not", operand, start, end: outerOf(operand).end };
  };
  const compare = (): Expr => {
    const left = sum();
    const op = peek();
    if (op === undefined || !COMPARISON.test(op)) return left;
    at += 1;
    const right = sum();
    if (!COMPARISON.test(peek() ?? "")) return { kind: "compare", op, left, right, ...join(left, right) };
    let last = right;
    while (COMPARISON.test(peek() ?? "")) {
      at += 1;
      last = sum();
    }
    return { kind: "opaque", ...join(left, last) };
  };
  const binary = (next: () => Expr, ops: string[]) => () => {
    let left = next();
    while (ops.includes(peek() ?? "")) {
      const op = take().text;
      const right = next();
      left = { kind: "binary", op, left, right, ...join(left, right) };
    }
    return left;
  };
  const unary = (): Expr => {
    const start = tokens[at]?.start ?? 0;
    if (eat("+")) {
      const operand = unary();
      const end = outerOf(operand).end;
      return operand.kind === "number" ? { kind: "number", value: operand.value, start, end } : { ...operand, outer: { start, end } };
    }
    if (!eat("-")) return primary();
    const operand = unary();
    const end = outerOf(operand).end;
    if (operand.kind === "number") return { kind: "number", value: -operand.value, start, end };
    return { kind: "binary", op: "-", left: { kind: "number", value: 0, start, end: start }, right: operand, start, end };
  };
  const product = binary(unary, ["*", "/", "%", "//", "**"]);
  const sum = binary(product, ["+", "-"]);
  const argumentList = () => {
    const args: Expr[] = [];
    const named: Record<string, Expr> = {};
    while (peek() !== ")") {
      if (tokens[at]?.kind === "name" && peek(1) === "=") {
        const key = take().text;
        at += 1;
        named[key] = recovered(expression);
      } else args.push(recovered(expression));
      if (!eat(",")) break;
    }
    return { args, named, close: need(")") };
  };
  const primary = (): Expr => {
    let value = atom();
    for (;;) {
      const start = outerOf(value).start;
      if (eat("[")) {
        const index = expression();
        const close = need("]");
        value = { kind: "call", name: "shift", args: [value, index], named: {}, start, end: close.end };
      } else if (peek() === "." && peek(1) === "shift" && peek(2) === "(") {
        at += 3;
        const { args, named, close } = argumentList();
        const count = args[0] ?? named.n;
        if (!count) throw new Unreadable();
        value = { kind: "call", name: "shift", args: [value, count], named: {}, start, end: close.end };
      } else return value;
    }
  };
  const atom = (): Expr => {
    const token = take();
    const span = { start: token.start, end: token.end };
    if (token.kind === "number") return { kind: "number", value: Number(token.text.replaceAll("_", "")), ...span };
    if (token.kind === "string") return { kind: "string", value: token.text.slice(1, -1), ...span };
    if (token.text === "(") {
      const inner = expression();
      const close = need(")");
      return { ...inner, outer: { start: token.start, end: close.end } };
    }
    if (token.kind !== "name") throw new Unreadable();
    if (!eat("(")) return { kind: "name", name: token.text, ...span };
    const { args, named, close } = argumentList();
    return { kind: "call", name: token.text, args, named, start: token.start, end: close.end };
  };
  return { expression, eat, need, take, peek, done: () => at === tokens.length };
}

interface Chunk extends Span {
  line: number;
  endLine: number;
  indent: number;
}

function chunksOf(source: string): Chunk[] | null {
  const chunks: Chunk[] = [];
  let offset = 0;
  let depth = 0;
  let line = 0;
  for (const text of source.split("\n")) {
    line += 1;
    const code = text.replace(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|#[^\n]*/g, (_, quoted: string | undefined) => (quoted ? "_" : ""));
    if (code.trim() !== "") {
      if (depth > 0) {
        chunks.at(-1)!.end = offset + text.length;
        chunks.at(-1)!.endLine = line;
      } else chunks.push({ start: offset, end: offset + text.length, line, endLine: line, indent: text.length - text.trimStart().length });
      depth += (code.match(/[([{]/g)?.length ?? 0) - (code.match(/[)\]}]/g)?.length ?? 0);
    }
    offset += text.length + 1;
  }
  return depth === 0 ? chunks : null;
}

function targetsIn(tokens: Token[]): string[] {
  const names: string[] = [];
  for (let at = 0; tokens[at]?.kind === "name"; at += 2) {
    names.push(tokens[at]!.text);
    const next = tokens[at + 1]?.text ?? "";
    if (ASSIGN_OPS.includes(next)) return next === "=" || names.length === 1 ? names : [];
    if (next !== ",") break;
  }
  return [];
}

function assignment(read: ReturnType<typeof reader>, names: string[], at: { line: number; endLine: number }): Statement {
  const target = read.take();
  for (let rest = 1; rest < names.length; rest += 1) {
    read.need(",");
    read.take();
  }
  const operator = read.take();
  const values = [read.expression()];
  while (names.length > 1 && read.eat(",")) values.push(read.expression());
  if (names.length > 1) return { kind: "unpack", ...at, names, values };
  const value = values[0]!;
  if (operator.text === "=") return { kind: "assign", ...at, name: target.text, value };
  const held: Expr = { kind: "name", name: target.text, start: target.start, end: target.end };
  return { kind: "assign", ...at, name: target.text, value: { kind: "binary", op: operator.text.slice(0, -1), left: held, right: value, start: target.start, end: outerOf(value).end } };
}

const LOOP_TARGETS = /^[ \t]*for[ \t]+(.+?)[ \t]+in\b/gm;
const NAME = new RegExp(NAME_PATTERN, "g");

function unreadableOf(source: string, first: Chunk, last: Chunk): Statement {
  const text = source.slice(first.start, last.end);
  const looped = [...text.matchAll(LOOP_TARGETS)].flatMap((match) => [...match[1]!.matchAll(NAME)].map((name) => name[0].normalize("NFC")));
  return { kind: "unreadable", line: first.line, endLine: last.endLine, assigns: [...new Set([...definedNames(text), ...looped])] };
}

function statementOf(source: string, chunk: Chunk): Statement {
  const tokens = lex(source, chunk.start, chunk.end);
  const unreadable = unreadableOf(source, chunk, chunk);
  const read = reader(tokens);
  const at = { line: chunk.line, endLine: chunk.endLine };
  try {
    let statement: Statement;
    const names = targetsIn(tokens);
    if (read.eat("return")) statement = { kind: "return", ...at, value: read.expression() };
    else if (names.length > 0) statement = assignment(read, names, at);
    else {
      const call = read.expression();
      if (call.kind !== "call") return unreadable;
      statement = { kind: "call", ...at, call };
    }
    return read.done() ? statement : unreadable;
  } catch (error) {
    if (error instanceof Unreadable) return unreadable;
    throw error;
  }
}

function defineOf(source: string, head: Chunk, body: Chunk[]): Statement | null {
  const text = source.slice(head.start, head.end);
  const at = { line: head.line, endLine: (body.at(-1) ?? head).endLine };
  const match = DEF_LINE.exec(text);
  if (!match) {
    const name = DEF_NAME.exec(text)?.[1];
    return name ? { kind: "define", ...at, name: name.normalize("NFC"), params: [], body: null } : null;
  }
  const statements = body.map((chunk) => statementOf(source, chunk));
  const flat = body.every((chunk) => chunk.indent === body[0]!.indent) && statements.every((statement) => statement.kind === "assign" || statement.kind === "return");
  const params = match[2]!.split(",").map((name) => name.trim()).filter(Boolean);
  return { kind: "define", ...at, name: match[1]!.normalize("NFC"), params, body: flat ? statements : null };
}

export function parseStrategy(source: string): Statement[] | null {
  const chunks = chunksOf(source);
  if (!chunks) return null;
  const statements: Statement[] = [];
  for (let at = 0; at < chunks.length; at += 1) {
    const chunk = chunks[at]!;
    const text = source.slice(chunk.start, chunk.end);
    const body: Chunk[] = [];
    const takeWhile = (belongs: (next: Chunk) => boolean) => {
      while (chunks[at + 1] && belongs(chunks[at + 1]!)) body.push(chunks[(at += 1)]!);
    };
    if (/^def\b/.test(text)) {
      takeWhile((next) => next.indent > 0);
      const define = defineOf(source, chunk, body);
      if (!define) return null;
      statements.push(define);
    } else if (chunk.indent > 0 || BLOCK_HEAD.test(text)) {
      takeWhile((next) => next.indent > 0 || BRANCH_HEAD.test(source.slice(next.start, next.end)));
      statements.push(unreadableOf(source, chunk, body.at(-1) ?? chunk));
    } else statements.push(statementOf(source, chunk));
  }
  return statements;
}
