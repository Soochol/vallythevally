import { memo, useMemo } from "react";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import { formatKrwCompact } from "../../lib/format";
import { HeatmapHeadline } from "./HeatmapHeadline";
import { summarizeOverview } from "./overview";
import { TileReadoutLine } from "./TileReadoutLine";

interface HeatmapOverviewProps {
  themes: readonly HeatmapBoardTheme[];
  stale: boolean;
  showsHeadline: boolean;
  showsPointedTile: boolean;
}

export const HeatmapOverview = memo(function HeatmapOverview({ themes, stale, showsHeadline, showsPointedTile }: HeatmapOverviewProps) {
  const data = useMemo(() => summarizeOverview(themes), [themes]);
  if (data.themeCount === 0) return null;

  return (
    <section className="hm-overview" aria-label="히트맵 요약" data-stale={stale ? "" : undefined}>
      {showsHeadline && <HeatmapHeadline themes={themes} />}
      <div className="hm-overview-read">
        <div className="hm-overview-stats">
          <span className="hm-overview-stat" aria-label={`전체 상승 ${data.rising} · 보합 ${data.flat} · 하락 ${data.falling}`}>
            <b data-side="up">▲{data.rising}</b>
            <span className="hm-overview-flat">보합 {data.flat}</span>
            <b data-side="down">▼{data.falling}</b>
          </span>
          <span className="hm-overview-stat">
            <span className="hm-overview-label">거래대금</span>
            <b>{formatKrwCompact(data.tradedMillionWon, "full")}</b>
          </span>
        </div>
        {showsPointedTile && <TileReadoutLine />}
      </div>
    </section>
  );
});
