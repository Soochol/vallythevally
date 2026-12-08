import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfo } from "../../api/queries";
import type { WindowState } from "../../stores/layout";
import { useActiveWatchlist } from "../../stores/watchlist";

export function WindowSubject({ window }: { window: WindowState }) {
  if (window.kind === "chart") return <SymbolSubject code={window.symbol} />;
  return window.kind === "watchlist" ? <WatchlistSubject /> : null;
}

function WatchlistSubject() {
  const list = useActiveWatchlist();
  return <span className="window-subject">{list.name} <span className="num">{list.symbols.length}</span></span>;
}

function SymbolSubject({ code }: { code: SymbolCode }) {
  const name = useSymbolInfo(code).data?.name ?? code;
  return <span className="window-subject">{name}</span>;
}
