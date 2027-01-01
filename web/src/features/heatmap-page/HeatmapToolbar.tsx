import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { HeatmapCatalog } from "../../api/generated/contract/HeatmapCatalog";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import { COLOR_RANGES, legendStops } from "../../lib/heat/colors";
import { formatCatalogUpdatedDate, isCatalogAvailable } from "../../lib/heatmapCatalog";
import { MAX_THEME_NAME_CHARS, MAX_THEMES } from "../../lib/heatmapThemes";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon, PlusIcon, SearchIcon, SlidersIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame, PopSwitchRow } from "../overlay/PopoverFrame";
import { useSlidingPlate } from "../overlay/slidingPlate";
import { PageFloat } from "../pages/PageDrop";
import { Badge } from "../ui/Badge";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import type { TradedState } from "./arrange";
import { HeatmapAutoUpdatePopover } from "./HeatmapAutoUpdatePopover";
import { DESKTOP_VIEWS, HEATMAP_LOOKS, HEATMAP_VIEWS, LOOK_LABEL, MAP_LABEL, MAP_LAYOUTS, ORDER_LABEL, SIZE_LABEL, SIZE_MODES, SORT_LABEL, SORT_MODES, sizeOptionTitle, THEME_ORDERS, VIEW_LABEL, type HeatmapSettings, type HeatmapSettingsPatch } from "./settings";
import type { AutoUpdateController } from "./useHeatmapAutoUpdate";
import { useWatchlistImport } from "./useWatchlistImport";

const EMPTY_NAMES: ReadonlyMap<SymbolCode, string> = new Map();

interface Props {
  settings: HeatmapSettings;
  onChange(patch: HeatmapSettingsPatch): void;
  zoomed: boolean;
  tabsOnly?: boolean;
  idle?: boolean;
  tradedState: TradedState;
  themeCount: number;
  query: string;
  searchMatchCount: number | null;
  searchInputRef?: Ref<HTMLInputElement>;
  onQueryChange(query: string): void;
  onCreateTheme(name: string): { ok: true; id: string } | { ok: false; problem: string };
  onImportWatchlist(groups: readonly WatchGroup[]): string[];
  catalog?: HeatmapCatalog;
  catalogUpdated?: boolean;
  onOpenCatalogImport?(): void;
  catalogEditor?: boolean;
  publishCatalogVersion?: number;
  onOpenCatalogPublish?(): void;
  autoUpdate?: AutoUpdateController;
  names?: ReadonlyMap<SymbolCode, string>;
}

export function Legend({ range, ends = false }: { range: HeatmapSettings["range"]; ends?: boolean }) {
  const stops = legendStops(range);
  const zero = (stops.length - 1) / 2;
  return (
    <div
      className="hm-legend"
      role="img"
      aria-label={`색 범위 −${range}%에서 +${range}%`}
      title={`칸 색 = 등락률 · −${range}% ~ +${range}% · 회색 칸은 시세 없음`}
      data-range={range}
      data-ends={ends ? "" : undefined}
    >
      {ends && <span className="hm-legend-end">−{range}%</span>}
      <div className="hm-legend-bar">
        {stops.map((stop, i) => <span key={stop.rate} style={{ background: stop.fill }}>{!ends && i === zero ? "0" : null}</span>)}
      </div>
      {ends && <span className="hm-legend-end">+{range}%</span>}
    </div>
  );
}

interface SegmentTabsProps<T extends string> {
  label: string;
  values: readonly T[];
  labels: Record<T, string>;
  value: T;
  bare: boolean;
  onSelect(value: T): void;
}

const chosenTab = (box: HTMLElement) => box.querySelector<HTMLElement>("[role=tab][aria-selected=true]");

function SegmentTabs<T extends string>({ label, values, labels, value, bare, onSelect }: SegmentTabsProps<T>) {
  const { box, plate } = useSlidingPlate<HTMLDivElement>("x", chosenTab);
  return (
    <div ref={box} role="tablist" aria-label={label} className="ui-seg hm-tabs" data-size="sm" data-variant={bare ? "bare" : undefined}>
      {bare && <span ref={plate} className="drop-plate" aria-hidden="true" />}
      {values.map((item) => (
        <button key={item} type="button" role="tab" className="ui-seg-item" aria-selected={value === item} onClick={() => onSelect(item)}>
          {labels[item]}
        </button>
      ))}
    </div>
  );
}

