import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfo } from "../../api/queries";
import type { WindowState } from "../../stores/layout";

export function WindowSubject({ window }: { window: WindowState }) {
  return window.kind === "chart" ? <SymbolSubject code={window.symbol} /> : null;
}

function SymbolSubject({ code }: { code: SymbolCode }) {
  const name = useSymbolInfo(code).data?.name ?? code;
  return <span className="window-subject">{name}</span>;
}
