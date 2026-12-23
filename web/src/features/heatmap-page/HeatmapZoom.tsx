import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatPercent } from "../../lib/format";
import { rateSide } from "../../lib/heat/colors";
import { DESKTOP_QUERY, TOUCH_QUERY, useMediaQuery } from "../../lib/media";
import { MoreIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { useSendSymbol } from "../pages/sendSymbol";
import { arrange, boardRows, sortRows, type SnapshotRow } from "./arrange";
import { SummaryLine } from "./HeatmapGroup";
import { InlineSymbolAdd, RenameField } from "./HeatmapList";
import { type ListDrag, ListRow } from "./ThemeRows";
import type { HeatmapSection } from "./HeatmapPage";
import { dimmedCodesForTheme, filterThemeRows, normalizeSearchQuery } from "./search";
import type { HeatmapSettings } from "./settings";
import { MAP_HEIGHT, MAP_WIDTH, ThemeMap } from "./ThemeMap";
import { TileMenu, type TileMenuState } from "./TileMenu";
import type { ThemeChoice } from "./themeQuickEdit";
import { putWatchSymbolAtPutTarget } from "../watch/watchlistEdits";
import { useElementSize } from "./useElementSize";
import type { InlineEditActions } from "./useHeatmapInlineEdit";
import { useNumberColumnStyle } from "./widestNumbers";

const SNAP_PX = 8;

interface HeatmapZoomProps {
  section: HeatmapSection;
  sections: readonly HeatmapSection[];
  settings: HeatmapSettings;
  names: ReadonlyMap<SymbolCode, string>;
  themes: readonly ThemeChoice[];
  query: string;
  edit: InlineEditActions;
  onExit(): void;
  onSelectTheme(themeId: string): void;
}

export function HeatmapZoom({
  section,
  sections,
  settings,
  names,
  themes,
  query,
  edit,
  onExit,
  onSelectTheme,
}: HeatmapZoomProps) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const touch = useMediaQuery(TOUCH_QUERY);
  const showRowMore = !desktop || touch;
  const send = useSendSymbol();
  const mapWrapRef = useRef<HTMLDivElement>(null);
  const listRootRef = useRef<HTMLUListElement>(null);
  const zoomMenuBtn = useRef<HTMLButtonElement>(null);
  const dragRef = useRef<ListDrag | null>(null);

  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [menu, setMenu] = useState<TileMenuState | null>(null);
  const [rowMark, setRowMark] = useState<{ code: SymbolCode; mark: "before" | "after" } | null>(null);

  useEffect(() => {
    setAdding(false);
    setRenaming(false);
    setDeleting(false);
    setZoomMenuOpen(false);
    setMenu(null);
    setRowMark(null);
  }, [section.key]);

  const measured = useElementSize(mapWrapRef);
  const snappedW = Math.floor(measured.w / SNAP_PX) * SNAP_PX;
  const snappedH = Math.floor(measured.h / SNAP_PX) * SNAP_PX;
  const layoutW = snappedW > 0 ? snappedW : MAP_WIDTH;
  const layoutH = snappedH > 0 ? snappedH : MAP_HEIGHT;

  const current = useMemo((): ThemeChoice => ({ id: section.key, name: section.title, symbols: section.symbols }), [section.key, section.title, section.symbols]);
  const rows = useMemo(() => boardRows(section.theme, names), [section.theme, names]);
  const arrangement = useMemo(() => arrange(rows, settings.size, settings.sort, layoutW, layoutH), [rows, settings.size, settings.sort, layoutW, layoutH]);
  const dimmed = useMemo(() => dimmedCodesForTheme(section.title, rows, query), [section.title, rows, query]);

  const needle = normalizeSearchQuery(query);
  const sortedRows = useMemo(() => sortRows(rows, settings.sort), [rows, settings.sort]);
  const visibleRows = useMemo(() => (needle ? filterThemeRows(section.title, sortedRows, needle) : sortedRows), [section.title, sortedRows, needle]);
  const numberColumnStyle = useNumberColumnStyle(visibleRows);

  const nonEmpty = useMemo(() => sections.filter((item) => item.symbols.length > 0), [sections]);
  const currentNonEmptyIndex = nonEmpty.findIndex((item) => item.key === section.key);
  const canStep = nonEmpty.length > 1 || (nonEmpty.length === 1 && currentNonEmptyIndex === -1);
  const prevTheme = canStep
    ? nonEmpty[currentNonEmptyIndex >= 0 ? (currentNonEmptyIndex - 1 + nonEmpty.length) % nonEmpty.length : nonEmpty.length - 1]!
    : null;
  const nextTheme = canStep
    ? nonEmpty[currentNonEmptyIndex >= 0 ? (currentNonEmptyIndex + 1) % nonEmpty.length : 0]!
    : null;

  const weighted = section.theme.summary?.weightedRate ?? null;
  const weightedText = weighted === null ? "–" : formatPercent(weighted);
  const weightedSide = weighted === null ? "none" : rateSide(weighted);
  const missingNames = section.theme.missing.map((code) => names.get(code) ?? code);
  const themeTraded = section.theme.summary?.tradedMillionWon ?? 0;

  const clearMarks = useCallback(() => setRowMark(null), []);
  const handleRowMark = useCallback((code: SymbolCode, mark: "before" | "after" | null) => {
    setRowMark((currentMark) => {
      if (mark === null) return currentMark?.code === code ? null : currentMark;
      if (currentMark?.code === code && currentMark.mark === mark) return currentMark;
      return { code, mark };
    });
  }, []);
  const sendRow = useCallback((row: SnapshotRow) => send({ code: row.code, name: row.name }), [send]);
  const openListMenu = useCallback((code: SymbolCode, x: number, y: number) => {
    const target =
      listRootRef.current?.querySelector<HTMLElement>(`.hm-list-row[data-code="${code}"]`) ??
      listRootRef.current?.querySelector<HTMLElement>(`.hm-list-phone-row[data-code="${code}"] .phone-stock-row`);
    target?.focus();
    setMenu({ code, kind: "actions", x, y });
  }, []);
  const reorderRow = useCallback((code: SymbolCode, targetCode: SymbolCode, after: boolean) => edit.reorderSymbol(section.key, code, targetCode, after), [edit, section.key]);
  const transferRow = useCallback((fromId: string, code: SymbolCode, copy: boolean, targetCode: SymbolCode, after: boolean) => {
    edit.transferStock(fromId, section.key, code, { copy, targetCode, after });
  }, [edit, section.key]);

  const phoneZoomMenuItems: MenuItem[] = [
    { kind: "action", label: "종목 추가", onSelect: () => setAdding((open) => !open) },
    { kind: "action", label: "이름 바꾸기", onSelect: () => setRenaming(true) },
    ...(prevTheme ? [{ kind: "action" as const, label: `이전 테마 · ${prevTheme.title}`, onSelect: () => onSelectTheme(prevTheme.key) }] : []),
    ...(nextTheme ? [{ kind: "action" as const, label: `다음 테마 · ${nextTheme.title}`, onSelect: () => onSelectTheme(nextTheme.key) }] : []),
    { kind: "separator" },
    {
      kind: "action",
      label: "지우기",
      danger: true,
      onSelect: () => {
        if (section.symbols.length === 0) edit.removeTheme(section.key);
        else setDeleting(true);
      },
    },
  ];

  return (
    <section className="hm-zoom" aria-label={`${section.title} 확대`}>
      {!desktop ? (
        <header className="phone-hm-zoom-bar">
          <button type="button" className="phone-hm-zoom-back" onClick={onExit}>
            ← 전체 지도
          </button>
          {renaming ? (
            <RenameField
              title={section.title}
              onCommit={(nextName) => {
                setRenaming(false);
                edit.rename(section.key, nextName);
              }}
              onCancel={() => setRenaming(false)}
            />
          ) : (
            <h2 className="phone-hm-zoom-title">{section.title}</h2>
          )}
          {!renaming && (
            <span className="phone-hm-zoom-rate" data-side={weightedSide} aria-label={`거래대금 가중 평균 ${weightedText}`}>
              {weightedText}
            </span>
          )}
          {deleting ? (
            <span className="hm-list-del-confirm">
              <button type="button" className="hm-list-mini" data-danger="" aria-label={`${section.title} 지우기 확인`} onClick={() => { setDeleting(false); edit.removeTheme(section.key); }}>
                지우기
              </button>
              <button type="button" className="hm-list-mini" aria-label={`${section.title} 지우기 취소`} onClick={() => setDeleting(false)}>
                취소
              </button>
            </span>
          ) : (
            <>
              <button
                ref={zoomMenuBtn}
                type="button"
                className="phone-shell-icon-btn"
                aria-label={`${section.title} 메뉴`}
                aria-haspopup="menu"
                aria-expanded={zoomMenuOpen}
                onClick={() => setZoomMenuOpen((open) => !open)}
              >
                <MoreIcon size={18} />
              </button>
              {zoomMenuOpen && (
                <Menu
                  label={`${section.title} 메뉴`}
                  root={zoomMenuBtn}
                  items={phoneZoomMenuItems}
                  onClose={() => setZoomMenuOpen(false)}
                />
              )}
            </>
          )}
        </header>
      ) : (
      <header className="hm-zoom-crumb">
        <button type="button" className="hm-zoom-back" onClick={onExit}>
          ‹ 전체 테마
        </button>
        <span className="hm-zoom-sep" aria-hidden="true">›</span>
        {renaming ? (
          <RenameField
            title={section.title}
            onCommit={(nextName) => {
              setRenaming(false);
              edit.rename(section.key, nextName);
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <h2 className="hm-zoom-title page-section-title">{section.title}</h2>
        )}
        <span className="hm-zoom-rate" data-side={weightedSide} aria-label={`거래대금 가중 평균 ${weightedText}`}>
          {weightedText}
        </span>
        <span className="hm-zoom-spacer" />
        <kbd className="hm-zoom-kbd">Esc</kbd>
        <button
          type="button"
          className="btn btn-sm"
          disabled={!prevTheme}
          aria-label={prevTheme ? `이전 테마: ${prevTheme.title}` : "이전 테마 없음"}
          onClick={() => prevTheme && onSelectTheme(prevTheme.key)}
        >
          ‹ 이전
        </button>
        <button
          type="button"
          className="btn btn-sm"
          disabled={!nextTheme}
          aria-label={nextTheme ? `다음 테마: ${nextTheme.title}` : "다음 테마 없음"}
          onClick={() => nextTheme && onSelectTheme(nextTheme.key)}
        >
          다음 ›
        </button>
      </header>
      )}

      <div className="hm-zoom-layout">
        <div className="hm-zoom-map-col">
          <div ref={mapWrapRef} className="hm-zoom-map-wrap">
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
                mapWidth={layoutW}
                mapHeight={layoutH}
                measuredSize={measured}
                fill
                edit={edit}
              />
            )}
          </div>
          {missingNames.length > 0 && <p className="hm-group-note" role="note">시세를 받지 못해 요약에서 뺀 종목: {missingNames.join(", ")}</p>}
        </div>

        <aside className="hm-zoom-side" aria-label={`${section.title} 종목 목록`}>
          {section.theme.summary && <SummaryLine summary={section.theme.summary} names={names} />}
          {desktop && (
          <div className="hm-zoom-actions">
            {deleting ? (
              <span className="hm-list-del-confirm">
                <button type="button" className="hm-list-mini" data-danger="" aria-label={`${section.title} 지우기 확인`} onClick={() => { setDeleting(false); edit.removeTheme(section.key); }}>
                  지우기
                </button>
                <button type="button" className="hm-list-mini" aria-label={`${section.title} 지우기 취소`} onClick={() => setDeleting(false)}>
                  취소
                </button>
              </span>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={`${section.title} 종목 추가`}
                  aria-pressed={adding}
                  onClick={() => setAdding((open) => !open)}
                >
                  + 종목 추가
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={`${section.title} 이름 바꾸기`}
                  onClick={() => setRenaming(true)}
                >
                  이름 바꾸기
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={`${section.title} 지우기`}
                  onClick={() => {
                    if (section.symbols.length === 0) edit.removeTheme(section.key);
                    else setDeleting(true);
                  }}
                >
                  지우기
                </button>
              </>
            )}
          </div>
          )}

          {adding && (
            <InlineSymbolAdd
              themeName={section.title}
              symbols={section.symbols}
              onAdd={(code, name) => edit.addSymbol(section.key, code, name)}
              onClose={() => setAdding(false)}
            />
          )}

          {desktop && (
          <div className="hm-zoom-cols" style={numberColumnStyle} aria-hidden="true">
            <span>종목 {visibleRows.length}</span>
            <span>현재가</span>
            <span>등락률</span>
            <span>거래대금</span>
          </div>
          )}

          {visibleRows.length === 0 ? (
            <div className="hm-list-empty">
              {needle ? (
                <span>조건에 맞는 종목이 없습니다</span>
              ) : (
                <>
                  <span>이 테마에 종목이 없습니다</span>
                  <button type="button" onClick={() => setAdding(true)}>+ 종목 추가</button>
                </>
              )}
            </div>
          ) : (
            <ul ref={listRootRef} className="hm-list-rows" style={numberColumnStyle} aria-label={`${section.title} 담은 종목`}>
              {visibleRows.map((row) => (
                <ListRow
                  key={row.code}
                  themeId={section.key}
                  row={row}
                  desktop={desktop}
                  showMore={showRowMore}
                  dndEnabled={!needle}
                  customSort={settings.sort === "custom"}
                  dragRef={dragRef}
                  dropMark={rowMark?.code === row.code ? rowMark.mark : undefined}
                  onRowMark={handleRowMark}
                  onClearMarks={clearMarks}
                  onSend={sendRow}
                  onMenu={openListMenu}
                  onReorderSymbol={reorderRow}
                  onTransferStock={transferRow}
                />
              ))}
            </ul>
          )}

          {menu && (
            <TileMenu
              name={names.get(menu.code) ?? menu.code}
              code={menu.code}
              current={current}
              themes={themes}
              menu={menu}
              root={listRootRef}
              onSend={() => send({ code: menu.code, name: names.get(menu.code) ?? menu.code })}
              onAddToWatchlist={() => putWatchSymbolAtPutTarget({ code: menu.code, name: names.get(menu.code) ?? menu.code })}
              onShowThemes={() => setMenu({ ...menu, kind: "themes" })}
              onBack={() => setMenu({ ...menu, kind: "actions" })}
              onAdd={(target) => edit.addSymbol(target.id, menu.code, names.get(menu.code) ?? menu.code)}
              onRemove={() => edit.removeSymbol(section.key, menu.code, names.get(menu.code) ?? menu.code)}
              onClose={() => setMenu((open) => (open === menu ? null : open))}
            />
          )}
        </aside>
      </div>
    </section>
  );
}
