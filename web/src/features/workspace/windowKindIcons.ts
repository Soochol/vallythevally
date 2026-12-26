import type { ReactNode } from "react";
import type { WindowKind } from "../../layout/kinds";
import { BookIcon, BrokersIcon, ChartIcon, FunnelIcon, IndexIntradayIcon, InvestorsIcon, ListIcon, NewspaperIcon, NormalOrderIcon, OrderIcon, PreMarketIcon, ProgramIcon, RankingIcon, SimilarIcon, TapeMatrixIcon, ThemesIcon, TradesIcon, WhaleIcon } from "../../ui/icons";

export type KindIcon = ({ size }: { size?: number }) => ReactNode;

export const WINDOW_KIND_ICONS: { readonly [K in WindowKind]: KindIcon } = {
  chart: ChartIcon,
  watchlist: ListIcon,
  screener: FunnelIcon,
  trades: TradesIcon,
  book: BookIcon,
  program: ProgramIcon,
  brokers: BrokersIcon,
  order: OrderIcon,
  normal_order: NormalOrderIcon,
  ranking: RankingIcon,
  premarket: PreMarketIcon,
  themes: ThemesIcon,
  tape_matrix: TapeMatrixIcon,
  whale: WhaleIcon,
  similar: SimilarIcon,
  index_intraday: IndexIntradayIcon,
  investors: InvestorsIcon,
  news: NewspaperIcon,
};
