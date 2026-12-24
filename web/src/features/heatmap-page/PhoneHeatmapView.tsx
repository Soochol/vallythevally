import { memo, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { HeatmapCatalog } from "../../api/generated/contract/HeatmapCatalog";
import { formatPercent } from "../../lib/format";
import { heatmapBoardRefreshMs } from "../../session/heatmapBoard";
import { COLOR_RANGES, legendStops, rateSide } from "../../lib/heat/colors";
import { useMarketDayState } from "../../stores/marketClosed";
import { CloseIcon, HeatmapIcon, ListIcon, MoreIcon, PlusIcon, SearchIcon } from "../../ui/icons";
import { ErrorState } from "../overlay/State";
import { PhoneBottomBar, type PhoneBottomBarItems } from "../phone-shell/PhoneBottomBar";
import { PhoneBottomSheet } from "../phone-shell/PhoneBottomSheet";
import { PhoneShellHeader } from "../phone-shell/PhoneShellHeader";
import { usePhoneShellChrome } from "../phone-shell/phoneChromeContext";
import type { PhoneHeatmapTabId } from "../phone-shell/routes";
import { useServerTime } from "../status/useServerTime";
import { Notice } from "../ui/Notice";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { arrange, boardRows, type TradedState } from "./arrange";
import { HeatmapAtlas } from "./HeatmapAtlas";
import { HeatmapAutoUpdatePopover } from "./HeatmapAutoUpdatePopover";
import { FirstUseEmpty } from "./HeatmapEmpty";
import { HeatmapList } from "./HeatmapList";
import type { HeatmapSection } from "./HeatmapPage";
import { AddThemeContent } from "./HeatmapToolbar";
import { HeatmapZoom } from "./HeatmapZoom";
import { formatPhoneHeatmapStatus } from "./phoneStatus";
import { dimmedCodesForTheme } from "./search";
import {
  HEATMAP_LOOKS,
  LOOK_LABEL,
  MAP_LABEL,
  MAP_LAYOUTS,
  ORDER_LABEL,
  SIZE_LABEL,
  SIZE_MODES,
  SORT_LABEL,
  SORT_MODES,
  sizeOptionTitle,
  THEME_ORDERS,
  type HeatmapSettings,
  type HeatmapSettingsPatch,
  type SizeMode,
} from "./settings";
import { MAP_HEIGHT, MAP_WIDTH, ThemeMap } from "./ThemeMap";
import type { ThemeChoice } from "./themeQuickEdit";
import type { AutoUpdateController } from "./useHeatmapAutoUpdate";
import type { InlineEditActions } from "./useHeatmapInlineEdit";
import "./phoneHeatmap.css";

const PHONE_HEATMAP_BOTTOM_ITEMS: PhoneBottomBarItems<PhoneHeatmapTabId> = [
  { id: "board", label: "지도", icon: <HeatmapIcon size={18} /> },
  { id: "list", label: "목록", icon: <ListIcon size={18} /> },
];

export interface PhoneHeatmapViewProps {
  readonly scopeRef: RefObject<HTMLDivElement | null>;
  readonly activeView: PhoneHeatmapTabId;
  readonly onSelectView: (view: PhoneHeatmapTabId) => void;
  readonly settings: HeatmapSettings;
  readonly onChangeSettings: (patch: HeatmapSettingsPatch) => void;
  readonly settled: boolean;
  readonly failed: boolean;
  readonly cause: string;
  readonly publicMode: boolean;
  readonly onRetry: () => void;
  readonly sections: readonly HeatmapSection[];
  readonly zoomedSection: HeatmapSection | null;
  readonly choices: readonly ThemeChoice[];
  readonly names: ReadonlyMap<SymbolCode, string>;
  readonly tradedState: TradedState;
  readonly query: string;
  readonly searchMatchCount: number | null;
  readonly onQueryChange: (query: string) => void;
  readonly latest: number | null;
  readonly edit: InlineEditActions;
  readonly onZoom: (themeId: string) => void;
  readonly onExitZoom: () => void;
  readonly onSelectZoomTheme: (themeId: string) => void;
  readonly catalog?: HeatmapCatalog;
  readonly catalogUpdated: boolean;
  readonly onImportAllCatalog?: () => void;
  readonly onOpenCatalogImport?: () => void;
  readonly catalogEditor: boolean;
  readonly publishCatalogVersion?: number;
  readonly onOpenCatalogPublish?: () => void;
  readonly autoUpdate: AutoUpdateController;
  readonly onImportWatchlist: (groups: readonly WatchGroup[]) => string[];
}

function PhoneHeatmapSkeleton() {
  return (
    <div className="phone-hm-empty hm-skeleton" role="status" aria-label="보드를 불러오는 중">
      {[0, 1, 2].map((index) => (
        <div key={index} className="hm-list-group hm-skeleton-group" aria-hidden="true">
          <span className="hm-skeleton-head" />
          <div className="hm-skeleton-rows">
            {[0, 1, 2].map((row) => (
              <span key={row} className="hm-skeleton-row" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const PhoneThemeMapGroup = memo(function PhoneThemeMapGroup({
  section,
  settings,
  names,
  themes,
  query,
}: {
  readonly section: HeatmapSection;
  readonly settings: HeatmapSettings;
  readonly names: ReadonlyMap<SymbolCode, string>;
  readonly themes: readonly ThemeChoice[];
  readonly query: string;
}) {
  const { theme } = section;
  const current = useMemo(
    (): ThemeChoice => ({ id: section.key, name: section.title, symbols: section.symbols }),
    [section.key, section.title, section.symbols],
  );
  const rows = useMemo(() => boardRows(theme, names), [theme, names]);
  const arrangement = useMemo(
    () => arrange(rows, settings.size, settings.sort, MAP_WIDTH, MAP_HEIGHT),
    [rows, settings.size, settings.sort],
  );
  const dimmed = useMemo(
    () => dimmedCodesForTheme(section.title, rows, query),
    [section.title, rows, query],
  );
  const weighted = theme.summary?.weightedRate ?? null;
  const weightedText = weighted === null ? "–" : formatPercent(weighted);
  const weightedSide = weighted === null ? "none" : rateSide(weighted);
  const missingNames = theme.missing.map((code) => names.get(code) ?? code);
  const themeTraded = theme.summary?.tradedMillionWon ?? 0;

  return (
    <section className="phone-hm-group" aria-label={`${section.title} 지도`} data-group={section.key}>
      <header className="phone-hm-group-bar">
        <h2>{section.title}</h2>
        <span
          className="phone-hm-group-rate num"
          data-side={weightedSide}
          aria-label={`거래대금 가중 평균 ${weightedText}`}
        >
          {weightedText}
        </span>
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
      {missingNames.length > 0 && (
        <p className="hm-group-note" role="note">
          시세를 받지 못해 요약에서 뺀 종목: {missingNames.join(", ")}
        </p>
      )}
    </section>
  );
});

const SIZE_LEGEND: Record<SizeMode, string> = { even: "넓이는 거래대금(차이 줄임)", traded: "넓이는 거래대금", equal: "칸 크기 같게" };

function PhoneHeatmapLegend({
  range,
  size,
}: {
  readonly range: HeatmapSettings["range"];
  readonly size: HeatmapSettings["size"];
}) {
  const stops = useMemo(() => legendStops(range), [range]);
  return (
    <div
      className="phone-hm-legend num"
      role="img"
      aria-label={`색 범위 −${range}%에서 +${range}%`}
      data-range={range}
    >
      <span>{SIZE_LEGEND[size]}</span>
      <span className="phone-hm-legend-scale">
        <span>−{range}%</span>
        <span className="phone-hm-legend-swatches" aria-hidden="true">
          {stops.map((stop) => (
            <i key={stop.rate} className="phone-hm-legend-swatch" style={{ background: stop.fill }} />
          ))}
        </span>
        <span>+{range}%</span>
      </span>
    </div>
  );
}

export function PhoneHeatmapView({
  scopeRef,
  activeView,
  onSelectView,
  settings,
  onChangeSettings,
  settled,
  failed,
  cause,
  publicMode,
  onRetry,
  sections,
  zoomedSection,
  choices,
  names,
  tradedState,
  query,
  searchMatchCount,
  onQueryChange,
  latest,
  edit,
  onZoom,
  onExitZoom,
  onSelectZoomTheme,
  catalog,
  catalogUpdated,
  onImportAllCatalog,
  onOpenCatalogImport,
  catalogEditor,
  publishCatalogVersion,
  onOpenCatalogPublish,
  autoUpdate,
  onImportWatchlist,
}: PhoneHeatmapViewProps) {
  const chrome = usePhoneShellChrome();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const now = useServerTime("second");
  const { openNow } = useMarketDayState(now);
  const noThemes = settled && sections.length === 0;

  const status = useMemo(
    () =>
      noThemes
        ? null
        : formatPhoneHeatmapStatus({
            receivedAt: latest,
            now,
            failed,
            marketClosed: !openNow,
          }),
    [noThemes, latest, now, failed, openNow],
  );

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  const showSearchBar = searchOpen || query !== "";
  const showChips = settled && !noThemes && zoomedSection === null;
  const isBoard = activeView === "board" || zoomedSection !== null;
  const isAtlas = activeView === "board" && settings.map === "all" && zoomedSection === null;
  const orderDisabled = zoomedSection !== null || isAtlas;
  const noTradedNote =
    tradedState === "notYet" && settings.size !== "equal"
      ? "장 시작 전이라 거래대금이 아직 없어 같은 크기로 보입니다"
      : undefined;
  const orderDisabledReason = zoomedSection !== null
    ? "확대 화면에서는 테마 순서를 바꿀 수 없습니다"
    : isAtlas
      ? "통합 지도는 등락률 순으로 놓입니다"
      : undefined;
  const mapDisabledReason =
    zoomedSection !== null ? "확대 화면에서는 배치를 바꿀 수 없습니다" : undefined;

  const setSetting = <K extends keyof HeatmapSettingsPatch>(
    key: K,
    value: NonNullable<HeatmapSettingsPatch[K]>,
  ) => onChangeSettings({ [key]: value });

  const handleChipClick = (themeId: string) => {
    if (activeView === "list") {
      const target = scrollRef.current?.querySelector<HTMLElement>(`[data-group="${themeId}"]`);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
    }
    onZoom(themeId);
  };

  const noop = () => {};

  return (
    <div
      ref={scopeRef}
      className="phone-shell-screen phone-hm-root"
      data-heat-look={settings.look}
      data-testid="phone-heatmap-screen"
      data-heatmap-view={activeView}
    >
      <PhoneShellHeader
        menuOpen={chrome?.menuOpen ?? false}
        menuButtonRef={chrome?.menuButtonRef}
        title="히트맵"
        statusSlot={
          status !== null ? (
            <span
              className="phone-header-status num"
              role="status"
              aria-label="자료 신선도"
              data-tone={status.tone}
              data-testid="phone-heatmap-status"
            >
              <span className="phone-header-status-dot" data-tone={status.tone} aria-hidden="true" />
              <span>{status.text}</span>
            </span>
          ) : undefined
        }
        actions={
          <button
            type="button"
            className="phone-shell-icon-btn"
            aria-label="보기 설정과 테마 추가"
            aria-haspopup="dialog"
            aria-expanded={settingsOpen}
            data-testid="phone-heatmap-more"
            onClick={() => setSettingsOpen(true)}
          >
            <MoreIcon size={20} />
          </button>
        }
        onOpenMenu={chrome?.onOpenMenu ?? noop}
        onOpenHome={chrome?.onOpenHome ?? noop}
        onOpenSearch={chrome?.onOpenSearch ?? noop}
      />

      {showChips && (
        <div className="phone-hm-chips" role="list" aria-label="테마 빠른 이동">
          {sections.map((section) => {
            const weighted = section.theme.summary?.weightedRate ?? null;
            const rateText = weighted === null ? "–" : formatPercent(weighted);
            const side = weighted === null ? "none" : rateSide(weighted);
            return (
              <button
                key={section.key}
                type="button"
                role="listitem"
                className="phone-hm-chip"
                data-theme-chip={section.key}
                onClick={() => handleChipClick(section.key)}
              >
                <span className="phone-hm-chip-name">{section.title}</span>
                <span className="phone-hm-chip-rate num" data-side={side}>
                  {rateText}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {showSearchBar && (
        <div className="phone-hm-search-bar" data-testid="phone-heatmap-search-bar">
          <div className="phone-hm-search-field">
            <SearchIcon size={14} />
            <input
              ref={searchInputRef}
              type="search"
              className="phone-hm-search-input"
              aria-label="종목·테마 검색"
              placeholder="종목 · 테마 검색"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.stopPropagation();
                onQueryChange("");
                setSearchOpen(false);
              }}
            />
            {searchMatchCount !== null && (
              <span className="phone-hm-search-count" role="status">
                {searchMatchCount}건
              </span>
            )}
          </div>
          <button
            type="button"
            className="phone-shell-icon-btn"
            aria-label="검색 닫기"
            onClick={() => {
              onQueryChange("");
              setSearchOpen(false);
            }}
          >
            <CloseIcon size={18} />
          </button>
        </div>
      )}

      <div ref={scrollRef} className="phone-shell-scroll">
        {settled && failed && (
          <div className="phone-hm-notice">
            <Notice tone="warning" action={{ label: "다시 시도", onClick: onRetry }}>
              {cause} · 마지막으로 받은 보드를 흐리게 보이고 있습니다. 장중에는 자동으로 다시 받습니다.
            </Notice>
          </div>
        )}

        {!settled ? (
          failed ? (
            <div className="phone-hm-empty">
              <ErrorState message="히트맵 보드를 받지 못했습니다" retry={onRetry}>
                <p className="hm-error-cause">{cause}</p>
                <p className="hm-error-cause">장중에는 {heatmapBoardRefreshMs(publicMode) / 1000}초마다 자동으로 다시 받습니다</p>
              </ErrorState>
            </div>
          ) : (
            <PhoneHeatmapSkeleton />
          )
        ) : noThemes ? (
          <div className="phone-hm-empty">
            <FirstUseEmpty
              onCreate={edit.create}
              onImport={onImportWatchlist}
              catalog={catalog}
              onImportAllCatalog={onImportAllCatalog}
              onOpenCatalogImport={onOpenCatalogImport}
            />
          </div>
        ) : zoomedSection !== null ? (
          <HeatmapZoom
            section={zoomedSection}
            sections={sections}
            settings={settings}
            names={names}
            themes={choices}
            query={query}
            edit={edit}
            onExit={onExitZoom}
            onSelectTheme={onSelectZoomTheme}
          />
        ) : activeView === "list" ? (
          <div className="phone-hm-list-wrap" data-stale={failed ? "true" : undefined}>
            <HeatmapList
              sections={sections}
              settings={settings}
              names={names}
              themes={choices}
              query={query}
              edit={edit}
              onZoom={onZoom}
            />
          </div>
        ) : (
          <div className="phone-hm-board-wrap" data-stale={failed ? "true" : undefined}>
            {settings.map === "all" ? (
              <HeatmapAtlas
                sections={sections}
                settings={settings}
                names={names}
                themes={choices}
                query={query}
                edit={edit}
                onZoom={onZoom}
              />
            ) : (
              <div className="phone-hm-groups">
                {sections.map((section) => (
                  <PhoneThemeMapGroup
                    key={section.key}
                    section={section}
                    settings={settings}
                    names={names}
                    themes={choices}
                    query={query}
                  />
                ))}
              </div>
            )}
            <PhoneHeatmapLegend range={settings.range} size={settings.size} />
          </div>
        )}
      </div>

      <PhoneBottomBar
        label="히트맵 하단 메뉴"
        items={PHONE_HEATMAP_BOTTOM_ITEMS}
        activeId={activeView}
        onSelect={onSelectView}
      />

      <PhoneBottomSheet
        open={settingsOpen}
        ariaLabel="보기 설정과 테마 추가"
        title="보기 설정"
        testId="phone-heatmap-settings-sheet"
        onClose={() => setSettingsOpen(false)}
      >
        <div className="phone-hm-sheet-body">
          <div className="phone-hm-sheet-group">
            <span className="phone-hm-sheet-label">칸 크기</span>
            <Segmented
              label="칸 크기"
              mode="pressed"
              size="md"
              value={settings.size}
              options={SIZE_MODES.map((mode) => ({
                value: mode,
                label: SIZE_LABEL[mode],
                title: sizeOptionTitle(mode, noTradedNote),
              }))}
              onChange={(next) => setSetting("size", next)}
            />
            {noTradedNote && (
              <p className="phone-hm-sheet-note" role="status">
                {noTradedNote}
              </p>
            )}
          </div>

          {isBoard && (
            <div className="phone-hm-sheet-group">
              <span className="phone-hm-sheet-label">배치</span>
              <Segmented
                label="배치"
                mode="pressed"
                size="md"
                disabled={zoomedSection !== null}
                value={settings.map}
                options={MAP_LAYOUTS.map((layout) => ({
                  value: layout,
                  label: MAP_LABEL[layout],
                  title: mapDisabledReason,
                }))}
                onChange={(layout) => setSetting("map", layout)}
              />
            </div>
          )}

          <div className="phone-hm-sheet-group">
            <span className="phone-hm-sheet-label">색 범위</span>
            <Segmented
              label="색 범위"
              mode="pressed"
              size="md"
              value={String(settings.range)}
              options={COLOR_RANGES.map((range) => ({
                value: String(range),
                label: `±${range}%`,
              }))}
              onChange={(range) =>
                setSetting(
                  "range",
                  COLOR_RANGES.find((value) => String(value) === range) ?? settings.range,
                )
              }
            />
          </div>

          {isBoard && (
            <div className="phone-hm-sheet-group">
              <span className="phone-hm-sheet-label">모양</span>
              <Segmented
                label="모양"
                mode="pressed"
                size="md"
                value={settings.look}
                options={HEATMAP_LOOKS.map((look) => ({ value: look, label: LOOK_LABEL[look] }))}
                onChange={(look) => setSetting("look", look)}
              />
            </div>
          )}

          <div className="phone-hm-sheet-group">
            <span className="phone-hm-sheet-label">테마 순서</span>
            <Segmented
              label="테마 순서"
              mode="pressed"
              size="md"
              disabled={orderDisabled}
              value={settings.order}
              options={THEME_ORDERS.map((order) => ({
                value: order,
                label: ORDER_LABEL[order],
                title: orderDisabledReason,
              }))}
              onChange={(order) => setSetting("order", order)}
            />
          </div>

          <div className="phone-hm-sheet-group">
            <span className="phone-hm-sheet-label">종목 정렬</span>
            <Segmented
              label="종목 정렬"
              mode="pressed"
              size="md"
              value={settings.sort}
              options={SORT_MODES.map((mode) => ({
                value: mode,
                label: SORT_LABEL[mode],
              }))}
              onChange={(sort) => setSetting("sort", sort)}
            />
          </div>

          {autoUpdate.visible && (
            <>
              <div className="phone-hm-sheet-sep" />
              <Switch
                size="sm"
                label="자동 업데이트"
                className="phone-hm-sheet-switch"
                checked={autoUpdate.enabled}
                disabled={autoUpdate.busy}
                onChange={() => {
                  if (!autoUpdate.enabled) setSettingsOpen(false);
                  autoUpdate.onToggle();
                }}
              />
              {autoUpdate.enabled && (
                <button
                  type="button"
                  className="phone-hm-sheet-action"
                  onClick={() => {
                    setSettingsOpen(false);
                    autoUpdate.onOpenStatus();
                  }}
                >
                  <span>추천 테마 업데이트</span>
                  <span
                    className="phone-hm-sheet-action-trail"
                    data-failed={autoUpdate.checkFailed ? "true" : undefined}
                  >
                    {autoUpdate.statusLabel}
                  </span>
                </button>
              )}
            </>
          )}

          <div className="phone-hm-sheet-sep" />

          <button
            type="button"
            className="phone-hm-sheet-action"
            onClick={() => {
              setSettingsOpen(false);
              setAddOpen(true);
            }}
          >
            <span className="phone-hm-sheet-action-lead">
              <span>테마 추가</span>
              {catalogUpdated && <span className="hm-add-dot" data-catalog-dot="" aria-hidden="true" />}
            </span>
            <span className="phone-hm-sheet-action-trail">
              <PlusIcon size={16} />
            </span>
          </button>

          <button
            type="button"
            className="phone-hm-sheet-action"
            onClick={() => {
              setSettingsOpen(false);
              setSearchOpen(true);
            }}
          >
            <span>종목이나 테마 찾기</span>
            <span className="phone-hm-sheet-action-trail">
              <SearchIcon size={16} />
            </span>
          </button>
        </div>
      </PhoneBottomSheet>

      <PhoneBottomSheet
        open={addOpen}
        ariaLabel="테마 추가"
        title="테마 추가"
        testId="phone-heatmap-add-sheet"
        onClose={() => setAddOpen(false)}
      >
        <div className="hm-add-pop phone-hm-add-body">
          <AddThemeContent
            open={addOpen}
            onClose={() => setAddOpen(false)}
            themeCount={sections.length}
            onCreateTheme={edit.create}
            onImportWatchlist={onImportWatchlist}
            catalog={catalog}
            catalogUpdated={catalogUpdated}
            onOpenCatalogImport={onOpenCatalogImport}
            catalogEditor={catalogEditor}
            publishCatalogVersion={publishCatalogVersion}
            onOpenCatalogPublish={onOpenCatalogPublish}
          />
        </div>
      </PhoneBottomSheet>

      {autoUpdate.visible && (
        <HeatmapAutoUpdatePopover
          desktop={false}
          controller={autoUpdate}
          names={names}
        />
      )}
    </div>
  );
}
