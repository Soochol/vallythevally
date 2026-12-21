import type { ReactNode } from "react";
import type { SheetPaneLayout } from "./sheetLayout";

export interface SheetSplitPanesProps {
  readonly layout: SheetPaneLayout;
  readonly list: ReactNode;
  readonly detail: ReactNode;
  readonly detailClassName?: string;
  readonly children?: ReactNode;
}

export function SheetSplitPanes({
  layout,
  list,
  detail,
  detailClassName = "",
  children,
}: SheetSplitPanesProps) {
  const detailClasses = detailClassName
    ? `comm-sheet-pane comm-sheet-pane-detail ${detailClassName}`
    : "comm-sheet-pane comm-sheet-pane-detail";

  return (
    <div className="comm-sheet-panes" data-sheet-layout={layout}>
      <div className="comm-sheet-pane comm-sheet-pane-list" data-sheet-pane="list">
        {list}
      </div>
      {layout === "split" && (
        <div className={detailClasses} data-sheet-pane="detail">
          {detail}
        </div>
      )}
      {children}
    </div>
  );
}
