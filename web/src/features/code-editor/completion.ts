import type { ScriptEntry } from "../../wasm/script/script";
import { NAME_CHAR, NAME_PATTERN } from "../../lib/codeName";

const NAME_BEFORE = new RegExp(`${NAME_PATTERN}$`);
const NAME_AFTER = new RegExp(`^[${NAME_CHAR}]*`);

export function prefixAt(source: string, caret: number): string {
  return NAME_BEFORE.exec(source.slice(0, caret))?.[0] ?? "";
}

export function nameAt(source: string, caret: number): string {
  const before = prefixAt(source, caret);
  const after = NAME_AFTER.exec(source.slice(caret))?.[0] ?? "";
  return before + after;
}

export function accept(source: string, caret: number, entry: ScriptEntry, start = caret - prefixAt(source, caret).length): { source: string; caret: number } {
  const call = entry.kind === "function" || entry.kind === "strategy" || entry.kind === "user_function";
  const opens = call && source[caret] !== "(";
  const inserted = entry.name + (opens ? "(" : "");
  return { source: source.slice(0, start) + inserted + source.slice(caret), caret: start + inserted.length };
}

export function caretPosition(source: string, caret: number): { line: number; col: number } {
  const before = source.slice(0, caret);
  const line = before.split("\n").length;
  const col = caret - (before.lastIndexOf("\n") + 1);
  return { line, col };
}
