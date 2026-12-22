import { useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { isIndexCode } from "../../lib/symbol";
import { useSymbolLogo } from "../../stores/symbolLogos";

export type SymbolMarkSize = "name" | "option" | "result" | "row" | "list";

const MARK_LETTERS: Record<SymbolMarkSize, number> = { name: 1, option: 1, result: 1, row: 1, list: 2 };
const NOT_LETTER = /[^\p{L}\p{N}]/gu;

export function symbolMarkText(code: SymbolCode, name: string, size: SymbolMarkSize = "list"): string {
  if (isIndexCode(code)) return "지수";
  if (name === code) return "";
  return [...name.replace(NOT_LETTER, "")].slice(0, MARK_LETTERS[size]).join("").toUpperCase();
}

export function SymbolMark({
  code,
  name,
  size = "list",
  letterOnly = false,
}: {
  code: SymbolCode;
  name: string;
  size?: SymbolMarkSize;
  letterOnly?: boolean;
}) {
  const logo = useSymbolLogo(letterOnly ? "" : code);
  const [brokenLogo, setBrokenLogo] = useState<string | null>(null);
  return (
    <span aria-hidden="true" data-symbol-mark={code} data-size={size} className="symbol-mark">
      {!letterOnly && logo !== null && logo !== brokenLogo ? <img src={logo} alt="" draggable={false} decoding="async" onError={() => setBrokenLogo(logo)} /> : symbolMarkText(code, name, size)}
    </span>
  );
}

export function CompanyMark({ code, name, size }: { code: SymbolCode; name: string; size: SymbolMarkSize }) {
  return isIndexCode(code) ? null : <SymbolMark code={code} name={name} size={size} />;
}
