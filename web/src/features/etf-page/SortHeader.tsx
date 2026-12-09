import { SortHead } from "../ui/ColHead";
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
  const classes = [
    numeric ? "etf-num" : "",
    hide === "m" ? "etf-hide-m" : hide === "s" ? "etf-hide-s" : "",
    className,
  ]
    .filter((token) => token !== "")
    .join(" ");

  return (
    <SortHead
      className={classes || undefined}
      align={numeric ? "end" : "start"}
      direction={active ? (sort.descending ? "descending" : "ascending") : null}
      onSort={() => onSort(columnKey)}
      buttonProps={{ className: "etf-sort-btn" }}
    >
      {label}
    </SortHead>
  );
}
