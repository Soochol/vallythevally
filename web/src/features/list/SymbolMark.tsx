import type { SymbolCode } from "../../api/generated/SymbolCode";
import { isIndexCode } from "../../lib/symbol";

const MARK_LETTERS = 2;
const NOT_LETTER = /[^\p{L}\p{N}]/gu;

export function symbolMarkText(code: SymbolCode, name: string): string {
  if (isIndexCode(code)) return "지수";
  if (name === code) return "";
  return [...name.replace(NOT_LETTER, "")].slice(0, MARK_LETTERS).join("").toUpperCase();
}

export function SymbolMark({ code, name }: { code: SymbolCode; name: string }) {
  return <span aria-hidden="true" data-symbol-mark={code} className="symbol-mark">{symbolMarkText(code, name)}</span>;
}
