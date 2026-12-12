import type { ReactNode } from "react";
import type { WindowKind } from "../../layout/kinds";
import { BookIcon, BrokersIcon, ChartIcon, FunnelIcon, IndexIntradayIcon, IndicatorIcon, InvestorsIcon, ListIcon, OrderIcon, PreMarketIcon, ProgramIcon, RankingIcon, ScannerIcon, SimilarIcon, TapeMatrixIcon, ThemesIcon, PortfolioIcon, TradesIcon, WhaleIcon } from "../../ui/icons";

export const KIND_ICONS: Record<WindowKind, ({ size }: { size?: number }) => ReactNode> = { chart: ChartIcon, watchlist: ListIcon, screener: FunnelIcon, indicators: IndicatorIcon, trades: TradesIcon, book: BookIcon, program: ProgramIcon, brokers: BrokersIcon, order: OrderIcon, ranking: RankingIcon, premarket: PreMarketIcon, scanner: ScannerIcon, themes: ThemesIcon, tape_matrix: TapeMatrixIcon, whale: WhaleIcon, similar: SimilarIcon, index_intraday: IndexIntradayIcon, investors: InvestorsIcon, portfolio: PortfolioIcon };
