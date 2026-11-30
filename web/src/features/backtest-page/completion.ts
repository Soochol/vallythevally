import type { ScriptEntry } from "../../wasm/script/script";

const NAME_BEFORE = /[A-Za-z_]\w*$/;
const NAME_AFTER = /^\w*/;

export function prefixAt(source: string, caret: number): string {
  return NAME_BEFORE.exec(source.slice(0, caret))?.[0] ?? "";
}

export function nameAt(source: string, caret: number): string {
  const before = prefixAt(source, caret);
  const after = NAME_AFTER.exec(source.slice(caret))?.[0] ?? "";
  return before + after;
}

export function accept(source: string, caret: number, entry: ScriptEntry): { source: string; caret: number } {
  const prefix = prefixAt(source, caret);
  const call = entry.kind === "function" || entry.kind === "strategy" || entry.kind === "user_function";
  const opens = call && source[caret] !== "(";
  const inserted = entry.name + (opens ? "(" : "");
  const start = caret - prefix.length;
  return { source: source.slice(0, start) + inserted + source.slice(caret), caret: start + inserted.length };
}

export function caretPosition(source: string, caret: number): { line: number; col: number } {
  const before = source.slice(0, caret);
  const line = before.split("\n").length;
  const col = caret - (before.lastIndexOf("\n") + 1);
  return { line, col };
}
