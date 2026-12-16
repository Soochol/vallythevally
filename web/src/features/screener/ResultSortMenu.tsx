import { useCallback, useRef, useState } from "react";
import { DEFAULT_SORT, nextSort, type ResultSort, type ResultSortKey, SCREENER_COLUMN_LABEL, type ScreenerExtraColumn } from "../../lib/screener";
import { SortIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";

type BaseSortKey = Exclude<ResultSortKey, ScreenerExtraColumn>;

const BASE_LABEL: Record<BaseSortKey, string> = { name: "종목명", close: "현재가", changeRate: "등락률" };
const BASE_KEYS: readonly ResultSortKey[] = [DEFAULT_SORT.key, "changeRate", "close", "tradedMillionWon", "name"];
const DIRECTION_LABEL = { descending: "내림차순", ascending: "오름차순" } as const;

const isBaseKey = (key: ResultSortKey): key is BaseSortKey => Object.hasOwn(BASE_LABEL, key);

export function resultSortLabel(key: ResultSortKey, minute: boolean): string {
  if (isBaseKey(key)) return BASE_LABEL[key];
  return key === "matchedDate" && minute ? "기준 봉" : SCREENER_COLUMN_LABEL[key];
}

interface Props {
  sort: ResultSort;
  extra: readonly ScreenerExtraColumn[];
  minute: boolean;
  onSort(sort: ResultSort): void;
}

export function ResultSortMenu({ sort, extra, minute, onSort }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  }, []);
  const label = resultSortLabel(sort.key, minute);
  const directionLabel = DIRECTION_LABEL[sort.descending ? "descending" : "ascending"];
  const keys = new Set<ResultSortKey>([...BASE_KEYS, ...extra]);
  const items: MenuItem[] = [...keys].map((key) => ({
    kind: "radio",
    label: resultSortLabel(key, minute),
    value: key,
    checked: key === sort.key,
    hint: key === sort.key ? directionLabel : undefined,
    onSelect: () => onSort(nextSort(sort, key)),
  }));
  return (
    <div ref={root} className="relative flex-none">
      <button
        ref={button}
        type="button"
        data-chart-control
        className="btn-ghost btn-sm h-[var(--ctl-s)] gap-1 text-xs"
        title={`정렬: ${label} ${directionLabel}`}
        aria-label={`정렬: ${label} ${directionLabel}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <span className="scr-sort-label">{label}</span>
        <SortIcon size={14} dir={sort.descending ? "down" : "up"} />
      </button>
      {open && <Menu label="결과 정렬" items={items} onClose={close} root={root} className="absolute right-0 top-[calc(100%+4px)]" />}
    </div>
  );
}
