import type { SymbolCode } from "./generated/SymbolCode";
import type { WhaleFlowPage } from "./generated/WhaleFlowPage";
import type { WhaleLinesPage } from "./generated/WhaleLinesPage";
import { getJson } from "./http";

export const fetchWhaleFlow = (minWon: number, signal?: AbortSignal): Promise<WhaleFlowPage> =>
  getJson<WhaleFlowPage>(`/api/whales/flow?${new URLSearchParams({ minWon: String(minWon) })}`, signal);

export const fetchWhaleLines = (minWon: number, symbols: readonly SymbolCode[], signal?: AbortSignal): Promise<WhaleLinesPage> =>
  getJson<WhaleLinesPage>(`/api/whales/lines?${new URLSearchParams({ minWon: String(minWon), symbols: symbols.join(",") })}`, signal);