export type AddThemeContentProps = Pick<
  Props,
  | "themeCount"
  | "onCreateTheme"
  | "onImportWatchlist"
  | "catalog"
  | "catalogUpdated"
  | "onOpenCatalogImport"
  | "catalogEditor"
  | "publishCatalogVersion"
  | "onOpenCatalogPublish"
> & {
  readonly open: boolean;
  readonly onClose: () => void;
};

export function AddThemeContent({
  open,
  onClose,
  themeCount,
  onCreateTheme,
  onImportWatchlist,
  catalog,
  catalogUpdated = false,
  onOpenCatalogImport,
  catalogEditor = false,
  publishCatalogVersion,
  onOpenCatalogPublish,
}: AddThemeContentProps) {
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [notices, setNotices] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const groups = useWatchlistImport();

  useEffect(() => {
    if (open) {
      setProblem(null);
      setNotices([]);
      input.current?.focus();
    }
  }, [open]);

  const catalogReady = isCatalogAvailable(catalog);
  const catalogUpdatedDate = catalogReady ? formatCatalogUpdatedDate(catalog.updatedAtMs) : "";

  return (
    <>
      <div className="hm-add-pop-head">
        <b>새 테마 만들기</b>
        <span>{themeCount} / {MAX_THEMES}</span>
      </div>
      <form
        className="hm-add-pop-form"
        onSubmit={(event) => {
          event.preventDefault();
          const result = onCreateTheme(name);
          if (result.ok) {
            setName("");
            setProblem(null);
            setNotices([]);
            onClose();
          } else {
            setProblem(result.problem);
          }
        }}
      >
        <input
          ref={input}
          className="ui-field hm-add-pop-input"
          aria-label="새 테마 이름"
          placeholder={`테마 이름 (${MAX_THEME_NAME_CHARS}자까지)`}
          value={name}
          autoComplete="off"
          onChange={(event) => {
            setName(event.target.value);
            setProblem(null);
          }}
        />
        <button type="submit" className="btn-primary btn-sm">추가</button>
      </form>
      {problem && <p className="hm-add-pop-error" role="alert">{problem}</p>}

      <div className="hm-add-pop-sep" />

      <div className="hm-add-pop-head">
        <b>관심종목에서 가져오기</b>
      </div>
      <div className="hm-add-pop-imports" role="group" aria-label="관심종목에서 가져오기">
        {groups.length > 1 && (
          <button type="button" className="hm-add-pop-import-btn" onClick={() => setNotices(onImportWatchlist(groups))}>
            <span>모두</span>
            <small>{groups.length}개</small>
          </button>
        )}
        {groups.map((group) => (
          <button key={group.id} type="button" className="hm-add-pop-import-btn" onClick={() => setNotices(onImportWatchlist([group]))}>
            <span>{group.name}</span>
            <small>{group.symbols.length}종목</small>
          </button>
        ))}
      </div>
      <p className="hm-add-pop-note">고른 메모와 아래 종목이 테마로 복사됩니다. 원본 관심종목은 바뀌지 않습니다.</p>
      {notices.length > 0 && (
        <ul className="hm-add-pop-notices" role="status" aria-label="가져오기 결과">
          {notices.map((notice) => <li key={notice}>{notice}</li>)}
        </ul>
      )}

      {catalogReady && onOpenCatalogImport && (
        <>
          <div className="hm-add-pop-sep" />
          <div className="hm-add-pop-head">
            <span className="hm-add-pop-head-label">
              <b>서버 추천 테마</b>
              {catalogUpdated && <span className="hm-add-dot" data-catalog-dot="" aria-hidden="true" />}
            </span>
            {catalogUpdated && <Badge tone="warning">{catalogUpdatedDate ? `${catalogUpdatedDate} 갱신` : "갱신됨"}</Badge>}
          </div>
          <button
            type="button"
            className="hm-add-pop-import-btn"
            onClick={() => {
              onClose();
              onOpenCatalogImport();
            }}
          >
            <span>서버에서 가져오기…</span>
            <small>{catalog.themes.length}개</small>
          </button>
          <p className="hm-add-pop-note">운영자가 고른 묶음을 복사해 옵니다. 가져온 뒤에는 마음대로 고쳐도 서버 추천은 바뀌지 않습니다.</p>
        </>
      )}

      {catalogEditor && publishCatalogVersion !== undefined && onOpenCatalogPublish && (
        <>
          <div className="hm-add-pop-sep" />
          <div className="hm-add-pop-head hm-add-pop-op-head">
            <b>운영자</b>
          </div>
          <button
            type="button"
            className="hm-add-pop-import-btn"
            onClick={() => {
              onClose();
              onOpenCatalogPublish();
            }}
          >
            <span>서버 공용 테마로 게시…</span>
            <small>지금 v{publishCatalogVersion}</small>
          </button>
          <p className="hm-add-pop-note">내 히트맵을 추천 테마 다음 버전으로 올립니다. 사용자의 히트맵은 바뀌지 않습니다.</p>
        </>
      )}
    </>
  );
}

