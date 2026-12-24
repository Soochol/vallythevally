import { create } from "zustand";
import type { SymbolCode } from "../../api/generated/SymbolCode";

interface WatchRevealRequest {
  readonly listId: string;
  readonly code: SymbolCode;
}

export const useWatchRevealStore = create<{ readonly request: WatchRevealRequest | null }>(() => ({ request: null }));

export const requestWatchReveal = (listId: string, code: SymbolCode): void =>
  useWatchRevealStore.setState({ request: { listId, code } });
