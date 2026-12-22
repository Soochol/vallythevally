import { memo, useMemo } from "react";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import { formatKrwCompact, formatPercent } from "../../lib/format";
import { type ColorRange, rateFill, rateSide } from "../../lib/heat/colors";
import { themeExtremes } from "./headline";
import { summarizeOverview } from "./overview";

interface HeatmapOverviewProps {
  themes: readonly HeatmapBoardTheme[];
  range: ColorRange;
  zoomedId: string | null;
  stale: boolean;
  showsExtremes: boolean;
  onZoom(themeId: string): void;
}

export const HeatmapOverview = memo(function HeatmapOverview({ themes, range, zoomedId, stale, showsExtremes, onZoom }: HeatmapOverviewProps) {
  const data = useMemo(() => summarizeOverview(themes), [themes]);
  const extremes = useMemo(() => (showsExtremes ? themeExtremes(themes) : null), [showsExtremes, themes]);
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
          <b>{formatKrwCompact(data.tradedMillionWon, "full")}</b>
        </span>
        {extremes && (
          <span className="hm-overview-stat">
            <span className="hm-overview-label">강함</span>
            <b data-side={rateSide(extremes.strongest.rate)}>{extremes.strongest.name}</b>
            {extremes.weakest && (
              <>
                <span className="hm-overview-label">약함</span>
                <b data-side={rateSide(extremes.weakest.rate)}>{extremes.weakest.name}</b>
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
