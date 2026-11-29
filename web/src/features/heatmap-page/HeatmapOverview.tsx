import { memo, useMemo } from "react";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import { formatPercent } from "../../lib/format";
import { type ColorRange, rateFill, rateSide } from "../../lib/heat/colors";
import { tradedText } from "./arrange";
import { summarizeOverview } from "./overview";

interface HeatmapOverviewProps {
  themes: readonly HeatmapBoardTheme[];
  range: ColorRange;
  zoomedId: string | null;
  stale: boolean;
  onZoom(themeId: string): void;
}

export const HeatmapOverview = memo(function HeatmapOverview({ themes, range, zoomedId, stale, onZoom }: HeatmapOverviewProps) {
  const data = useMemo(() => summarizeOverview(themes), [themes]);
  if (data.themeCount === 0) return null;

  return (
    <section className="hm-overview" aria-label="히트맵 요약" data-stale={stale ? "" : undefined}>
      <div className="hm-overview-stats">
        <span className="hm-overview-stat" aria-label={`전체 상승 ${data.rising} · 보합 ${data.flat} · 하락 ${data.falling}`}>
          <b data-side="up">▲{data.rising}</b>
          <span className="hm-overview-flat">보합 {data.flat}</span>
          <b data-side="down">▼{data.falling}</b>
        </span>
        <span className="hm-overview-stat">
          <span className="hm-overview-label">거래대금</span>
          <b>{tradedText(data.tradedMillionWon)}</b>
        </span>
        {data.strongest && (
          <span className="hm-overview-stat hm-overview-extremes">
            <span className="hm-overview-label">강함</span>
            <b data-side={rateSide(data.strongest.weightedRate)}>{data.strongest.name}</b>
            {data.weakest && (
              <>
                <span className="hm-overview-sep" aria-hidden="true">·</span>
                <span className="hm-overview-label">약함</span>
                <b data-side={rateSide(data.weakest.weightedRate)}>{data.weakest.name}</b>
              </>
            )}
          </span>
        )}
      </div>
      <div className="hm-overview-chips" role="list" aria-label="테마 빠른 이동">
        {data.chips.map((chip) => {
          const rate = chip.weightedRate;
          const rateText = rate === null ? "–" : formatPercent(rate);
          const side = rate === null ? "none" : rateSide(rate);
          const fill = rate === null ? "var(--raised)" : rateFill(rate, range);
          return (
            <button
              key={chip.id}
              type="button"
              role="listitem"
              className="hm-chip"
              data-theme-chip={chip.id}
              aria-current={zoomedId === chip.id ? "true" : undefined}
              title={`${chip.name} ${rateText} 확대`}
              onClick={() => onZoom(chip.id)}
            >
              <i className="hm-chip-swatch" style={{ background: fill }} aria-hidden="true" />
              <span className="hm-chip-name">{chip.name}</span>
              <span className="hm-chip-rate" data-side={side}>{rateText}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
});
