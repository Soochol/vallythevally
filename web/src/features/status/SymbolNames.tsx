import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";

const SHOWN_NAMES = 8;

export function SymbolNames({ label, codes }: { readonly label: string; readonly codes: readonly SymbolCode[] }) {
  const shown = codes.slice(0, SHOWN_NAMES);
  const infos = useSymbolInfos(shown);
  if (codes.length === 0) return null;
  const names = shown.map((code) => infos.find((info) => info.code === code)?.name ?? code).join(", ");
  const hidden = codes.length - shown.length;
  return (
    <p className="text-text-2" data-testid="limited-symbols">
      {label} {codes.length}개: {names}
      {hidden > 0 && ` 외 ${hidden}개`}
    </p>
  );
}
