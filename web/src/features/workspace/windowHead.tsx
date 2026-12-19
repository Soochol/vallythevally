import type { ComponentType } from "react";
import type { WindowId, WindowKind } from "../../layout/kinds";
import { closeAvailability, useLayoutStore, type CloseAvailability, type WindowState } from "../../stores/layout";
import { IndexIntradayHeadTools } from "../index-intraday/IndexIntradayHeadTools";
import { IntegratedBadge } from "../market-window/parts";
import { ScreenerUpdatingMark } from "../screener/ScreenerPanel";
import { ChartHeadTools } from "./ChartHeadTools";
import { WindowHeadSlotHost } from "./windowHeadSlot";

export type WindowHeadHost = "window" | "dock";

type HeadPart = ComponentType<{ readonly windowId: WindowId; readonly host: WindowHeadHost }>;

interface KindHead {
  readonly nameBadges?: HeadPart;
  readonly bodyBadges?: HeadPart;
  readonly tools?: HeadPart;
}

const BodyBadges: HeadPart = ({ windowId }) => <WindowHeadSlotHost windowId={windowId} slot="badges" />;
const BodyTools: HeadPart = ({ windowId }) => <WindowHeadSlotHost windowId={windowId} slot="tools" />;
const FollowingVenue: HeadPart = ({ windowId }) => <IntegratedBadge id={windowId} />;
const ChartTools: HeadPart = ({ windowId, host }) => <ChartHeadTools cellId={windowId} variant={host} />;
const IndexTools: HeadPart = ({ windowId, host }) => <IndexIntradayHeadTools windowId={windowId} variant={host} />;

const KIND_HEADS: Partial<Record<WindowKind, KindHead>> = {
  chart: { tools: ChartTools },
  index_intraday: { tools: IndexTools },
  screener: { nameBadges: ScreenerUpdatingMark },
  order: { nameBadges: FollowingVenue },
  book: { nameBadges: FollowingVenue, bodyBadges: BodyBadges, tools: BodyTools },
  trades: { bodyBadges: BodyBadges, tools: BodyTools },
};

type WindowHeadProps = { readonly window: Pick<WindowState, "id" | "kind">; readonly host: WindowHeadHost };

function KindHeadPart({ window, host, part }: WindowHeadProps & { readonly part: keyof KindHead }) {
  const Part = KIND_HEADS[window.kind]?.[part];
  return Part ? <Part key={window.id} windowId={window.id} host={host} /> : null;
}

export function WindowNameBadges(props: WindowHeadProps) {
  return <KindHeadPart {...props} part="nameBadges" />;
}

export function WindowBodyBadges(props: WindowHeadProps) {
  return <KindHeadPart {...props} part="bodyBadges" />;
}

export function WindowHeadTools(props: WindowHeadProps) {
  return <KindHeadPart {...props} part="tools" />;
}

export function useCloseAvailability(window: { readonly kind: WindowKind }): CloseAvailability {
  return useLayoutStore((s) => closeAvailability(s.layout, window));
}
