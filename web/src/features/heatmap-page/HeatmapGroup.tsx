import { type DragEvent, memo, useMemo, useState } from "react";
import type { HeatmapThemeSummary } from "../../api/generated/HeatmapThemeSummary";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatKrwCompact, formatPercent } from "../../lib/format";
import { rateSide } from "../../lib/heat/colors";
import { ExpandIcon } from "../../ui/icons";
import { arrange, boardRows } from "./arrange";
import type { HeatmapSection } from "./HeatmapPage";
import { dimmedCodesForTheme } from "./search";
import type { HeatmapSettings } from "./settings";
import { MAP_HEIGHT, MAP_WIDTH, ThemeMap } from "./ThemeMap";
import type { ThemeChoice } from "./themeQuickEdit";

interface GroupProps {
  section: HeatmapSection;
  settings: HeatmapSettings;
  names: ReadonlyMap<SymbolCode, string>;
  themes: readonly ThemeChoice[];
  query: string;
  onReorder(themeId: string, targetId: string, after: boolean): void;
  onZoom(themeId: string): void;
}

const THEME_DRAG_TYPE = "application/x-retrading-theme";
const rightHalf = (event: DragEvent<HTMLElement>) => {
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientX > box.left + box.width / 2;
};

export function BreadthBar({ summary }: { summary: HeatmapThemeSummary }) {
  const total = summary.rising + summary.flat + summary.falling;
  if (total === 0) return null;
  const width = (n: number) => `${(n / total) * 100}%`;
  return (
    <span className="hm-breadth-bar" aria-hidden="true">
      <i data-side="up" style={{ width: width(summary.rising) }} />
      <i data-side="flat" style={{ width: width(summary.flat) }} />
      <i data-side="down" style={{ width: width(summary.falling) }} />
    </span>
  );
}

function Breadth({ summary }: { summary: HeatmapThemeSummary }) {
  return (
    <span className="hm-breadth">
      <BreadthBar summary={summary} />
      <span>
        <span data-side="up">상승 {summary.rising}</span> · 보합 {summary.flat} · <span data-side="down">하락 {summary.falling}</span>
      </span>
    </span>
  );
}

export function SummaryLine({ summary, names }: { summary: HeatmapThemeSummary; names: ReadonlyMap<SymbolCode, string> }) {
  return (
    <p className="hm-summary" aria-label="테마 요약">
      <span>거래대금 <b>{formatKrwCompact(summary.tradedMillionWon, "full")}</b></span>
      <Breadth summary={summary} />
      <span className="hm-leader">대장주 <b>{names.get(summary.leader) ?? summary.leader}</b></span>
    </p>
  );
}

export const HeatmapGroup = memo(function HeatmapGroup({ section, settings, names, themes, query, onReorder, onZoom }: GroupProps) {
  const [dropSide, setDropSide] = useState<"before" | "after" | null>(null);
  const { theme } = section;
  const current = useMemo((): ThemeChoice => ({ id: section.key, name: section.title, symbols: section.symbols }), [section.key, section.title, section.symbols]);
  const rows = useMemo(() => boardRows(theme, names), [theme, names]);
  const arrangement = useMemo(() => arrange(rows, settings.size, settings.sort, MAP_WIDTH, MAP_HEIGHT), [rows, settings.size, settings.sort]);
  const dimmed = useMemo(() => dimmedCodesForTheme(section.title, rows, query), [section.title, rows, query]);
  const weighted = theme.summary?.weightedRate ?? null;
  const missingNames = theme.missing.map((code) => names.get(code) ?? code);
  const themeTraded = theme.summary?.tradedMillionWon ?? 0;

  return (
    <section
      className="hm-group"
      aria-label={`${section.title} 지도`}
      data-group={section.key}
      data-drop-theme={dropSide ?? undefined}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(THEME_DRAG_TYPE)) return;
        event.preventDefault();
        setDropSide(rightHalf(event) ? "after" : "before");
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropSide(null);
      }}
      onDrop={(event) => {
        const dragged = event.dataTransfer.getData(THEME_DRAG_TYPE);
        setDropSide(null);
        if (dragged === "") return;
        event.preventDefault();
        if (dragged !== section.key) onReorder(dragged, section.key, rightHalf(event));
      }}
    >
      <header
        className="hm-group-head"
        draggable
        title="끌어서 순서 바꾸기"
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData(THEME_DRAG_TYPE, section.key);
        }}
      >
        <h2 className="page-part-title">{section.title}</h2>
        <span className="hm-group-count" aria-label={`종목 ${rows.length}`}>{rows.length}</span>
        {theme.summary && <SummaryLine summary={theme.summary} names={names} />}
        <div className="hm-group-rate" data-side={weighted === null ? "none" : rateSide(weighted)} aria-label={`거래대금 가중 평균 ${weighted === null ? "–" : formatPercent(weighted)}`}>
          {weighted === null ? "–" : formatPercent(weighted)}
        </div>
        <button
          type="button"
          className="hm-zoom-btn"
          data-zoom-trigger={section.key}
          aria-label={`${section.title} 확대`}
          title="테마 확대"
          onClick={() => onZoom(section.key)}
        >
          <ExpandIcon size={11} />
        </button>
      </header>
      {rows.length === 0 ? (
        <p className="hm-group-empty">이 테마에 종목이 없습니다</p>
      ) : (
        <ThemeMap
          theme={current}
          arrangement={arrangement}
          range={settings.range}
          themeTraded={themeTraded}
          dimmed={dimmed}
          themes={themes}
          names={names}
        />
      )}
      {missingNames.length > 0 && <p className="hm-group-note" role="note">시세를 받지 못해 요약에서 뺀 종목: {missingNames.join(", ")}</p>}
    </section>
  );
});
