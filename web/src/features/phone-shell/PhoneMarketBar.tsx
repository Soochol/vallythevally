import { HeatmapIcon, InvestorsIcon, MarketIcon, RankingIcon } from "../../ui/icons";
import { PhoneBottomBar, type PhoneBottomBarItems } from "./PhoneBottomBar";
import type { PhoneMarketTabId } from "./routes";

export type PhoneMarketBarId = "today" | PhoneMarketTabId;

const PHONE_MARKET_BAR_ITEMS: PhoneBottomBarItems<PhoneMarketBarId> = [
  { id: "today", label: "오늘", icon: <MarketIcon size={18} /> },
  { id: "flow", label: "수급", icon: <InvestorsIcon size={18} /> },
  { id: "rotation", label: "업종 · 테마", icon: <HeatmapIcon size={18} /> },
  { id: "breadth", label: "등락 · 공시", icon: <RankingIcon size={18} /> },
];

export interface PhoneMarketBarProps {
  readonly activeId: PhoneMarketBarId;
  readonly onOpenToday: () => void;
  readonly onOpenTab: (tab: PhoneMarketTabId) => void;
}

export function PhoneMarketBar({ activeId, onOpenToday, onOpenTab }: PhoneMarketBarProps) {
  return (
    <PhoneBottomBar
      label="시장 하단 메뉴"
      items={PHONE_MARKET_BAR_ITEMS}
      activeId={activeId}
      onSelect={(id) => (id === "today" ? onOpenToday() : onOpenTab(id))}
    />
  );
}
