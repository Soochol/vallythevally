import { type ComponentType, useEffect, useState } from "react";
import type { WindowId, WindowKind } from "../../layout/kinds";
import { useCodeStage } from "../../stores/customIndicatorStage";
import { loadScreenPart } from "../shell/screenPart";
import { IndexIntradayHeadTools } from "../index-intraday/IndexIntradayHeadTools";
import { IntegratedBadge } from "../market-window/parts";
import { ScreenerPanel, ScreenerUpdatingMark } from "../screener/ScreenerPanel";
import { WatchPanel } from "../watch/Watchlist";
import { ChartHeadLeadTools, ChartHeadTools } from "./ChartHeadTools";
import { WindowHeadSlotHost } from "./windowHeadSlot";
import { type KindIcon, WINDOW_KIND_ICONS } from "./windowKindIcons";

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

export interface WindowKindView {
  readonly Icon: KindIcon;
  readonly content: WindowContent;
  readonly head?: KindHead;
}

type LoadedWindow = { readonly Body: WindowBody } | { readonly error: unknown };

export function lazyWindow<K extends string>(load: () => Promise<Record<K, WindowBody>>, key: K): WindowContent {
  let pending: Promise<LoadedWindow> | null = null;
  let received: LoadedWindow | null = null;
  const loadOnce = () =>
    (pending ??= load().then((module) => (received = { Body: module[key] })).catch((error: unknown) => {
      pending = null;
      throw error;
    }));
  function Content({ id }: { id: WindowId }) {
    const [loaded, setLoaded] = useState(received);
    useEffect(() => {
      if (loaded !== null) return;
      let mounted = true;
      const show = (next: LoadedWindow) => {
        if (mounted) setLoaded(next);
      };
      loadScreenPart(loadOnce).then(show, (error: unknown) => show({ error }));
      return () => {
        mounted = false;
      };
    }, [loaded]);
    if (loaded === null) return null;
    if ("error" in loaded) throw loaded.error;
    return <loaded.Body id={id} />;
  }
  return { Content, overflow: "hidden", preload: () => void loadOnce().catch(() => {}) };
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
  chart: { Icon: WINDOW_KIND_ICONS.chart, content: lazyWindow(() => import("./ChartWindow"), "ChartWindow"), head: { leadTools: ChartLeadTools, tools: ChartTools } },
  watchlist: { Icon: WINDOW_KIND_ICONS.watchlist, content: eagerWindow(WatchPanel) },
  screener: { Icon: WINDOW_KIND_ICONS.screener, content: eagerWindow(ScreenerPanel), head: { nameBadges: ScreenerUpdatingMark, tools: BodyTools } },
  trades: { Icon: WINDOW_KIND_ICONS.trades, content: lazyWindow(() => import("../trades/TradesWindow"), "TradesWindow"), head: { bodyBadges: BodyBadges, tools: BodyTools } },
  book: { Icon: WINDOW_KIND_ICONS.book, content: lazyWindow(() => import("../book/BookWindow"), "BookWindow"), head: { nameBadges: FollowingVenue, bodyBadges: BodyBadges, tools: BodyTools } },
  program: { Icon: WINDOW_KIND_ICONS.program, content: lazyWindow(() => import("../program/ProgramWindow"), "ProgramWindow") },
  brokers: { Icon: WINDOW_KIND_ICONS.brokers, content: lazyWindow(() => import("../brokers/BrokersWindow"), "BrokersWindow") },
  order: { Icon: WINDOW_KIND_ICONS.order, content: lazyWindow(() => import("../order/OrderWindow"), "OrderWindow"), head: { nameBadges: FollowingVenue, tools: BodyTools } },
  normal_order: { Icon: WINDOW_KIND_ICONS.normal_order, content: lazyWindow(() => import("../order/NormalOrderWindow"), "NormalOrderWindow") },
  ranking: { Icon: WINDOW_KIND_ICONS.ranking, content: lazyWindow(() => import("../ranking/RankingWindow"), "RankingWindow") },
  premarket: { Icon: WINDOW_KIND_ICONS.premarket, content: lazyWindow(() => import("../premarket/PreMarketWindow"), "PreMarketWindow") },
  themes: { Icon: WINDOW_KIND_ICONS.themes, content: lazyWindow(() => import("../themes/ThemesWindow"), "ThemesWindow") },
  tape_matrix: { Icon: WINDOW_KIND_ICONS.tape_matrix, content: lazyWindow(() => import("../tape-matrix/TapeMatrixWindow"), "TapeMatrixWindow") },
  whale: { Icon: WINDOW_KIND_ICONS.whale, content: lazyWindow(() => import("../whale/WhaleWindow"), "WhaleWindow") },
  similar: { Icon: WINDOW_KIND_ICONS.similar, content: lazyWindow(() => import("../similar/SimilarWindow"), "SimilarWindow") },
  index_intraday: { Icon: WINDOW_KIND_ICONS.index_intraday, content: lazyWindow(() => import("../index-intraday/IndexIntradayWindow"), "IndexIntradayWindow"), head: { tools: IndexTools } },
  investors: { Icon: WINDOW_KIND_ICONS.investors, content: lazyWindow(() => import("../investors/InvestorsWindow"), "InvestorsWindow") },
  news: { Icon: WINDOW_KIND_ICONS.news, content: lazyWindow(() => import("../news/NewsWindow"), "NewsWindow") },
};
