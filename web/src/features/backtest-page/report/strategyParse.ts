import { NAME_PATTERN } from "../../../lib/codeName";
import { ASSIGN_OPS, definedNames } from "../../custom-indicator/code/lexer";

export interface Span {
  start: number;
  end: number;
}

export type Expr = Span &
  (
    | { kind: "number"; value: number }
    | { kind: "string"; value: string }
    | { kind: "name"; name: string }
    | { kind: "call"; name: string; args: Expr[]; named: Record<string, Expr> }
    | { kind: "binary"; op: string; left: Expr; right: Expr }
    | { kind: "compare"; op: string; left: Expr; right: Expr }
    | { kind: "logic"; op: "and" | "or"; left: Expr; right: Expr }
    | { kind: "not"; operand: Expr }
  );

export type Statement =
  | { kind: "assign"; line: number; name: string; value: Expr }
  | { kind: "unpack"; line: number; names: string[]; values: Expr[] }
  | { kind: "define"; line: number; name: string; params: string[]; body: Statement[] | null }
  | { kind: "call"; line: number; call: Expr & { kind: "call" } }
  | { kind: "return"; line: number; value: Expr }
  | { kind: "unreadable"; line: number; assigns: string[] };

interface Token extends Span {
  kind: "number" | "name" | "string" | "operator";
  text: string;
}

const TOKEN = new RegExp(String.raw`[ \t\r\n]+|#[^\n]*|((?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)|(` + NAME_PATTERN + String.raw`)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|(\*\*|\/\/|<=|>=|==|!=|\+=|-=|\*=|\/=|[+\-*/%<>=(),:\[\]])`, "y");
const DEF_LINE = new RegExp(String.raw`^def\s+(` + NAME_PATTERN + String.raw`)\s*\(([^()=]*)\)\s*:\s*(?:#.*)?$`);

function lex(source: string, from: number, to: number): Token[] | null {
  const tokens: Token[] = [];
  TOKEN.lastIndex = from;
  while (TOKEN.lastIndex < to) {
    const start = TOKEN.lastIndex;
    const match = TOKEN.exec(source);
    if (!match) return null;
    const [text, number, name, string, operator] = match;
    const kind = number ? "number" : name ? "name" : string ? "string" : operator ? "operator" : null;
    if (kind) tokens.push({ kind, text: kind === "name" ? text.normalize("NFC") : text, start, end: start + text.length });
  }
  return tokens;
}

class Unreadable extends Error {}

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
  const join = (left: Expr, right: Expr) => ({ start: left.start, end: right.end });

  const or = (): Expr => {
    let left = and();
    while (eat("or")) {
      const right = and();
      left = { kind: "logic", op: "or", left, right, ...join(left, right) };
    }
    return left;
  };
  const and = (): Expr => {
    let left = not();
    while (eat("and")) {
      const right = not();
      left = { kind: "logic", op: "and", left, right, ...join(left, right) };
    }
    return left;
  };
  const not = (): Expr => {
    const start = tokens[at]?.start ?? 0;
    if (!eat("not")) return compare();
    const operand = not();
    return { kind: "not", operand, start, end: operand.end };
  };
  const compare = (): Expr => {
    const left = sum();
    const op = peek();
    if (op === undefined || !/^(<|>|<=|>=|==|!=)$/.test(op)) return left;
    at += 1;
    const right = sum();
    if (/^(<|>|<=|>=|==|!=)$/.test(peek() ?? "")) throw new Unreadable();
    return { kind: "compare", op, left, right, ...join(left, right) };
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
    if (!eat("-")) return primary();
    const operand = unary();
    if (operand.kind === "number") return { kind: "number", value: -operand.value, start, end: operand.end };
    return { kind: "binary", op: "-", left: { kind: "number", value: 0, start, end: start }, right: operand, start, end: operand.end };
  };
  const product = binary(unary, ["*", "/", "%", "//", "**"]);
  const sum = binary(product, ["+", "-"]);
  const primary = (): Expr => {
    let value = atom();
    while (eat("[")) {
      const index = or();
      const close = need("]");
      value = { kind: "call", name: "shift", args: [value, index], named: {}, start: value.start, end: close.end };
    }
    return value;
  };
  const atom = (): Expr => {
    const token = take();
    const span = { start: token.start, end: token.end };
    if (token.kind === "number") return { kind: "number", value: Number(token.text.replaceAll("_", "")), ...span };
    if (token.kind === "string") return { kind: "string", value: token.text.slice(1, -1), ...span };
    if (token.text === "(") {
      const inner = or();
      need(")");
      return inner;
    }
    if (token.kind !== "name") throw new Unreadable();
    if (!eat("(")) return { kind: "name", name: token.text, ...span };
    const args: Expr[] = [];
    const named: Record<string, Expr> = {};
    while (peek() !== ")") {
      if (tokens[at]?.kind === "name" && peek(1) === "=") {
        const key = take().text;
        at += 1;
        named[key] = or();
      } else args.push(or());
      if (!eat(",")) break;
    }
    const close = need(")");
    return { kind: "call", name: token.text, args, named, start: token.start, end: close.end };
  };
  return { expression: or, eat, need, take, peek, done: () => at === tokens.length };
}

