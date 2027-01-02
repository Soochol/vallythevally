import { useCallback, useEffect, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import { defaultPutGroup } from "../../lib/watchlist";
import { useWatchlistSymbolCap } from "../../stores/keyPresence";
import { MoreIcon, PlusIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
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
  { key: "volume", label: "거래량", defaultDir: "desc" },
  { key: "name", label: "이름", defaultDir: "asc" },
];

export function putGroupForPhoneList(list: Watchlist): string {
  return defaultPutGroup(list) ?? list.groups[0]!.id;
}

export interface PhoneWatchHeaderActionsProps {
  readonly editing: boolean;
  readonly onEdit: () => void;
  readonly onEndEdit: () => void;
  readonly sort: PhoneWatchSortState;
  readonly onSortChange: (next: PhoneWatchSortState) => void;
  readonly onOpenPutSearch: () => void;
  readonly totalSymbolCount: number;
}

export function PhoneWatchHeaderActions({
  editing,
  onEdit,
  onEndEdit,
  sort,
  onSortChange,
  onOpenPutSearch,
  totalSymbolCount,
}: PhoneWatchHeaderActionsProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const cap = useWatchlistSymbolCap();

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  }, []);

  useEffect(() => {
    if (editing) setOpen(false);
  }, [editing]);

  const putButton = (
    <button
      type="button"
      className="phone-shell-icon-btn"
      aria-label="관심종목에 넣기"
      aria-haspopup="dialog"
      onClick={onOpenPutSearch}
    >
      <PlusIcon size={20} />
    </button>
  );

  if (editing) {
    return (
      <>
        <button type="button" className="phone-watch-done-btn" onClick={onEndEdit}>
          편집 끝내기
        </button>
        {putButton}
      </>
    );
  }

  const items: MenuItem[] = [
    { kind: "action", label: "목록 편집", onSelect: onEdit },
    { kind: "separator" },
    { kind: "heading", label: "정렬" },
    ...SORT_OPTIONS.map(
      (option): MenuItem => ({
        kind: "radio",
        label: option.label,
        value: option.key,
        checked: sort.key === option.key,
        hint: sort.key === option.key && option.key !== "manual" ? (sort.direction === "asc" ? "오름" : "내림") : undefined,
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
    ...(cap === null
      ? []
      : ([{ kind: "separator" }, { kind: "heading", label: `${totalSymbolCount} / ${cap}종목` }] satisfies MenuItem[])),
  ];

  return (
    <>
      {putButton}
      <div ref={root} className="relative flex-none">
        <button
          ref={button}
          type="button"
          className="phone-shell-icon-btn"
          aria-label="관심종목 더 보기"
          aria-haspopup="menu"
          aria-expanded={open}
          data-testid="phone-watch-more-btn"
          onClick={() => setOpen((previous) => !previous)}
        >
          <MoreIcon size={20} />
        </button>
        {open && <Menu label="관심종목 메뉴" items={items} onClose={close} root={root} className="fixed overflow-auto" />}
      </div>
    </>
  );
}
