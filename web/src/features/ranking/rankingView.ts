import { create } from "zustand";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";

export interface RankingView {
  readonly mode: "list" | "flow";
  readonly spotlight: SymbolCode | null;
}

const LIST_VIEW: RankingView = { mode: "list", spotlight: null };

interface RankingViewState {
  readonly views: Readonly<Record<WindowId, RankingView>>;
  show(window: WindowId, mode: RankingView["mode"], spotlight?: SymbolCode): void;
}

export const useRankingViewStore = create<RankingViewState>()((set) => ({
  views: {},
  show: (window, mode, spotlight) => set(({ views }) => ({ views: { ...views, [window]: { mode, spotlight: spotlight ?? null } } })),
}));

export const useRankingView = (window: WindowId): RankingView => useRankingViewStore((s) => s.views[window] ?? LIST_VIEW);
