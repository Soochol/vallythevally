import { type CSSProperties, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import type { MemoEffect } from "../../api/generated/MemoEffect";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { HexColor } from "../../lib/colors";
import { MAX_WATCH_MEMO } from "../../lib/watchlist";
import { useThemeMode } from "../../persist/useThemeMode";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { rememberColor, useRecentColors } from "../color/ColorPicker";
import { PopGroup, PopoverFrame } from "../overlay/PopoverFrame";
import {
  clampMemoOpacity,
  computeEffectPreviewPaint,
  DEFAULT_MEMO_EFFECT,
  DEFAULT_MEMO_OPACITY,
  isMemoEffect,
  MAX_MEMO_OPACITY,
  MEMO_EFFECTS,
  MEMO_PALETTE,
  memoColorLabel,
  migrateMemoColor,
  migrateMemoIcon,
  MIN_MEMO_OPACITY,
  writeLastMemoStyle,
} from "./memoColors";
import type { MemoIconEntry } from "./memoIconCatalog";
import { MemoIconSvg, rememberMemoIcon, useMemoIconCatalog, useRecentMemoIcons } from "./memoIcons";
import { editMemo } from "./watchlistEdits";

interface MemoEditorProps {
  readonly listId: string;
  readonly group: WatchGroup;
  readonly root: RefObject<HTMLElement | null>;
  readonly onRemove: () => void;
  readonly onClose: () => void;
}

const ICONS_PER_PAGE = 32;
const STATIC_ICON_TABS = ["최근", "표시", "시장·돈", "업종", "자연·지역", "모양"] as const;

export function MemoEditor({ listId, group, root, onRemove, onClose }: MemoEditorProps) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const [typed, setTyped] = useState(group.name);
  const [iconQuery, setIconQuery] = useState("");
  const [iconTab, setIconTab] = useState<string>("표시");
  const [iconPage, setIconPage] = useState(0);
  const [row] = useState<RefObject<HTMLElement | null>>(() => ({
    get current() {
      return root.current?.querySelector<HTMLElement>(`[data-watch-group="${CSS.escape(group.id)}"] [data-memo]`) ?? null;
    },
  }));

  const mode = useThemeMode();
  const recentColors = useRecentColors();
  const recentIcons = useRecentMemoIcons();
  const catalog = useMemoIconCatalog(true);

  const currentColor = migrateMemoColor(group.color);
  const currentIcon = migrateMemoIcon(group.icon);
  const currentOpacity = group.opacity === undefined ? DEFAULT_MEMO_OPACITY : clampMemoOpacity(group.opacity);
  const currentEffect: MemoEffect = group.effect !== undefined && isMemoEffect(group.effect) ? group.effect : DEFAULT_MEMO_EFFECT;
  const currentIconTint = group.iconTint === true;

  const commit = (patch: {
    readonly name?: string;
    readonly icon?: string | undefined;
    readonly color?: HexColor | undefined;
    readonly opacity?: number | undefined;
    readonly effect?: MemoEffect | undefined;
    readonly iconTint?: boolean | undefined;
  }) => {
    const nextName = "name" in patch ? patch.name! : typed;
    const nextIcon = "icon" in patch ? patch.icon : currentIcon;
    const nextColor = "color" in patch ? patch.color : currentColor;
    const nextOpacity = "opacity" in patch ? patch.opacity : group.opacity;
    const nextEffect = "effect" in patch ? patch.effect : group.effect;
    const nextIconTint = "iconTint" in patch ? patch.iconTint : group.iconTint;
    editMemo(listId, group.id, {
      name: nextName,
      icon: nextIcon,
      color: nextColor,
      opacity: nextOpacity,
      effect: nextEffect,
      iconTint: nextIconTint,
    });
  };

  const pickColor = (hex: HexColor | undefined) => {
    if (hex !== undefined) rememberColor(hex);
    commit({ color: hex, opacity: currentOpacity, effect: currentEffect });
    writeLastMemoStyle({ color: hex ?? null, opacity: currentOpacity, effect: currentEffect });
  };

  const changeOpacity = (nextOpacity: number) => {
    const clamped = clampMemoOpacity(nextOpacity);
    commit({ opacity: clamped, effect: currentEffect });
    writeLastMemoStyle({ color: currentColor ?? null, opacity: clamped, effect: currentEffect });
  };

  const pickEffect = (nextEffect: MemoEffect) => {
    commit({ opacity: currentOpacity, effect: nextEffect });
    writeLastMemoStyle({ color: currentColor ?? null, opacity: currentOpacity, effect: nextEffect });
  };

  const pickIcon = (name: string | undefined) => {
    if (name !== undefined) rememberMemoIcon(name);
    commit({ icon: name });
  };

  const trimmedQuery = iconQuery.trim();

  const iconEntries = useMemo<readonly MemoIconEntry[]>(() => {
    if (catalog === null) return [];
    if (trimmedQuery !== "") return catalog.searchMemoIcons(trimmedQuery);
    if (iconTab === "최근") {
      return recentIcons
        .map((name) => catalog.MEMO_ICON_BY_NAME.get(name))
        .filter((entry): entry is MemoIconEntry => entry !== undefined);
    }
    return catalog.MEMO_ICON_CATEGORIES.find((category) => category.name === iconTab)?.icons ?? [];
  }, [catalog, trimmedQuery, iconTab, recentIcons]);

  const displayItems = useMemo<readonly (MemoIconEntry | null)[]>(
    () => (trimmedQuery !== "" ? iconEntries : [null, ...iconEntries]),
    [trimmedQuery, iconEntries],
  );

  const pageCount = Math.max(1, Math.ceil(displayItems.length / ICONS_PER_PAGE));
  const safePage = Math.min(iconPage, pageCount - 1);
  const pageItems = displayItems.slice(safePage * ICONS_PER_PAGE, (safePage + 1) * ICONS_PER_PAGE);

  const tabs = catalog === null ? STATIC_ICON_TABS : ["최근", ...catalog.MEMO_ICON_CATEGORIES.map((category) => category.name)];

  return (
    <Popover
      anchor={row}
      follow
      role="dialog"
      aria-label="빈칸/메모 고치기"
      className="watch-memo-pop"
      onClose={onClose}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.target instanceof HTMLInputElement && e.target.type !== "checkbox") return;
        if (e.key === "ArrowRight" && safePage < pageCount - 1) {
          e.preventDefault();
          setIconPage(safePage + 1);
        } else if (e.key === "ArrowLeft" && safePage > 0) {
          e.preventDefault();
          setIconPage(safePage - 1);
        }
      }}
    >
      <PopoverFrame
        head={{ title: "빈칸/메모", onClose }}
        footer={
          <>
            <button type="button" className="btn-ghost btn-sm" onClick={onRemove}>지우기</button>
            <span className="watch-memo-foot-hint">← → 쪽 넘김</span>
          </>
        }
      >
        <input
          ref={input}
          type="text"
          className="ui-field watch-memo-input"
          aria-label="메모 글자"
          placeholder="메모 (비우면 빈칸)"
          maxLength={MAX_WATCH_MEMO}
          autoComplete="off"
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            commit({ name: e.target.value });
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            onClose();
          }}
        />
        <PopGroup label="배경색" className="watch-memo-group">
          <div className="watch-memo-palette">
            {MEMO_PALETTE.map((paletteRow) => (
              <div key={paletteRow.label} className="watch-memo-pal-row">
                <span className="watch-memo-pal-label">{paletteRow.label}</span>
                {paletteRow.swatches.map((swatch) => (
                  <button
                    key={swatch.hex}
                    type="button"
                    className="watch-memo-sw"
                    data-memo-swatch={swatch.hex}
                    aria-label={swatch.name}
                    title={`${swatch.name} (${swatch.hex})`}
                    aria-pressed={currentColor === swatch.hex}
                    style={{ "--watch-memo-swatch": swatch.hex } as CSSProperties}
                    onClick={() => pickColor(swatch.hex)}
                  />
                ))}
              </div>
            ))}
          </div>
          <div className="watch-memo-sublabel">없음 · 최근</div>
          <div className="watch-memo-recent">
            <button
              type="button"
              className="watch-memo-sw watch-memo-sw-none"
              aria-label="없음"
              title="없음"
              aria-pressed={currentColor === undefined}
              onClick={() => pickColor(undefined)}
            />
            {recentColors.map((hex) => (
              <button
                key={hex}
                type="button"
                className="watch-memo-sw"
                data-memo-recent={hex}
                aria-label={`최근 ${memoColorLabel(hex) ?? hex}`}
                title={`최근 ${hex}`}
                aria-pressed={currentColor === hex}
                style={{ "--watch-memo-swatch": hex } as CSSProperties}
                onClick={() => pickColor(hex)}
              />
            ))}
          </div>
          <div className="watch-memo-slider">
            <span>농도</span>
            <input
              type="range"
              min={MIN_MEMO_OPACITY}
              max={MAX_MEMO_OPACITY}
              step={1}
              value={currentOpacity}
              disabled={currentColor === undefined}
              aria-label="농도"
              onChange={(e) => changeOpacity(Number(e.target.value))}
            />
            <output>{currentOpacity}%</output>
          </div>
        </PopGroup>
        <PopGroup label="효과" className="watch-memo-group">
          <div className="watch-memo-effects">
            {MEMO_EFFECTS.map((spec) => {
              const preview = computeEffectPreviewPaint(currentColor, currentOpacity, spec.id, mode);
              return (
                <button
                  key={spec.id}
                  type="button"
                  className="watch-memo-fx-btn"
                  data-memo-fx-opt={spec.id}
                  title={spec.description}
                  aria-pressed={currentEffect === spec.id}
                  disabled={currentColor === undefined}
                  onClick={() => pickEffect(spec.id)}
                >
                  <span className="watch-memo-fx-pv" style={preview.barStyle} aria-hidden="true">
                    {preview.chipDotStyle !== undefined && <span className="watch-memo-fx-pv-chip" style={preview.chipDotStyle} />}
                  </span>
                  <span>{spec.label}</span>
                </button>
              );
            })}
          </div>
        </PopGroup>
        <PopGroup label="아이콘" className="watch-memo-group">
          <div className="watch-memo-icon-bar">
            <label className="watch-memo-search">
              <SearchIcon size={13} />
              <input
                type="text"
                aria-label="아이콘 검색"
                placeholder="검색 (반도체, 배당, chip…)"
                autoComplete="off"
                value={iconQuery}
                onChange={(e) => {
                  setIconQuery(e.target.value);
                  setIconPage(0);
                }}
              />
            </label>
            <label className="watch-memo-tint">
              <input
                type="checkbox"
                checked={currentIconTint}
                onChange={(e) => commit({ iconTint: e.target.checked })}
              />
              <span>아이콘에 색</span>
            </label>
          </div>
          {trimmedQuery === "" && (
            <div className="watch-memo-tabs" role="tablist" aria-label="아이콘 묶음">
              {tabs.map((tab) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={iconTab === tab}
                  onClick={() => {
                    setIconTab(tab);
                    setIconPage(0);
                  }}
                >
                  {tab}
                </button>
              ))}
            </div>
          )}
          <div className="watch-memo-icons" data-memo-icon-grid="">
            {catalog === null ? (
              <span className="watch-memo-icons-empty">아이콘 불러오는 중…</span>
            ) : pageItems.length === 0 ? (
              <span className="watch-memo-icons-empty">맞는 아이콘이 없습니다</span>
            ) : (
              pageItems.map((entry) =>
                entry === null ? (
                  <button
                    key="__none__"
                    type="button"
                    className="watch-memo-icon-btn watch-memo-icon-none"
                    aria-pressed={currentIcon === undefined}
                    title="없음"
                    onClick={() => pickIcon(undefined)}
                  >
                    없음
                  </button>
                ) : (
                  <button
                    key={entry.name}
                    type="button"
                    className="watch-memo-icon-btn"
                    data-memo-icon={entry.name}
                    aria-label={entry.label}
                    title={`${entry.label} · ${entry.name}`}
                    aria-pressed={currentIcon === entry.name}
                    onClick={() => pickIcon(entry.name)}
                  >
                    <MemoIconSvg shapes={entry.shapes} size={16} />
                  </button>
                ),
              )
            )}
          </div>
          <div className="watch-memo-pager">
            <button
              type="button"
              className="watch-memo-pager-btn"
              aria-label="이전 쪽"
              disabled={safePage === 0}
              onClick={() => setIconPage(Math.max(0, safePage - 1))}
            >
              <ChevronLeftIcon size={12} />
            </button>
            <div className="watch-memo-pager-dots">
              {Array.from({ length: pageCount }, (_, index) => (
                <button
                  key={index}
                  type="button"
                  className="watch-memo-pager-dot"
                  aria-label={`${index + 1}쪽`}
                  aria-current={index === safePage ? "page" : undefined}
                  onClick={() => setIconPage(index)}
                />
              ))}
            </div>
            <span className="watch-memo-pager-info">{`${safePage + 1} / ${pageCount} · ${iconEntries.length}개`}</span>
            <button
              type="button"
              className="watch-memo-pager-btn"
              aria-label="다음 쪽"
              disabled={safePage >= pageCount - 1}
              onClick={() => setIconPage(Math.min(pageCount - 1, safePage + 1))}
            >
              <ChevronRightIcon size={12} />
            </button>
          </div>
        </PopGroup>
      </PopoverFrame>
    </Popover>
  );
}
