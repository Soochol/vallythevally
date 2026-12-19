import { useCallback, useRef, useState } from "react";
import type { ScreenerHistorySort } from "../../api/generated/ScreenerHistorySort";
import { DEFAULT_SORT, nextSort, type ResultSort, type ResultSortKey, SCREENER_COLUMN_LABEL, type ScreenerExtraColumn } from "../../lib/screener";
import { SortIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";

type PastSortField = "day" | "change_rate" | "close" | "traded" | "name";

const PAST_SORT_FIELDS: readonly { readonly field: PastSortField; readonly label: string; readonly first: ScreenerHistorySort; readonly flipped: ScreenerHistorySort }[] = [
  { field: "day", label: "매칭일", first: "day_desc", flipped: "day_asc" },
  { field: "change_rate", label: "등락률", first: "change_rate_desc", flipped: "change_rate_asc" },
  { field: "close", label: "종가", first: "close_desc", flipped: "close_asc" },
  { field: "traded", label: "거래대금", first: "traded_desc", flipped: "traded_asc" },
  { field: "name", label: "종목명", first: "name_asc", flipped: "name_desc" },
];

function pastSortMeta(sort: ScreenerHistorySort): { readonly field: PastSortField; readonly label: string; readonly descending: boolean } {
  const descending = sort.endsWith("_desc");
  const entry = PAST_SORT_FIELDS.find((item) => item.first === sort || item.flipped === sort) ?? PAST_SORT_FIELDS[0]!;
  return { field: entry.field, label: entry.label, descending };
}

export function nextPastSort(current: ScreenerHistorySort, field: PastSortField): ScreenerHistorySort {
  const entry = PAST_SORT_FIELDS.find((item) => item.field === field) ?? PAST_SORT_FIELDS[0]!;
  if (current === entry.first) return entry.flipped;
  if (current === entry.flipped) return entry.first;
  return entry.first;
}

export function PastResultSortMenu({ sort, onSort }: { readonly sort: ScreenerHistorySort; readonly onSort: (sort: ScreenerHistorySort) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  }, []);
  const { field, label, descending } = pastSortMeta(sort);
  const directionLabel = DIRECTION_LABEL[descending ? "descending" : "ascending"];
  const items: MenuItem[] = PAST_SORT_FIELDS.map((item) => ({
    kind: "radio",
    label: item.label,
    value: item.field,
    checked: item.field === field,
    hint: item.field === field ? directionLabel : undefined,
    onSelect: () => onSort(nextPastSort(sort, item.field)),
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
        <SortIcon size={14} dir={descending ? "down" : "up"} />
      </button>
      {open && <Menu label="과거 결과 정렬" items={items} onClose={close} root={root} className="absolute right-0 top-[calc(100%+4px)]" />}
    </div>
  );
}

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
