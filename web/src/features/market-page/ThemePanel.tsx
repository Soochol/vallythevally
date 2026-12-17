import { useMarketThemes } from "../../session/marketOverview";
import { FeedUnavailable } from "./CardPart";
import { ThemeRotationPanel } from "./ThemeRotationPanel";
import { formatCount } from "./marketFormat";

export function ThemePanel({ on, enabled }: { on: boolean; enabled: boolean }) {
  const themes = useMarketThemes({ enabled: enabled && on }).data?.themes;
  const count = themes?.status === "ok" ? themes.value.length : 0;
  return (
    <aside className="mk-sector-panel" data-testid="sector-panel" aria-label="장중 테마 패널">
      {on && count > 0 && (
        <div className="mk-sector-panel-head">
          <span className="mk-panel-meta mk-num">테마 {formatCount(count)}개 · 등락률순</span>
        </div>
      )}
      {on ? <ThemeRotationPanel enabled={enabled} /> : <FeedUnavailable />}
    </aside>
  );
}
