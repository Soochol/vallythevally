import type { ReactNode, Ref } from "react";
import { type EmptyKind, EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { type ColAlign, SortHead, TableHead } from "../ui/ColHead";
import type { PhoneDensity, PhoneTableSort, SortDirection } from "./types";

export type PhoneTableAlign = "left" | "right" | "center";

const HEAD_ALIGN: Record<PhoneTableAlign, ColAlign> = { left: "start", right: "end", center: "center" };

export interface PhoneTableColumn<T, K extends string = string> {
  readonly key: K;
  readonly label: string;
  readonly align?: PhoneTableAlign;
  readonly numeric?: boolean;
  readonly sortable?: boolean;
  readonly defaultSort?: SortDirection;
  readonly width?: number;
  readonly render: (row: T, index: number) => ReactNode;
}

export function nextTableSort<K extends string>(
  current: PhoneTableSort<K> | null | undefined,
  key: K,
  defaultDirection: SortDirection = "desc",
): PhoneTableSort<K> {
  if (current && current.key === key) {
    return { key, direction: current.direction === "desc" ? "asc" : "desc" };
  }
  return { key, direction: defaultDirection };
}

export type PhoneTableRowKind = "group" | "child" | "total";

export interface PhoneTableProps<T, K extends string = string> {
  readonly columns: readonly [PhoneTableColumn<T, K>, ...PhoneTableColumn<T, K>[]];
  readonly rows: readonly T[];
  readonly getRowKey: (row: T, index: number) => string;
  readonly density?: PhoneDensity;
  readonly sort?: PhoneTableSort<K> | null;
  readonly onSortChange?: (next: PhoneTableSort<K>) => void;
  readonly onRowClick?: (row: T) => void;
  readonly activeRowKey?: string | null;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly onRetry?: () => void;
  readonly emptyTitle?: string;
  readonly emptyDescription?: ReactNode;
  readonly emptyKind?: EmptyKind;
  readonly caption?: string;
  readonly ariaLabel?: string;
  readonly className?: string;
  readonly scrollRef?: Ref<HTMLDivElement>;
  readonly topSpacer?: number;
  readonly bottomSpacer?: number;
  readonly flow?: boolean;
  readonly rowKind?: (row: T) => PhoneTableRowKind | undefined;
  readonly rowData?: (row: T) => Readonly<Record<`data-${string}`, string>>;
}

export function PhoneTable<T, K extends string = string>({
  columns,
  rows,
  getRowKey,
  density = "normal",
  sort = null,
  onSortChange,
  onRowClick,
  activeRowKey = null,
  loading = false,
  error = null,
  onRetry,
  emptyTitle = "표시할 항목이 없습니다",
  emptyDescription,
  emptyKind = "none",
  caption,
  ariaLabel,
  className = "",
  scrollRef,
  topSpacer = 0,
  bottomSpacer = 0,
  flow = false,
  rowKind,
  rowData,
}: PhoneTableProps<T, K>) {
  if (loading && rows.length === 0) {
    return <Skeleton shape="row" rows={6} retry={onRetry} />;
  }

  if (error !== null && rows.length === 0) {
    return onRetry ? (
      <ErrorState message={error} retry={onRetry} />
    ) : (
      <EmptyState kind="failed" title={error} />
    );
  }

  if (rows.length === 0) {
    return (
      <EmptyState kind={emptyKind} title={emptyTitle}>
        {emptyDescription}
      </EmptyState>
    );
  }

  const [firstColumn, ...restColumns] = columns;
  const sized = columns.some((column) => column.width !== undefined);

  const renderHeadCell = (column: PhoneTableColumn<T, K>, index: number) => {
    const align: PhoneTableAlign = column.align ?? (index === 0 ? "left" : "right");
    const headAlign = HEAD_ALIGN[align];
    if (!column.sortable || !onSortChange) {
      return (
        <th key={column.key} scope="col" data-col={column.key} data-align={headAlign}>
          {column.label}
        </th>
      );
    }
    return (
      <SortHead
        key={column.key}
        data-col={column.key}
        align={headAlign}
        direction={sort?.key !== column.key ? null : sort.direction === "asc" ? "ascending" : "descending"}
        onSort={() => onSortChange(nextTableSort(sort, column.key, column.defaultSort ?? "desc"))}
        buttonProps={{ className: "phone-table-sort" }}
      >
        <span>{column.label}</span>
      </SortHead>
    );
  };

  return (
    <div
      ref={scrollRef}
      data-swipe-ignore={flow ? undefined : "true"}
      data-flow={flow ? "true" : undefined}
      className={className ? `phone-table-wrap ${className}` : "phone-table-wrap"}
    >
      <table className="phone-table" data-density={density} data-sized={sized ? "true" : undefined} aria-label={ariaLabel}>
        {caption && <caption className="sr-only">{caption}</caption>}
        {sized && (
          <colgroup>
            {columns.map((column) => (
              <col key={column.key} style={column.width === undefined ? undefined : { width: column.width }} />
            ))}
          </colgroup>
        )}
        <TableHead data-surface="phone">
          <tr>
            {renderHeadCell(firstColumn, 0)}
            {restColumns.map((column, index) => renderHeadCell(column, index + 1))}
          </tr>
        </TableHead>
        <tbody>
          {topSpacer > 0 && (
            <tr aria-hidden="true" className="phone-table-spacer">
              <td colSpan={columns.length} style={{ height: topSpacer }} />
            </tr>
          )}
          {rows.map((row, rowIndex) => {
            const key = getRowKey(row, rowIndex);
            const active = activeRowKey !== null && activeRowKey === key;
            const kind = rowKind?.(row);
            if (kind === "group") {
              return (
                <tr key={key} data-kind="group">
                  <th scope="rowgroup" colSpan={columns.length}>
                    {firstColumn.render(row, rowIndex)}
                  </th>
                </tr>
              );
            }
            const interactive = onRowClick !== undefined;
            return (
              <tr
                key={key}
                data-row={key}
                data-kind={kind}
                {...rowData?.(row)}
                data-active={active ? "true" : undefined}
                data-interactive={interactive ? "true" : undefined}
                onClick={
                  interactive
                    ? (event) => {
                        if (event.target instanceof Element && event.target.closest("button, a, input, select, textarea")) {
                          return;
                        }
                        onRowClick(row);
                      }
                    : undefined
                }
              >
                <th scope="row" data-col={firstColumn.key}>
                  {interactive ? (
                    <button
                      type="button"
                      className="phone-table-row-btn"
                      aria-current={active ? "true" : undefined}
                      onClick={() => onRowClick(row)}
                    >
                      {firstColumn.render(row, rowIndex)}
                    </button>
                  ) : (
                    firstColumn.render(row, rowIndex)
                  )}
                </th>
                {restColumns.map((column) => {
                  const align: PhoneTableAlign = column.align ?? "right";
                  return (
                    <td
                      key={column.key}
                      data-col={column.key}
                      data-align={align}
                      className={column.numeric ? "num" : undefined}
                    >
                      {column.render(row, rowIndex)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          {bottomSpacer > 0 && (
            <tr aria-hidden="true" className="phone-table-spacer">
              <td colSpan={columns.length} style={{ height: bottomSpacer }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