function AddThemePopover({
  desktop,
  themeCount,
  onCreateTheme,
  onImportWatchlist,
  catalog,
  catalogUpdated = false,
  onOpenCatalogImport,
  catalogEditor = false,
  publishCatalogVersion,
  onOpenCatalogPublish,
  disabled,
}: Pick<
  Props,
  | "themeCount"
  | "onCreateTheme"
  | "onImportWatchlist"
  | "catalog"
  | "catalogUpdated"
  | "onOpenCatalogImport"
  | "catalogEditor"
  | "publishCatalogVersion"
  | "onOpenCatalogPublish"
> & { desktop: boolean; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);

  const content = (
    <AddThemeContent
      open={open}
      onClose={close}
      themeCount={themeCount}
      onCreateTheme={onCreateTheme}
      onImportWatchlist={onImportWatchlist}
      catalog={catalog}
      catalogUpdated={catalogUpdated}
      onOpenCatalogImport={onOpenCatalogImport}
      catalogEditor={catalogEditor}
      publishCatalogVersion={publishCatalogVersion}
      onOpenCatalogPublish={onOpenCatalogPublish}
    />
  );

  return (
    <>
      <button
        ref={button}
        type="button"
        className={desktop ? "hm-drop-btn hm-add-btn" : "btn-primary btn-sm hm-add-btn"}
        aria-label="테마 추가"
        aria-haspopup="dialog"
        disabled={disabled}
        aria-expanded={open}
        data-catalog-updated={catalogUpdated ? "true" : undefined}
        title={catalogUpdated ? "테마 추가 · 추천 테마가 갱신되었습니다" : "테마 추가"}
        onClick={() => setOpen((value) => !value)}
      >
        <PlusIcon size={desktop ? 14 : 12} />
        {!desktop && <span>테마 추가</span>}
        {catalogUpdated && <span className="hm-add-dot" data-catalog-dot="" aria-hidden="true" />}
      </button>
      {open && (
        desktop ? (
          <Popover anchor={button} role="dialog" aria-label="테마 추가" onClose={close} className="hm-add-pop">
            <PopoverFrame head={{ title: "테마 추가" }}>{content}</PopoverFrame>
          </Popover>
        ) : (
          <DialogFrame labelledBy={titleId} width="w-[420px] max-w-full" onClose={close}>
            <div className="ui-dialog-head">
              <h2 id={titleId}>테마 추가</h2>
              <button type="button" className="icon-btn hm-sheet-close" aria-label="닫기" onClick={close}>
                <CloseIcon size={16} />
              </button>
            </div>
            <div className="hm-add-pop hm-add-sheet-body">{content}</div>
          </DialogFrame>
        )
      )}
    </>
  );
}

interface ViewControlsProps {
  settings: HeatmapSettings;
  size: "xs" | "sm";
  isBoard: boolean;
  zoomed: boolean;
  orderDisabled: boolean;
  orderDisabledReason: string | undefined;
  mapDisabledReason: string | undefined;
  noTradedNote: string | undefined;
  set<K extends keyof HeatmapSettingsPatch>(key: K, value: NonNullable<HeatmapSettingsPatch[K]>): void;
}

type ControlProps = Pick<ViewControlsProps, "settings" | "size" | "set">;

