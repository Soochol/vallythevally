import { lazy, type ComponentType, type ReactNode } from "react";
import type { WindowId, WindowKind } from "../../layout/kinds";
import { useCodeStage } from "../../stores/customIndicatorStage";
import { loadScreenPart } from "../shell/screenPart";
import { BookIcon, BrokersIcon, ChartIcon, FunnelIcon, IndexIntradayIcon, InvestorsIcon, ListIcon, NewspaperIcon, NormalOrderIcon, OrderIcon, PreMarketIcon, ProgramIcon, RankingIcon, SimilarIcon, TapeMatrixIcon, ThemesIcon, TradesIcon, WhaleIcon } from "../../ui/icons";
import { IndexIntradayHeadTools } from "../index-intraday/IndexIntradayHeadTools";
import { IntegratedBadge } from "../market-window/parts";
import { ScreenerPanel, ScreenerUpdatingMark } from "../screener/ScreenerPanel";
import { WatchPanel } from "../watch/Watchlist";
import { ChartHeadLeadTools, ChartHeadTools } from "./ChartHeadTools";
import { ChartWindow } from "./ChartWindow";
import { WindowHeadSlotHost } from "./windowHeadSlot";

type WindowBody = ComponentType<{ id: WindowId }>;
export type WindowContent = { readonly Content: WindowBody; readonly overflow: "auto" | "hidden"; readonly preload: () => void };

export type WindowHeadHost = "window" | "dock";
type HeadPartProps = { readonly windowId: WindowId; readonly host: WindowHeadHost };
type HeadPart = ComponentType<HeadPartProps>;

export interface KindHead {
  readonly nameBadges?: HeadPart;
  readonly bodyBadges?: HeadPart;
  readonly leadTools?: HeadPart;
  readonly tools?: HeadPart;
}

export type KindIcon = ({ size }: { size?: number }) => ReactNode;

export interface WindowKindView {
  readonly Icon: KindIcon;
  readonly content: WindowContent;
  readonly head?: KindHead;
}

export function lazyWindow<K extends string>(load: () => Promise<Record<K, WindowBody>>, key: K): WindowContent {
  let pending: Promise<Record<K, WindowBody>> | null = null;
  const loadOnce = () =>
    (pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    }));
  return {
    Content: lazy<WindowBody>(() => loadScreenPart(loadOnce).then((module) => ({ default: module[key] }))),
    overflow: "hidden",
    preload: () => void loadOnce().catch(() => {}),
  };
}

const eagerWindow = (Content: WindowBody): WindowContent => ({ Content, overflow: "hidden", preload: () => {} });

const BodyBadges: HeadPart = ({ windowId }) => <WindowHeadSlotHost windowId={windowId} slot="badges" />;
const BodyTools: HeadPart = ({ windowId }) => <WindowHeadSlotHost windowId={windowId} slot="tools" />;
const FollowingVenue: HeadPart = ({ windowId }) => <IntegratedBadge id={windowId} />;
function ChartLeadTools({ windowId, host }: HeadPartProps) {
  const staged = useCodeStage((s) => s.windowId === windowId);
  return staged ? null : <ChartHeadLeadTools cellId={windowId} variant={host} />;
}
function ChartTools({ windowId, host }: HeadPartProps) {
  const staged = useCodeStage((s) => s.windowId === windowId);
  return staged ? null : <ChartHeadTools cellId={windowId} variant={host} />;
}
const IndexTools: HeadPart = ({ windowId, host }) => <IndexIntradayHeadTools windowId={windowId} variant={host} />;

export const WINDOW_KIND_VIEWS: { readonly [K in WindowKind]: WindowKindView } = {
  chart: { Icon: ChartIcon, content: eagerWindow(ChartWindow), head: { leadTools: ChartLeadTools, tools: ChartTools } },
  watchlist: { Icon: ListIcon, content: eagerWindow(WatchPanel) },
  screener: { Icon: FunnelIcon, content: eagerWindow(ScreenerPanel), head: { nameBadges: ScreenerUpdatingMark, tools: BodyTools } },
  trades: { Icon: TradesIcon, content: lazyWindow(() => import("../trades/TradesWindow"), "TradesWindow"), head: { bodyBadges: BodyBadges, tools: BodyTools } },
  book: { Icon: BookIcon, content: lazyWindow(() => import("../book/BookWindow"), "BookWindow"), head: { nameBadges: FollowingVenue, bodyBadges: BodyBadges, tools: BodyTools } },
  program: { Icon: ProgramIcon, content: lazyWindow(() => import("../program/ProgramWindow"), "ProgramWindow") },
  brokers: { Icon: BrokersIcon, content: lazyWindow(() => import("../brokers/BrokersWindow"), "BrokersWindow") },
  order: { Icon: OrderIcon, content: lazyWindow(() => import("../order/OrderWindow"), "OrderWindow"), head: { nameBadges: FollowingVenue, tools: BodyTools } },
  normal_order: { Icon: NormalOrderIcon, content: lazyWindow(() => import("../order/NormalOrderWindow"), "NormalOrderWindow") },
  ranking: { Icon: RankingIcon, content: lazyWindow(() => import("../ranking/RankingWindow"), "RankingWindow") },
  premarket: { Icon: PreMarketIcon, content: lazyWindow(() => import("../premarket/PreMarketWindow"), "PreMarketWindow") },
  themes: { Icon: ThemesIcon, content: lazyWindow(() => import("../themes/ThemesWindow"), "ThemesWindow") },
  tape_matrix: { Icon: TapeMatrixIcon, content: lazyWindow(() => import("../tape-matrix/TapeMatrixWindow"), "TapeMatrixWindow") },
  whale: { Icon: WhaleIcon, content: lazyWindow(() => import("../whale/WhaleWindow"), "WhaleWindow") },
  similar: { Icon: SimilarIcon, content: lazyWindow(() => import("../similar/SimilarWindow"), "SimilarWindow") },
  index_intraday: { Icon: IndexIntradayIcon, content: lazyWindow(() => import("../index-intraday/IndexIntradayWindow"), "IndexIntradayWindow"), head: { tools: IndexTools } },
  investors: { Icon: InvestorsIcon, content: lazyWindow(() => import("../investors/InvestorsWindow"), "InvestorsWindow") },
  news: { Icon: NewspaperIcon, content: lazyWindow(() => import("../news/NewsWindow"), "NewsWindow") },
};
