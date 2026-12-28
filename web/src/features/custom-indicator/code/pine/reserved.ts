import { highlightLine } from "../../../code-editor/codeTokens";
import { ENTRIES } from "../../dictionary/dictionary";
import { UNAVAILABLE } from "../../dictionary/unavailable";

const BEYOND_THE_DICTIONARY = [
  "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
  "open", "eval", "exec", "compile", "input", "print", "globals", "locals", "vars", "getattr", "setattr", "delattr",
  "plot", "mark", "fill", "alert", "param", "tf", "range", "fills", "holdout", "size_equal", "size_risk", "size_volatility", "session", "time", "na",
];

let names: ReadonlySet<string> | null = null;

export function reservedNames(): ReadonlySet<string> {
  names ??= new Set([...BEYOND_THE_DICTIONARY, ...ENTRIES.filter((entry) => entry.kind === "material" || entry.kind === "function").map((entry) => entry.name), ...UNAVAILABLE.map((entry) => entry.name)]);
  return names;
}

export const isReserved = (name: string) => name.startsWith("__") || reservedNames().has(name) || highlightLine(name)[0]?.kind !== "plain";