function OrderControl({ settings, size, set, orderDisabled, orderDisabledReason }: ControlProps & Pick<ViewControlsProps, "orderDisabled" | "orderDisabledReason">) {
  return (
    <span className="hm-toolbar-ctl" title={orderDisabledReason}>
      <span className="hm-toolbar-label" aria-hidden="true">테마 순서</span>
      <Segmented
        label="테마 순서"
        mode="pressed"
        variant="plain"
        size={size}
        disabled={orderDisabled}
        value={settings.order}
        options={THEME_ORDERS.map((order) => ({ value: order, label: ORDER_LABEL[order], title: orderDisabledReason }))}
        onChange={(order) => set("order", order)}
      />
    </span>
  );
}

function SortControl({ settings, size, set }: ControlProps) {
  return (
    <span className="hm-toolbar-ctl">
      <span className="hm-toolbar-label" aria-hidden="true">종목 정렬</span>
      <Segmented
        label="종목 정렬"
        mode="pressed"
        variant="plain"
        size={size}
        value={settings.sort}
        options={SORT_MODES.map((mode) => ({ value: mode, label: SORT_LABEL[mode] }))}
        onChange={(sort) => set("sort", sort)}
      />
    </span>
  );
}

function MapControl({ settings, size, set, zoomed, mapDisabledReason }: ControlProps & Pick<ViewControlsProps, "zoomed" | "mapDisabledReason">) {
  return (
    <span className="hm-toolbar-ctl" title={mapDisabledReason}>
      <span className="hm-toolbar-label" aria-hidden="true">배치</span>
      <Segmented
        label="배치"
        mode="pressed"
        variant="plain"
        size={size}
        disabled={zoomed}
        value={settings.map}
        options={MAP_LAYOUTS.map((layout) => ({ value: layout, label: MAP_LABEL[layout], title: mapDisabledReason }))}
        onChange={(map) => set("map", map)}
      />
    </span>
  );
}

function SizeControl({ settings, size, set, noTradedNote, showNote }: ControlProps & Pick<ViewControlsProps, "noTradedNote"> & { showNote: boolean }) {
  return (
    <span className="hm-toolbar-ctl" title={noTradedNote}>
      <span className="hm-toolbar-label" aria-hidden="true">칸 크기</span>
      <Segmented
        label="칸 크기"
        mode="pressed"
        variant="plain"
        size={size}
        value={settings.size}
        options={SIZE_MODES.map((mode) => ({ value: mode, label: SIZE_LABEL[mode], title: sizeOptionTitle(mode, noTradedNote) }))}
        onChange={(next) => set("size", next)}
      />
      {showNote && noTradedNote && <span className="hm-toolbar-note" role="status">{noTradedNote}</span>}
    </span>
  );
}

function RangeControl({ settings, size, set }: ControlProps) {
  return (
    <span className="hm-toolbar-ctl">
      <span className="hm-toolbar-label" aria-hidden="true">색 범위</span>
      <Segmented
        label="색 범위"
        mode="pressed"
        variant="plain"
        size={size}
        value={String(settings.range)}
        options={COLOR_RANGES.map((range) => ({ value: String(range), label: `±${range}%` }))}
        onChange={(range) => set("range", COLOR_RANGES.find((value) => String(value) === range) ?? settings.range)}
      />
    </span>
  );
}

function LookControl({ settings, size, set }: ControlProps) {
  return (
    <span className="hm-toolbar-ctl">
      <span className="hm-toolbar-label" aria-hidden="true">모양</span>
      <Segmented
        label="모양"
        mode="pressed"
        variant="plain"
        size={size}
        value={settings.look}
        options={HEATMAP_LOOKS.map((look) => ({ value: look, label: LOOK_LABEL[look] }))}
        onChange={(look) => set("look", look)}
      />
    </span>
  );
}

