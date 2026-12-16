import { useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { isIndexCode } from "../../lib/symbol";
import { useSymbolLogo } from "../../stores/symbolLogos";

const MARK_LETTERS = 2;
const NOT_LETTER = /[^\p{L}\p{N}]/gu;

export function symbolMarkText(code: SymbolCode, name: string): string {
  if (isIndexCode(code)) return "지수";
  if (name === code) return "";
  return [...name.replace(NOT_LETTER, "")].slice(0, MARK_LETTERS).join("").toUpperCase();
}

export function SymbolMark({ code, name }: { code: SymbolCode; name: string }) {
  const logo = useSymbolLogo(code);
  const [brokenLogo, setBrokenLogo] = useState<string | null>(null);
  return (
    <span aria-hidden="true" data-symbol-mark={code} className="symbol-mark">
      {logo !== null && logo !== brokenLogo ? <img src={logo} alt="" draggable={false} decoding="async" onError={() => setBrokenLogo(logo)} /> : symbolMarkText(code, name)}
    </span>
  );
}
