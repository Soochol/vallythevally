import { type DragEvent, Fragment, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { COPY_KEY_NAME, copyKeyHeld } from "../../lib/copyKey";
import { formatKrwCompact, formatPercent } from "../../lib/format";
import { needsStrongInk, rateFill, rateSide } from "../../lib/heat/colors";
import { TOUCH_QUERY, useMediaQuery } from "../../lib/media";
import { SortIcon } from "../../ui/icons";
import { ColHead } from "../ui/ColHead";
import { useSlidingPlate } from "../overlay/slidingPlate";
import { EmptyState } from "../overlay/State";
import { InlineSymbolAdd, type ListProps, RenameField } from "./HeatmapList";
import type { HeatmapSection } from "./HeatmapPage";
import { normalizeSearchQuery } from "./search";
import { type HeatmapSettings, type HeatmapSettingsPatch, ORDER_LABEL, SORT_LABEL, type SortMode } from "./settings";
import { useThemeSelection } from "./themeSelection";
import { type ListDrag, MIN_STOCK_RATE_SCALE, ThemeRows, useVisibleThemes, type VisibleTheme } from "./ThemeRows";
import type { InlineEditActions } from "./useHeatmapInlineEdit";
import { useHoverPlate } from "./useHoverPlate";
import { stillLabel, widestRate, wingsOf } from "./wings";

type ThemePanel = { kind: "adding" | "renaming" | "deleting"; themeId: string };

function weightedOf(section: HeatmapSection) {
  const rate = section.theme.summary?.weightedRate ?? null;
  return { rate, text: rate === null ? "–" : formatPercent(rate), side: rate === null ? "none" : rateSide(rate) };
}

type ThemeSide = "up" | "still" | "down";

function sideLabel(side: ThemeSide, themes: readonly VisibleTheme[]): string | null {
  if (side === "up") return `오른 테마 ${themes.length}`;
  if (side === "down") return `내린 테마 ${themes.length}`;
  const unquoted = themes.filter(({ section }) => weightedOf(section).rate === null).length;
  return stillLabel(themes.length - unquoted, unquoted);
}

function themesBySide(themes: readonly VisibleTheme[]): { side: ThemeSide; themes: VisibleTheme[] }[] {
  const sideOf = ({ section }: VisibleTheme): ThemeSide => {
    const { side } = weightedOf(section);
    return side === "up" || side === "down" ? side : "still";
  };
  return (["up", "still", "down"] as const).map((side) => ({ side, themes: themes.filter((theme) => sideOf(theme) === side) })).filter((group) => group.themes.length > 0);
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

const chosenThemeItem = (box: HTMLElement) => box.querySelector<HTMLElement>(".hm-theme-pick[aria-current=true]")?.parentElement ?? null;

function ThemeList({ children }: { children: ReactNode }) {
  const { box, plate } = useSlidingPlate<HTMLDivElement>("y", chosenThemeItem);
  const hover = useHoverPlate(".hm-theme-pick");
  return (
    <div ref={box} className="hm-row-plates" {...hover.track}>
      <span ref={hover.plate} className="hm-hover-plate" aria-hidden="true" />
      <span ref={plate} className="hm-chosen-plate" aria-hidden="true" />
      <ul className="hm-theme-list" aria-label="테마">{children}</ul>
    </div>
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

interface ThemeItemProps {
  section: HeatmapSection;
  selected: boolean;
  range: HeatmapSettings["range"];
  dndEnabled: boolean;
  dragRef: RefObject<ListDrag | null>;
  edit: InlineEditActions;
  onSelect(themeId: string): void;
  onStep(event: KeyboardEvent<HTMLElement>, step: 1 | -1): void;
  onStockDragChange(dragging: boolean): void;
}

function ThemeItem({ section, selected, range, dndEnabled, dragRef, edit, onSelect, onStep, onStockDragChange }: ThemeItemProps) {
  const root = useRef<HTMLLIElement>(null);
  const [dragging, setDragging] = useState(false);
  const [themeDrop, setThemeDrop] = useState<"before" | "after" | null>(null);
  const [stockDrop, setStockDrop] = useState<"move" | "copy" | null>(null);
  const weighted = weightedOf(section);
  const summary = section.theme.summary;

  useEffect(() => {
    if (selected) root.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const clearMarks = () => {
    setThemeDrop(null);
    setStockDrop(null);
  };
  const dropSide = (event: DragEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY > box.top + box.height / 2 ? "after" : "before";
  };

  return (
    <li
      ref={root}
      className="hm-theme-item"
      data-theme-id={section.key}
      data-dragging={dragging ? "" : undefined}
      data-drop-theme={themeDrop ?? undefined}
      data-drop-stock={stockDrop ?? undefined}
      onDragOver={(event) => {
        const drag = dragRef.current;
        if (drag?.kind === "group" && dndEnabled && drag.themeId !== section.key) {
          event.preventDefault();
          setThemeDrop(dropSide(event));
        } else if (drag?.kind === "stock" && drag.fromThemeId !== section.key) {
          event.preventDefault();
          setStockDrop(copyKeyHeld(event) ? "copy" : "move");
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) clearMarks();
      }}
      onDrop={(event) => {
        const drag = dragRef.current;
        if (!drag) return;
        event.preventDefault();
        if (drag.kind === "group" && dndEnabled && drag.themeId !== section.key) {
          edit.reorderTheme(drag.themeId, section.key, dropSide(event) === "after");
        } else if (drag.kind === "stock" && drag.fromThemeId !== section.key) {
          edit.transferStock(drag.fromThemeId, section.key, drag.code, { copy: copyKeyHeld(event) });
        }
        clearMarks();
        onStockDragChange(false);
        dragRef.current = null;
      }}
    >
      <div
        role="button"
        tabIndex={0}
        className="hm-theme-pick"
        aria-current={selected ? "true" : undefined}
        data-zoom-trigger={section.key}
        draggable={dndEnabled}
        onClick={() => onSelect(section.key)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect(section.key);
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            onStep(event, event.key === "ArrowDown" ? 1 : -1);
          }
        }}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", section.key);
          dragRef.current = { kind: "group", themeId: section.key };
          setDragging(true);
        }}
        onDragEnd={() => {
          setDragging(false);
          dragRef.current = null;
        }}
      >
        <span className="hm-theme-name">{section.title}</span>
        {stockDrop ? (
          <span className="hm-list-drop-pill" data-mode={stockDrop}>{stockDrop === "copy" ? "+ 복제" : "이동"}</span>
        ) : (
          <span className="hm-theme-traded">{summary ? formatKrwCompact(summary.tradedMillionWon, "short") : "–"}</span>
        )}
        <span
          className="hm-theme-chip"
          data-side={weighted.side}
          data-strong={weighted.rate !== null && needsStrongInk(weighted.rate, range)}
          style={{ backgroundColor: weighted.rate === null ? "var(--raised)" : rateFill(weighted.rate, range) }}
        >
          {weighted.text}
        </span>
      </div>
    </li>
  );
}

interface ThemeDetailProps extends Pick<ListProps, "settings" | "names" | "themes" | "edit" | "onZoom"> {
  theme: VisibleTheme;
  searching: boolean;
  panel: ThemePanel["kind"] | null;
  dragRef: RefObject<ListDrag | null>;
  onPanel(kind: ThemePanel["kind"] | null): void;
  onDelete(): void;
  onChange(patch: HeatmapSettingsPatch): void;
  onStockDragChange(dragging: boolean): void;
}

function ThemeDetail({ theme: { section, rows }, settings, names, themes, searching, panel, dragRef, edit, onZoom, onPanel, onDelete, onChange, onStockDragChange }: ThemeDetailProps) {
  const touch = useMediaQuery(TOUCH_QUERY);
  const wings = useMemo(() => wingsOf(rows), [rows]);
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
      </header>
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
          <div className="hm-wing-heads">
            <span data-side="down">내린 종목 {wings.down}</span>
            <span data-side="up">오른 종목 {wings.up}</span>
          </div>
          <StockPlates>
            <ThemeRows
              section={section}
              rows={rows}
              variant="wings"
              wings={wings}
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

interface ThemeBrowserProps extends ListProps {
  orderSettled: boolean;
  onChange(patch: HeatmapSettingsPatch): void;
}

export function ThemeBrowser({ orderSettled, sections, settings, names, themes, query, edit, onZoom, onChange }: ThemeBrowserProps) {
  const selectedId = useThemeSelection((state) => state.themeId);
  const select = useThemeSelection((state) => state.select);
  const [panel, setPanel] = useState<ThemePanel | null>(null);
  const [draggingStock, setDraggingStock] = useState(false);
  const dragRef = useRef<ListDrag | null>(null);
  const searching = normalizeSearchQuery(query) !== "";
  const found = useVisibleThemes(sections, names, settings.sort, query);
  const sides = useMemo(() => (settings.order === "rate" ? themesBySide(found) : null), [settings.order, found]);
  const visible = useMemo(() => sides?.flatMap((group) => group.themes) ?? found, [sides, found]);
  const shown = visible.find(({ section }) => section.key === selectedId) ?? visible[0];
  const firstId = sections[0]?.key;
  const selectionMissing = !sections.some((section) => section.key === selectedId);

  useEffect(() => {
    if (orderSettled && selectionMissing && firstId !== undefined) select(firstId);
  }, [orderSettled, selectionMissing, firstId, select]);

  useEffect(() => {
    if (edit.justCreatedId === null) return;
    select(edit.justCreatedId);
    setPanel({ kind: "adding", themeId: edit.justCreatedId });
    edit.clearJustCreated();
  }, [edit, select]);

  if (!shown) return <EmptyState title="조건에 맞는 종목이 없습니다" />;

  const shownId = shown.section.key;
  const step = (event: KeyboardEvent<HTMLElement>, by: 1 | -1) => {
    const items = [...event.currentTarget.closest("ul")!.querySelectorAll<HTMLElement>(".hm-theme-pick")];
    const index = items.indexOf(event.currentTarget) + by;
    const next = visible[index];
    event.preventDefault();
    if (!next) return;
    select(next.section.key);
    items[index]?.focus();
  };
  const orderBy = (order: HeatmapSettings["order"]) => onChange({ order });
  const deleteShown = () => {
    const index = sections.findIndex((section) => section.key === shownId);
    const neighbor = sections[index + 1] ?? sections[index - 1];
    setPanel(null);
    if (neighbor) select(neighbor.key);
    edit.removeTheme(shownId);
  };

  return (
    <div className="hm-theme-browser">
      <div className="hm-theme-nav">
        <ColHead data-surface="page" className="hm-theme-colhead" role="group" aria-label="테마 순서">
          <div className="hm-theme-nav-cols">
            <span className="hm-sort-lead">
              <b className="hm-sort-count">테마 {visible.length}</b>
              <SortPick value="custom" current={settings.order} label={ORDER_LABEL.custom} onPick={orderBy} />
            </span>
            <span data-align="end"><SortPick value="traded" current={settings.order} label={ORDER_LABEL.traded} onPick={orderBy} /></span>
            <span data-align="end"><SortPick value="rate" current={settings.order} label={ORDER_LABEL.rate} text="등락률" onPick={orderBy} /></span>
          </div>
        </ColHead>
        <ThemeList>
          {(sides ?? [{ side: null, themes: visible }]).map((group) => (
            <Fragment key={group.side}>
              {group.side && <li className="hm-theme-side" data-side={group.side} aria-hidden="true">{sideLabel(group.side, group.themes)}</li>}
              {group.themes.map(({ section }) => (
                <ThemeItem
                  key={section.key}
                  section={section}
                  selected={section.key === shownId}
                  range={settings.range}
                  dndEnabled={!searching}
                  dragRef={dragRef}
                  edit={edit}
                  onSelect={select}
                  onStep={step}
                  onStockDragChange={setDraggingStock}
                />
              ))}
            </Fragment>
          ))}
        </ThemeList>
      </div>
      <ThemeDetail
        theme={shown}
        names={names}
        themes={themes}
        searching={searching}
        settings={settings}
        onChange={onChange}
        panel={panel?.themeId === shownId ? panel.kind : null}
        dragRef={dragRef}
        edit={edit}
        onZoom={onZoom}
        onPanel={(kind) => setPanel(kind && { kind, themeId: shownId })}
        onDelete={deleteShown}
        onStockDragChange={setDraggingStock}
      />
      {draggingStock && <p className="hm-drag-hint" role="status">왼쪽 테마에 놓으면 옮기고, {COPY_KEY_NAME}를 누르면 복제</p>}
    </div>
  );
}
