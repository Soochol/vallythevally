import type { ButtonHTMLAttributes, HTMLAttributes, ThHTMLAttributes } from "react";
import { SortIcon } from "../icons";

export type ColAlign = "start" | "center" | "end";
export type SortDirection = "ascending" | "descending";

export function ColHead({ className = "", ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={`ui-colhead ${className}`} />;
}

export function TableHead({ className = "", ...rest }: HTMLAttributes<HTMLTableSectionElement>) {
  return <thead {...rest} className={`ui-colhead ${className}`} />;
}

interface SortHeadProps extends Omit<ThHTMLAttributes<HTMLTableCellElement>, "align" | "aria-sort"> {
  cell?: "th" | "span";
  align?: ColAlign;
  direction: SortDirection | null;
  onSort(): void;
  buttonProps?: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "onClick"> & Record<`data-${string}`, string | boolean>;
}

export function SortHead({ cell = "th", align = "start", direction, onSort, buttonProps, children, ...rest }: SortHeadProps) {
  const Cell = cell;
  const semantics = cell === "th" ? { scope: "col" } : { role: "columnheader" };
  return (
    <Cell {...semantics} {...rest} data-align={align} aria-sort={direction ?? "none"}>
      <button {...buttonProps} type="button" className={`ui-colhead-sort ${buttonProps?.className ?? ""}`} onClick={onSort}>
        {children}
        {direction !== null && <SortIcon size={14} dir={direction === "descending" ? "down" : "up"} />}
      </button>
    </Cell>
  );
}
