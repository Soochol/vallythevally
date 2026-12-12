import { useCallback, useRef, useState } from "react";
import { ChevronIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { usePhoneShellStore } from "../phone-shell";
import {
  PHONE_DENSITY_LABELS,
  type PhoneDensity,
  Segmented,
  type SegmentedOption,
  type SortDirection,
} from "../phone-ui";
import type { PhoneWatchSortKey, PhoneWatchSortState, PhoneWatchViewMode } from "./model";

const VIEW_OPTIONS: readonly SegmentedOption<PhoneWatchViewMode>[] = [
  { value: "list", label: "목록" },
  { value: "table", label: "표" },
  { value: "map", label: "지도" },
];

const SORT_OPTIONS: readonly { readonly key: PhoneWatchSortKey; readonly label: string; readonly defaultDir: SortDirection }[] = [
  { key: "manual", label: "저장 순", defaultDir: "asc" },
  { key: "changeRate", label: "등락률", defaultDir: "desc" },
  { key: "price", label: "현재가", defaultDir: "desc" },
  { key: "tradedValue", label: "거래대금", defaultDir: "desc" },
  { key: "program", label: "프로그램", defaultDir: "desc" },
  { key: "whale", label: "고래", defaultDir: "desc" },
  { key: "name", label: "이름", defaultDir: "asc" },
];

const SORT_LABELS: Readonly<Record<PhoneWatchSortKey, string>> = {
  manual: "저장 순",
  name: "이름",
  price: "현재가",
  changeRate: "등락률",
  change: "등락",
  tradedValue: "거래대금",
  volume: "거래량",
  program: "프로그램",
  whale: "고래",
};

const DENSITY_CYCLE: readonly PhoneDensity[] = ["compact", "normal", "spacious"];

export interface PhoneWatchToolbarProps {
  readonly viewMode: PhoneWatchViewMode;
  readonly onViewModeChange: (next: PhoneWatchViewMode) => void;
  readonly sort: PhoneWatchSortState;
  readonly onSortChange: (next: PhoneWatchSortState) => void;
}

export function PhoneWatchToolbar({
  viewMode,
  onViewModeChange,
  sort,
  onSortChange,
}: PhoneWatchToolbarProps) {
  const density = usePhoneShellStore((s) => s.density);
  const setDensity = usePhoneShellStore((s) => s.setDensity);
  const [sortOpen, setSortOpen] = useState(false);
  const sortRoot = useRef<HTMLDivElement>(null);
  const sortBtn = useRef<HTMLButtonElement>(null);

  const closeSort = useCallback((restoreFocus: boolean) => {
    setSortOpen(false);
    if (restoreFocus) sortBtn.current?.focus();
  }, []);

  const sortText =
    sort.key === "manual"
      ? SORT_LABELS.manual
      : `${SORT_LABELS[sort.key]} ${sort.direction === "asc" ? "↑" : "↓"}`;

  const sortItems: MenuItem[] = [
    { kind: "heading", label: "정렬" },
    ...SORT_OPTIONS.map(
      (option): MenuItem => ({
        kind: "radio",
        label: option.label,
        value: option.key,
        checked: sort.key === option.key,
        hint:
          sort.key === option.key && option.key !== "manual"
            ? sort.direction === "asc"
              ? "오름"
              : "내림"
            : undefined,
        onSelect: () => {
          if (option.key === "manual") {
            onSortChange({ key: "manual", direction: "asc" });
            return;
          }
          if (sort.key === option.key) {
            onSortChange({ key: option.key, direction: sort.direction === "desc" ? "asc" : "desc" });
            return;
          }
          onSortChange({ key: option.key, direction: option.defaultDir });
        },
      }),
    ),
  ];

  const cycleDensity = () => {
    const index = DENSITY_CYCLE.indexOf(density);
    const next = DENSITY_CYCLE[(index + 1) % DENSITY_CYCLE.length]!;
    setDensity(next);
  };

  return (
    <div className="phone-watch-toolbar" role="toolbar" aria-label="관심종목 보기 설정">
      <Segmented
        label="보기 방식"
        mode="radio"
        variant="boxed"
        options={VIEW_OPTIONS}
        value={viewMode}
        onChange={onViewModeChange}
      />
      <div className="phone-watch-toolbar-controls">
        <div ref={sortRoot} className="relative">
          <button
            ref={sortBtn}
            type="button"
            className="phone-watch-tool-btn"
            aria-label={`정렬: ${sortText}`}
            aria-haspopup="menu"
            aria-expanded={sortOpen}
            onClick={() => setSortOpen((prev) => !prev)}
          >
            <span>{sortText}</span>
            <ChevronIcon size={12} />
          </button>
          {sortOpen && (
            <Menu
              label="정렬 기준"
              items={sortItems}
              onClose={closeSort}
              root={sortRoot}
              className="fixed overflow-auto"
            />
          )}
        </div>
        <button
          type="button"
          className="phone-watch-tool-btn"
          aria-label={`행 밀도: ${PHONE_DENSITY_LABELS[density]}`}
          onClick={cycleDensity}
        >
          {`밀도 · ${PHONE_DENSITY_LABELS[density]}`}
        </button>
      </div>
    </div>
  );
}
