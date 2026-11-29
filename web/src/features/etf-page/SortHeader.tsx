import type { SortState } from "./tableSort";

interface SortHeaderProps {
  columnKey: string;
  label: string;
  sort: SortState | null;
  onSort: (key: string) => void;
  numeric?: boolean;
  hide?: "m" | "s";
  className?: string;
}

export function SortHeader({
  columnKey,
  label,
  sort,
  onSort,
  numeric = false,
  hide,
  className = "",
}: SortHeaderProps) {
  const active = sort !== null && sort.key === columnKey;
  const ariaSort = active ? (sort.descending ? "descending" : "ascending") : "none";
  const classes = [
    numeric ? "etf-num" : "",
    hide === "m" ? "etf-hide-m" : hide === "s" ? "etf-hide-s" : "",
    className,
  ]
    .filter((token) => token !== "")
    .join(" ");

  return (
    <th scope="col" className={classes || undefined} aria-sort={ariaSort}>
      <button type="button" className="etf-sort-btn" data-active={active ? "true" : undefined} onClick={() => onSort(columnKey)}>
        <span>{label}</span>
        <span className="etf-sort-arrow" aria-hidden="true">
          {active ? (sort.descending ? "↓" : "↑") : "↕"}
        </span>
      </button>
    </th>
  );
}
