import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import { defaultPutGroup } from "../../lib/watchlist";
import { BookIcon, ChevronIcon, HeatmapIcon, ListIcon, MoreIcon, PlusIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import type { PhonePersistedWatchTabId } from "../phone-shell/routes";
import type { SortDirection } from "../phone-ui";
import type { PhoneWatchSortKey, PhoneWatchSortState } from "./model";

const SORT_OPTIONS: readonly {
  readonly key: PhoneWatchSortKey;
  readonly label: string;
  readonly defaultDir: SortDirection;
}[] = [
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

export function putGroupForPhoneList(list: Watchlist): string {
  return defaultPutGroup(list) ?? list.groups[0]!.id;
}

export interface PhoneWatchListPickerProps {
  readonly list: Watchlist;
  readonly lists: readonly Watchlist[];
  readonly onSelectList: (id: string) => void;
}

export function PhoneWatchListPicker({
  list,
  lists,
  onSelectList,
}: PhoneWatchListPickerProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  }, []);

  const items: MenuItem[] = lists.map((candidate): MenuItem => ({
    kind: "radio",
    label: candidate.name,
    value: candidate.id,
    hint: `${candidate.symbols.length}종목`,
    checked: candidate.id === list.id,
    onSelect: () => onSelectList(candidate.id),
  }));

  return (
    <div ref={root} className="phone-watch-list-picker">
      <button
        ref={button}
        type="button"
        className="phone-watch-list-trigger"
        data-phone-watch-list-picker=""
        aria-label={`목록 고르기: ${list.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="truncate">{list.name}</span>
        <ChevronIcon size={14} />
      </button>
      {open && (
        <Menu
          label="목록 고르기"
          items={items}
          onClose={close}
          root={root}
          className="fixed max-h-[70vh] overflow-auto"
        />
      )}
    </div>
  );
}

const WATCH_VIEWS = [
  { id: "list", label: "목록", Icon: ListIcon },
  { id: "table", label: "표", Icon: BookIcon },
  { id: "map", label: "지도", Icon: HeatmapIcon },
] as const satisfies readonly { readonly id: PhonePersistedWatchTabId; readonly label: string; readonly Icon: typeof ListIcon }[];

function PhoneWatchViewButton({
  view,
  onSelectView,
  onEdit,
}: {
  readonly view: PhonePersistedWatchTabId;
  readonly onSelectView: (view: PhonePersistedWatchTabId) => void;
  readonly onEdit: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  }, []);
  const current = WATCH_VIEWS.find((item) => item.id === view) ?? WATCH_VIEWS[0];

  return (
    <div ref={root} className="relative flex-none">
      <button
        ref={button}
        type="button"
        className="phone-shell-icon-btn"
        aria-label={`보기: ${current.label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="phone-watch-view-btn"
        onClick={() => setOpen((previous) => !previous)}
      >
        <current.Icon size={20} />
      </button>
      {open && (
        <Menu
          label="보기와 편집"
          items={[
            ...WATCH_VIEWS.map(
              (item): MenuItem => ({
                kind: "radio",
                label: item.label,
                value: item.id,
                checked: item.id === view,
                onSelect: () => onSelectView(item.id),
              }),
            ),
            { kind: "separator" },
            { kind: "action", label: "목록 편집", onSelect: onEdit },
          ]}
          onClose={close}
          root={root}
          className="fixed overflow-auto"
        />
      )}
    </div>
  );
}

export interface PhoneWatchHeaderActionsProps {
  readonly editing: boolean;
  readonly view: PhonePersistedWatchTabId;
  readonly onSelectView: (view: PhonePersistedWatchTabId) => void;
  readonly onEdit: () => void;
  readonly onEndEdit: () => void;
  readonly sort: PhoneWatchSortState;
  readonly onSortChange: (next: PhoneWatchSortState) => void;
  readonly onOpenPutSearch: () => void;
  readonly settingsOpen: boolean;
  readonly settingsButtonRef: RefObject<HTMLButtonElement | null>;
  readonly onOpenSettings: () => void;
}

export function PhoneWatchHeaderActions({
  editing,
  view,
  onSelectView,
  onEdit,
  onEndEdit,
  sort,
  onSortChange,
  onOpenPutSearch,
  settingsOpen,
  settingsButtonRef,
  onOpenSettings,
}: PhoneWatchHeaderActionsProps) {
  const [sortOpen, setSortOpen] = useState(false);
  const sortRoot = useRef<HTMLDivElement>(null);
  const sortBtn = useRef<HTMLButtonElement>(null);

  const closeSort = useCallback((restoreFocus: boolean) => {
    setSortOpen(false);
    if (restoreFocus) sortBtn.current?.focus();
  }, []);

  useEffect(() => {
    if (editing) setSortOpen(false);
  }, [editing]);

  if (editing) {
    return (
      <>
        <button type="button" className="phone-watch-sort-btn" onClick={onEndEdit}>
          편집 끝내기
        </button>
        <button
          type="button"
          className="phone-shell-icon-btn"
          aria-label="관심종목에 넣기"
          aria-haspopup="dialog"
          onClick={onOpenPutSearch}
        >
          <PlusIcon size={20} />
        </button>
      </>
    );
  }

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
            onSortChange({
              key: option.key,
              direction: sort.direction === "desc" ? "asc" : "desc",
            });
            return;
          }
          onSortChange({ key: option.key, direction: option.defaultDir });
        },
      }),
    ),
  ];

  return (
    <>
      <div ref={sortRoot} className="relative flex-none">
        <button
          ref={sortBtn}
          type="button"
          className="phone-watch-sort-btn num"
          aria-label={`정렬: ${sortText}`}
          aria-haspopup="menu"
          aria-expanded={sortOpen}
          onClick={() => setSortOpen((prev) => !prev)}
        >
          <span>{sortText}</span>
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
      <PhoneWatchViewButton view={view} onSelectView={onSelectView} onEdit={onEdit} />
      <button
        type="button"
        className="phone-shell-icon-btn"
        aria-label="관심종목에 넣기"
        aria-haspopup="dialog"
        onClick={onOpenPutSearch}
      >
        <PlusIcon size={20} />
      </button>
      <button
        ref={settingsButtonRef}
        type="button"
        className="phone-shell-icon-btn"
        aria-label="보기 설정"
        aria-haspopup="dialog"
        aria-expanded={settingsOpen}
        onClick={onOpenSettings}
      >
        <MoreIcon size={20} />
      </button>
    </>
  );
}
