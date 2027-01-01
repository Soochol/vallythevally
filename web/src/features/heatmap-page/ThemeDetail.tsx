import { type ReactNode, type RefObject } from "react";
import type { LeadingSector } from "../../api/generated/LeadingSector";
import { formatKrwCompact, formatPercent } from "../../lib/format";
import { rateSide } from "../../lib/heat/colors";
import { TOUCH_QUERY, useMediaQuery } from "../../lib/media";
import { SortIcon } from "../../ui/icons";
import { ColHead } from "../ui/ColHead";
import { InlineSymbolAdd, type ListProps, RenameField } from "./HeatmapList";
import type { HeatmapSection } from "./HeatmapPage";
import { SectorStars, SilverFill } from "./SectorStars";
import { type HeatmapSettingsPatch, SORT_LABEL, type SortMode } from "./settings";
import { type ListDrag, MIN_STOCK_RATE_SCALE, ThemeRows, type VisibleTheme } from "./ThemeRows";
import { ThemeWatchButton } from "./ThemeWatchMenu";
import { useHoverPlate } from "./useHoverPlate";
import { widestRate } from "./rateMarks";
import "./leadingSectors.css";

export type ThemePanelKind = "adding" | "renaming" | "deleting";

function weightedOf(section: HeatmapSection) {
  const rate = section.theme.summary?.weightedRate ?? null;
  return { rate, text: rate === null ? "–" : formatPercent(rate), side: rate === null ? "none" : rateSide(rate) };
}

interface SortPickProps<T extends string> {
  value: T;
  current: T;
  label: string;
  text?: string;
  onPick(value: T): void;
}

function SortPick<T extends string>({ value, current, label, text = label, onPick }: SortPickProps<T>) {
  const active = value === current;
  return (
    <button type="button" className="ui-colhead-sort hm-sort-pick" aria-label={label} aria-pressed={active} title={`${label} 순으로 놓기`} onClick={() => onPick(value)}>
      {text}
      {active && value !== "custom" && <SortIcon size={12} dir={value === "name" ? "up" : "down"} />}
    </button>
  );
}

function StockPlates({ children }: { children: ReactNode }) {
  const hover = useHoverPlate(".hm-list-row");
  return (
    <div className="hm-row-plates" {...hover.track}>
      <span ref={hover.plate} className="hm-hover-plate" aria-hidden="true" />
      {children}
    </div>
  );
}

interface ThemeDetailProps extends Pick<ListProps, "settings" | "names" | "themes" | "edit" | "onZoom"> {
  theme: VisibleTheme;
  sector: LeadingSector | undefined;
  searching: boolean;
  panel: ThemePanelKind | null;
  dragRef: RefObject<ListDrag | null>;
  onPanel(kind: ThemePanelKind | null): void;
  onDelete(): void;
  onChange(patch: HeatmapSettingsPatch): void;
  onStockDragChange(dragging: boolean): void;
}

export function ThemeDetail({ theme: { section, rows }, sector, settings, names, themes, searching, panel, dragRef, edit, onZoom, onPanel, onDelete, onChange, onStockDragChange }: ThemeDetailProps) {
  const touch = useMediaQuery(TOUCH_QUERY);
  const weighted = weightedOf(section);
  const summary = section.theme.summary;
  const { title } = section;
  const sortBy = (sort: SortMode) => onChange({ sort });

  return (
    <section className="hm-theme-detail" aria-label={`${title} 목록`}>
      <header className="hm-theme-head">
        {panel === "renaming" ? (
          <RenameField
            title={title}
            onCommit={(name) => {
              onPanel(null);
              edit.rename(section.key, name);
            }}
            onCancel={() => onPanel(null)}
          />
        ) : (
          <h2 className="hm-theme-title page-section-title">{title}</h2>
        )}
        <span className="hm-theme-rate" data-side={weighted.side} aria-label={`거래대금 가중 평균 ${weighted.text}`}>{weighted.text}</span>
        {summary && (
          <span className="hm-theme-sub">
            {formatKrwCompact(summary.tradedMillionWon, "short")}
            {" · "}
            <span aria-label={`상승 ${summary.rising} · 하락 ${summary.falling}`}>▲{summary.rising} ▼{summary.falling}</span>
          </span>
        )}
      </header>
      {sector && (
        <div className="hm-theme-reason">
          <SilverFill />
          <SectorStars name={title} stars={sector.stars} />
          <p><a href={sector.article.url} target="_blank" rel="noopener noreferrer">{sector.summary}</a></p>
        </div>
      )}
      <ThemeWatchButton key={`${section.key} watch`} pack={{ name: title, codes: section.symbols }} />
      <div className="hm-theme-actions">
        {panel === "deleting" ? (
          <span className="hm-list-del-confirm">
            <button type="button" className="hm-drop-btn" data-danger="confirm" aria-label={`${title} 지우기 확인`} onClick={onDelete}>지우기</button>
            <button type="button" className="hm-drop-btn" aria-label={`${title} 지우기 취소`} onClick={() => onPanel(null)}>취소</button>
          </span>
        ) : (
          <>
            <button type="button" className="hm-drop-btn" aria-label={`${title} 종목 추가`} aria-pressed={panel === "adding"} onClick={() => onPanel(panel === "adding" ? null : "adding")}>+ 종목 추가</button>
            <button type="button" className="hm-drop-btn" aria-label={`${title} 이름 바꾸기`} onClick={() => onPanel("renaming")}>이름 바꾸기</button>
            <button type="button" className="hm-drop-btn" data-danger="ask" aria-label={`${title} 지우기`} onClick={() => (section.symbols.length === 0 ? onDelete() : onPanel("deleting"))}>지우기</button>
            <button type="button" className="hm-drop-btn" aria-label={`${title} 확대`} onClick={() => onZoom(section.key)}>확대</button>
          </>
        )}
      </div>
      {panel === "adding" && (
        <InlineSymbolAdd
          themeName={title}
          symbols={section.symbols}
          onAdd={(code, name) => edit.addSymbol(section.key, code, name)}
          onClose={() => onPanel(null)}
        />
      )}
      {rows.length === 0 ? (
        <div className="hm-list-empty">
          <span>이 테마에 종목이 없습니다</span>
          <button type="button" onClick={() => onPanel("adding")}>+ 종목 추가</button>
        </div>
      ) : (
        <div key={section.key} className="hm-theme-table">
          <ColHead data-surface="page" className="hm-theme-colhead" role="group" aria-label="종목 정렬">
            <div className="hm-theme-cols">
              <span className="hm-sort-lead">
                <b className="hm-sort-count">종목 {rows.length}</b>
                <SortPick value="custom" current={settings.sort} label={SORT_LABEL.custom} onPick={sortBy} />
                <SortPick value="name" current={settings.sort} label={SORT_LABEL.name} onPick={sortBy} />
                <SortPick value="rate" current={settings.sort} label={SORT_LABEL.rate} onPick={sortBy} />
                <SortPick value="traded" current={settings.sort} label={SORT_LABEL.traded} onPick={sortBy} />
              </span>
            </div>
          </ColHead>
          <StockPlates>
            <ThemeRows
              section={section}
              rows={rows}
              variant="bars"
              rateScale={widestRate(rows, MIN_STOCK_RATE_SCALE)}
              range={settings.range}
              names={names}
              themes={themes}
              desktop
              showRowMore={touch}
              dndEnabled={!searching}
              customSort={settings.sort === "custom"}
              dragRef={dragRef}
              edit={edit}
              onStockDragChange={onStockDragChange}
            />
          </StockPlates>
        </div>
      )}
    </section>
  );
}