function ViewControls(props: ViewControlsProps & { showNote: boolean }) {
  const { settings, size, set, isBoard, zoomed, orderDisabled, orderDisabledReason, mapDisabledReason, noTradedNote, showNote } = props;
  return (
    <>
      <OrderControl settings={settings} size={size} set={set} orderDisabled={orderDisabled} orderDisabledReason={orderDisabledReason} />
      <SortControl settings={settings} size={size} set={set} />
      {isBoard && (
        <>
          <MapControl settings={settings} size={size} set={set} zoomed={zoomed} mapDisabledReason={mapDisabledReason} />
          <SizeControl settings={settings} size={size} set={set} noTradedNote={noTradedNote} showNote={showNote} />
          <RangeControl settings={settings} size={size} set={set} />
          <LookControl settings={settings} size={size} set={set} />
        </>
      )}
    </>
  );
}

function ViewPopover({ disabled, children }: { disabled: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="hm-drop-btn"
        disabled={disabled}
        title={disabled ? "히트맵에서 쓰는 설정입니다" : undefined}
        aria-haspopup="dialog"
        aria-expanded={open && !disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <SlidersIcon size={14} />
        <span>보기</span>
      </button>
      {open && !disabled && (
        <Popover anchor={button} role="dialog" aria-label="보기 설정" onClose={() => setOpen(false)} className="hm-view-pop">
          <PopoverFrame head={{ title: "보기 설정" }}>{children}</PopoverFrame>
        </Popover>
      )}
    </>
  );
}

export function HeatmapToolbar({ settings, onChange, zoomed, tabsOnly = false, idle = false, tradedState, themeCount, query, searchMatchCount, searchInputRef, onQueryChange, onCreateTheme, onImportWatchlist, catalog, catalogUpdated, onOpenCatalogImport, catalogEditor, publishCatalogVersion, onOpenCatalogPublish, autoUpdate, names }: Props) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsTitleId = useId();
  const autoCtlRef = useRef<HTMLDivElement>(null);
  const autoStatusRef = useRef<HTMLButtonElement>(null);
  const set = <K extends keyof HeatmapSettingsPatch>(key: K, value: NonNullable<HeatmapSettingsPatch[K]>) => onChange({ [key]: value });
  const isBoard = settings.view === "board" || zoomed;
  const isAtlas = settings.view === "board" && settings.map === "all" && !zoomed;
  const orderDisabled = zoomed || isAtlas;
  const noTradedNote = tradedState === "notYet" && settings.size !== "equal" ? "장 시작 전이라 거래대금이 아직 없어 같은 크기로 보입니다" : undefined;
  const orderDisabledReason = zoomed
    ? "확대 화면에서는 테마 순서를 바꿀 수 없습니다"
    : isAtlas
      ? "통합 지도는 등락률 순으로 놓입니다"
      : undefined;
  const mapDisabledReason = zoomed ? "확대 화면에서는 배치를 바꿀 수 없습니다" : undefined;
  const resolvedNames = names ?? EMPTY_NAMES;

  return (
    <>
      <PageFloat>
        <div className="hm-toolbar" data-drop={desktop ? "" : undefined} data-tabs-only={desktop && tabsOnly ? "" : undefined}>
          <SegmentTabs label="보기" values={desktop ? DESKTOP_VIEWS : HEATMAP_VIEWS} labels={VIEW_LABEL} value={settings.view} bare={desktop} onSelect={(view) => onChange({ view })} />
          <div className="hm-list-search" data-filled={query ? "" : undefined}>
            <SearchIcon size={13} />
            <input
              ref={searchInputRef}
              type="search"
              aria-label="종목·테마 검색"
              title="종목 · 테마 검색 (/)"
              placeholder="종목 · 테마 검색"
              value={query}
              disabled={idle}
              onChange={(event) => onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.stopPropagation();
                if (query) onQueryChange("");
                else event.currentTarget.blur();
              }}
            />
            {query ? (
              <button type="button" className="hm-list-search-clear" aria-label="검색 지우기" onClick={() => onQueryChange("")}>
                <CloseIcon size={12} />
              </button>
            ) : (
              <kbd className="hm-list-search-kbd" aria-hidden="true">/</kbd>
            )}
          </div>
          {searchMatchCount !== null && <span className="hm-search-count" role="status">{searchMatchCount}건</span>}
          <div className="hm-toolbar-end">
            {desktop ? (
              <>
                <span className="hm-drop-sep" aria-hidden="true" />
                <ViewPopover disabled={!isBoard}>
                  <ViewControls
                    settings={settings}
                    size="sm"
                    isBoard
                    zoomed={zoomed}
                    orderDisabled={orderDisabled}
                    orderDisabledReason={orderDisabledReason}
                    mapDisabledReason={mapDisabledReason}
                    noTradedNote={noTradedNote}
                    showNote={false}
                    set={set}
                  />
                  <Legend range={settings.range} ends />
                </ViewPopover>
                {autoUpdate?.visible && <span className="hm-drop-sep" aria-hidden="true" />}
                {autoUpdate?.visible && (
                  <div ref={autoCtlRef} className="hm-auto-ctl">
                    <Switch
                      size="sm"
                      checked={autoUpdate.enabled}
                      disabled={idle || autoUpdate.busy}
                      onChange={() => autoUpdate.onToggle()}
                      label="자동"
                      ariaLabel="자동 업데이트"
                      title="추천 테마 자동 업데이트"
                      className="hm-auto-sw"
                    />
                    {autoUpdate.enabled && (
                      <button
                        ref={autoStatusRef}
                        type="button"
                        className="hm-auto-status"
                        disabled={idle}
                        aria-haspopup="dialog"
                        aria-expanded={autoUpdate.panel.kind !== "closed" && autoUpdate.panel.kind !== "first"}
                        data-failed={autoUpdate.checkFailed ? "true" : undefined}
                        onClick={autoUpdate.onOpenStatus}
                      >
                        {autoUpdate.statusLabel}
                      </button>
                    )}
                  </div>
                )}
                <span className="hm-drop-sep" aria-hidden="true" />
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-sm hm-settings-btn"
                  aria-haspopup="dialog"
                  aria-expanded={settingsOpen}
                  onClick={() => setSettingsOpen(true)}
                >
                  <SlidersIcon size={14} />
                  <span>보기 설정</span>
                </button>
                {settingsOpen && (
                  <DialogFrame labelledBy={settingsTitleId} width="w-[420px] max-w-full" onClose={() => setSettingsOpen(false)}>
                    <div className="ui-dialog-head">
                      <h2 id={settingsTitleId}>보기 설정</h2>
                      <button type="button" className="icon-btn hm-sheet-close" aria-label="닫기" onClick={() => setSettingsOpen(false)}>
                        <CloseIcon size={16} />
                      </button>
                    </div>
                    <div className="hm-settings-sheet">
                      {autoUpdate?.visible && (
                        <>
                          <PopSwitchRow
                            label="자동 업데이트"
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
                              className="hm-auto-sheet-status"
                              data-failed={autoUpdate.checkFailed ? "true" : undefined}
                              onClick={() => {
                                setSettingsOpen(false);
                                autoUpdate.onOpenStatus();
                              }}
                            >
                              <span>추천 테마 업데이트</span>
                              <span>{autoUpdate.statusLabel}</span>
                            </button>
                          )}
                        </>
                      )}
                      <ViewControls
                        settings={settings}
                        size="sm"
                        isBoard={isBoard}
                        zoomed={zoomed}
                        orderDisabled={orderDisabled}
                        orderDisabledReason={orderDisabledReason}
                        mapDisabledReason={mapDisabledReason}
                        noTradedNote={noTradedNote}
                        showNote
                        set={set}
                      />
                      {isBoard && <Legend range={settings.range} />}
                    </div>
                  </DialogFrame>
                )}
              </>
            )}
            <AddThemePopover
              desktop={desktop}
              disabled={idle}
              themeCount={themeCount}
              onCreateTheme={onCreateTheme}
              onImportWatchlist={onImportWatchlist}
              catalog={catalog}
              catalogUpdated={catalogUpdated}
              onOpenCatalogImport={onOpenCatalogImport}
              catalogEditor={catalogEditor}
              publishCatalogVersion={publishCatalogVersion}
              onOpenCatalogPublish={onOpenCatalogPublish}
            />
          </div>
          {autoUpdate?.visible && (
            <HeatmapAutoUpdatePopover
              desktop={desktop}
              controller={autoUpdate}
              names={resolvedNames}
              switchAnchor={autoCtlRef}
              statusAnchor={autoStatusRef}
            />
          )}
        </div>
      </PageFloat>
      {desktop && isBoard && noTradedNote && <p className="hm-toolbar-note" role="status">{noTradedNote}</p>}
    </>
  );
}
