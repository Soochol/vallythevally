import type { CSSProperties, ReactNode } from "react";
import { LIST_COLUMN_GAP } from "./listRow";

export const LIST_HEAD = "text-row-sub text-text-3";

interface ListHeadProps {
  template: CSSProperties;
  className?: string;
  title?: string;
  indent?: number;
  children: ReactNode;
}

export function ListHead({ template, className = "", title, indent, children }: ListHeadProps) {
  return (
    <div data-list-head="" className={`grid h-[var(--win-colhead-h)] flex-none items-center border-b border-line bg-bg px-[var(--win-pad-x)] ${LIST_HEAD} ${className}`} style={{ ...template, columnGap: LIST_COLUMN_GAP, paddingLeft: indent }} aria-hidden="true" title={title}>
      {children}
    </div>
  );
}