interface Chunk extends Span {
  line: number;
  indent: number;
}

function chunksOf(source: string): Chunk[] | null {
  const chunks: Chunk[] = [];
  let offset = 0;
  let depth = 0;
  let line = 0;
  for (const text of source.split("\n")) {
    line += 1;
    const code = text.replace(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|#.*$/g, (_, quoted: string | undefined) => (quoted ? "_" : ""));
    if (code.trim() !== "") {
      if (depth > 0) chunks.at(-1)!.end = offset + text.length;
      else chunks.push({ start: offset, end: offset + text.length, line, indent: text.length - text.trimStart().length });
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

function assignment(read: ReturnType<typeof reader>, names: string[], line: number): Statement {
  const target = read.take();
  for (let rest = 1; rest < names.length; rest += 1) {
    read.need(",");
    read.take();
  }
  const operator = read.take();
  const values = [read.expression()];
  while (names.length > 1 && read.eat(",")) values.push(read.expression());
  if (names.length > 1) return { kind: "unpack", line, names, values };
  const value = values[0]!;
  if (operator.text === "=") return { kind: "assign", line, name: target.text, value };
  const held: Expr = { kind: "name", name: target.text, start: target.start, end: target.end };
  return { kind: "assign", line, name: target.text, value: { kind: "binary", op: operator.text.slice(0, -1), left: held, right: value, start: target.start, end: value.end } };
}

function statementOf(source: string, chunk: Chunk): Statement {
  const tokens = lex(source, chunk.start, chunk.end);
  const unreadable: Statement = { kind: "unreadable", line: chunk.line, assigns: [...definedNames(source.slice(chunk.start, chunk.end))] };
  if (!tokens) return unreadable;
  const read = reader(tokens);
  try {
    let statement: Statement;
    const names = targetsIn(tokens);
    if (read.eat("return")) statement = { kind: "return", line: chunk.line, value: read.expression() };
    else if (names.length > 0) statement = assignment(read, names, chunk.line);
    else {
      const call = read.expression();
      if (call.kind !== "call") return unreadable;
      statement = { kind: "call", line: chunk.line, call };
    }
    return read.done() ? statement : unreadable;
  } catch (error) {
    if (error instanceof Unreadable) return unreadable;
    throw error;
  }
}

function defineOf(source: string, head: Chunk, body: Chunk[]): Statement | null {
  const match = DEF_LINE.exec(source.slice(head.start, head.end));
  if (!match) return null;
  const statements = body.map((chunk) => statementOf(source, chunk));
  const flat = body.every((chunk) => chunk.indent === body[0]!.indent) && statements.every((statement) => statement.kind === "assign" || statement.kind === "return");
  const params = match[2]!.split(",").map((name) => name.trim()).filter(Boolean);
  return { kind: "define", line: head.line, name: match[1]!, params, body: flat ? statements : null };
}

export function parseStrategy(source: string): Statement[] | null {
  const chunks = chunksOf(source);
  if (!chunks) return null;
  const statements: Statement[] = [];
  for (let at = 0; at < chunks.length; at += 1) {
    const chunk = chunks[at]!;
    if (chunk.indent > 0) return null;
    const text = source.slice(chunk.start, chunk.end);
    if (/^def\b/.test(text)) {
      const body: Chunk[] = [];
      while (chunks[at + 1] && chunks[at + 1]!.indent > 0) body.push(chunks[(at += 1)]!);
      const define = defineOf(source, chunk, body);
      if (!define) return null;
      statements.push(define);
    } else if (/^(if|for|while|elif|else)\b/.test(text)) return null;
    else statements.push(statementOf(source, chunk));
  }
  return statements;
}
