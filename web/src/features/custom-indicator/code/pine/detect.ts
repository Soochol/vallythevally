import { childrenOf, type Expr } from "../expression";
import { pineItems, type PineStatement } from "./source";
import { assignedNames, parseStatement } from "./statement";

export const PINE_LIMIT = 32 * 1024;

export function declaredVersion(text: string): number | null {
  const found = /^[^\S\n]*\/\/[^\S\n]*@version[^\S\n]*=[^\S\n]*(\d+)[^\S\n]*$/m.exec(text);
  return found ? Number(found[1]) : null;
}

const DRAW_LIKE = new Set(["plot", "plotshape", "hline", "fill", "bgcolor", "barcolor", "alertcondition"]);
const PINE_CALL = /^(?:ta|input|math)\.|^(?:plotshape|hline|bgcolor|barcolor|alertcondition)$/;
const PYTHON_MARKS = [/(?:^|[^\w.])def\s/m, /(?:^|[^\w.])lambda\b/m, /(?:^|[^\w.])elif\b/m, /^\s*(?:from\s+\S+\s+)?import\s+(?!\S*\/)/m, /#(?!(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6})(?![0-9a-zA-Z_]))/, /^\s*(?:if|else|for|while|class|try|except|finally|with)\b.*:[^\S\n]*$/m, /[\p{L}\p{N}_\])]\[[^\S\n]*""/u, /(?:^|[^\w.])print\s*\(/];

const NAMESPACES = new Set(["ta", "input", "math", "color", "plot", "shape", "location", "size", "display", "line", "label", "box", "table", "polyline", "linefill", "array", "matrix", "map", "str", "request", "ticker", "syminfo", "timeframe", "barstate", "session", "strategy", "chart", "hline", "position", "extend", "text", "font", "format", "currency", "order", "adjustment", "alert", "barmerge", "dayofweek", "earnings", "dividends", "splits", "scale", "xloc", "yloc", "log", "runtime"]);

const callsPine = (node: Expr): boolean => (node.kind === "call" && node.callee.kind === "name" && PINE_CALL.test(node.callee.name)) || childrenOf(node).some(callsPine);

function showsPine(statement: PineStatement): boolean {
  const parsed = parseStatement(statement);
  if (parsed.kind === "declare" || parsed.kind === "unpack") return callsPine(parsed.value);
  return parsed.kind === "call" && DRAW_LIKE.has(parsed.name) && callsPine(parsed.call);
}

function readsForeignObject(statements: readonly PineStatement[]): boolean {
  const known = new Set([...NAMESPACES, ...statements.flatMap((statement) => assignedNames(statement).map(({ name }) => name))]);
  return statements.some(({ tokens }) => tokens.some((token, i) => token.kind === "name" && tokens[i + 1]?.text === "." && tokens[i - 1]?.text !== "." && tokens[i - 1]?.text !== "/" && !known.has(token.text)));
}

function declaresIndicator(statement: PineStatement): boolean {
  const parsed = parseStatement(statement);
  return parsed.kind === "call" && parsed.name === "indicator";
}

const bare = (text: string) => text.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""').replace(/\/\/.*$/gm, "");

export function looksLikePine(text: string): boolean {
  if (text.length > PINE_LIMIT) return false;
  const version = declaredVersion(text);
  if (version !== null) return version >= 5;
  const statements = pineItems(text).filter((item) => item.kind === "statement");
  const code = bare(text);
  if (PYTHON_MARKS.some((mark) => mark.test(code)) || readsForeignObject(statements)) return false;
  if (statements.some(declaresIndicator)) return true;
  if (/(?:^|[^\w.])strategy\s*\(/.test(code)) return false;
  return statements.some(showsPine);
}
