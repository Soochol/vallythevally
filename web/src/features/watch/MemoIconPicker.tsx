import { useMemo, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "../../ui/icons";
import { PopGroup } from "../overlay/PopoverFrame";
import type { MemoIconEntry } from "./memoIconCatalog";
import { MEMO_ICON_CATEGORY_NAMES, MemoIconSvg, useMemoIconCatalog, useRecentMemoIcons } from "./memoIcons";

const ICONS_PER_PAGE = 32;
const ICON_TABS = ["최근", ...MEMO_ICON_CATEGORY_NAMES] as const;

export interface MemoIconPickerState {
  readonly query: string;
  readonly trimmedQuery: string;
  readonly tab: string;
  readonly safePage: number;
  readonly pageCount: number;
  readonly totalCount: number;
  readonly catalogReady: boolean;
  readonly pageItems: readonly (MemoIconEntry | null)[];
  readonly setQuery: (query: string) => void;
  readonly setTab: (tab: string) => void;
  readonly setPage: (page: number) => void;
  readonly stepPage: (delta: -1 | 1) => boolean;
}

export function useMemoIconPickerState(): MemoIconPickerState {
  const [query, setQueryRaw] = useState("");
  const [tab, setTabRaw] = useState<string>(MEMO_ICON_CATEGORY_NAMES[0]);
  const [page, setPage] = useState(0);
  const recentIcons = useRecentMemoIcons();
  const catalog = useMemoIconCatalog(true);

  const trimmedQuery = query.trim();

  const iconEntries = useMemo<readonly MemoIconEntry[]>(() => {
    if (catalog === null) return [];
    if (trimmedQuery !== "") return catalog.searchMemoIcons(trimmedQuery);
    if (tab === "최근") {
      return recentIcons
        .map((name) => catalog.MEMO_ICON_BY_NAME.get(name))
        .filter((entry): entry is MemoIconEntry => entry !== undefined);
    }
    return catalog.MEMO_ICON_CATEGORIES.find((category) => category.name === tab)?.icons ?? [];
  }, [catalog, trimmedQuery, tab, recentIcons]);

  const displayItems = useMemo<readonly (MemoIconEntry | null)[]>(
    () => (trimmedQuery !== "" ? iconEntries : [null, ...iconEntries]),
    [trimmedQuery, iconEntries],
  );

  const pageCount = Math.max(1, Math.ceil(displayItems.length / ICONS_PER_PAGE));
  const safePage = Math.min(page, pageCount - 1);
  const pageItems = displayItems.slice(safePage * ICONS_PER_PAGE, (safePage + 1) * ICONS_PER_PAGE);

  const setQuery = (next: string) => {
    setQueryRaw(next);
    setPage(0);
  };

  const setTab = (next: string) => {
    setTabRaw(next);
    setPage(0);
  };

  const stepPage = (delta: -1 | 1): boolean => {
    const next = Math.max(0, Math.min(pageCount - 1, safePage + delta));
    if (next === safePage) return false;
    setPage(next);
    return true;
  };

  return {
    query,
    trimmedQuery,
    tab,
    safePage,
    pageCount,
    totalCount: iconEntries.length,
    catalogReady: catalog !== null,
    pageItems,
    setQuery,
    setTab,
    setPage,
    stepPage,
  };
}

interface MemoIconPickerProps {
  readonly state: MemoIconPickerState;
  readonly icon: string | undefined;
  readonly iconTint: boolean;
  readonly hasColor: boolean;
  readonly onPickIcon: (name: string | undefined) => void;
  readonly onToggleIconTint: (checked: boolean) => void;
}

export function MemoIconPicker({
  state,
  icon,
  iconTint,
  hasColor,
  onPickIcon,
  onToggleIconTint,
}: MemoIconPickerProps) {
  return (
    <PopGroup label="아이콘" className="watch-memo-group">
      <div className="watch-memo-icon-bar">
        <label className="watch-memo-search">
          <SearchIcon size={13} />
          <input
            type="text"
            aria-label="아이콘 검색"
            placeholder="검색 (반도체, 배당, chip…)"
            autoComplete="off"
            value={state.query}
            onChange={(e) => state.setQuery(e.target.value)}
          />
        </label>
        <label className="watch-memo-tint" data-disabled={hasColor ? undefined : ""}>
          <input
            type="checkbox"
            checked={hasColor && iconTint}
            disabled={!hasColor}
            onChange={(e) => onToggleIconTint(e.target.checked)}
          />
          <span>아이콘에 색</span>
        </label>
      </div>
      {state.trimmedQuery === "" && (
        <div className="watch-memo-tabs" role="tablist" aria-label="아이콘 묶음">
          {ICON_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={state.tab === tab}
              onClick={() => state.setTab(tab)}
            >
              {tab}
            </button>
          ))}
        </div>
      )}
      <div className="watch-memo-icons" data-memo-icon-grid="">
        {!state.catalogReady ? (
          <span className="watch-memo-icons-empty">아이콘 불러오는 중…</span>
        ) : state.pageItems.length === 0 ? (
          <span className="watch-memo-icons-empty">맞는 아이콘이 없습니다</span>
        ) : (
          state.pageItems.map((entry) =>
            entry === null ? (
              <button
                key="__none__"
                type="button"
                className="watch-memo-icon-btn watch-memo-icon-none"
                aria-pressed={icon === undefined}
                title="없음"
                onClick={() => onPickIcon(undefined)}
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
                aria-pressed={icon === entry.name}
                onClick={() => onPickIcon(entry.name)}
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
          disabled={state.safePage === 0}
          onClick={() => state.setPage(Math.max(0, state.safePage - 1))}
        >
          <ChevronLeftIcon size={12} />
        </button>
        <div className="watch-memo-pager-dots">
          {Array.from({ length: state.pageCount }, (_, index) => (
            <button
              key={index}
              type="button"
              className="watch-memo-pager-dot"
              aria-label={`${index + 1}쪽`}
              aria-current={index === state.safePage ? "page" : undefined}
              onClick={() => state.setPage(index)}
            />
          ))}
        </div>
        <span className="watch-memo-pager-info">{`${state.safePage + 1} / ${state.pageCount} · ${state.totalCount}개`}</span>
        <button
          type="button"
          className="watch-memo-pager-btn"
          aria-label="다음 쪽"
          disabled={state.safePage >= state.pageCount - 1}
          onClick={() => state.setPage(Math.min(state.pageCount - 1, state.safePage + 1))}
        >
          <ChevronRightIcon size={12} />
        </button>
      </div>
    </PopGroup>
  );
}
