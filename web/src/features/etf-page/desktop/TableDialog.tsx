import { type ReactNode, useId } from "react";
import { DialogFrame } from "../../../ui/DialogParts";
import { CloseIcon } from "../../../ui/icons";
import { TableHead } from "../../ui/ColHead";

export interface TableCell {
  readonly text: ReactNode;
  readonly tone?: "up" | "down" | "flat";
}

export interface TableRow {
  readonly key: string;
  readonly name: string;
  readonly cells: readonly TableCell[];
}

export function TableDialog({ title, columns, rows, onClose }: { title: string; columns: readonly string[]; rows: readonly TableRow[]; onClose: () => void }) {
  const titleId = useId();
  return (
    <DialogFrame solid labelledBy={titleId} onClose={onClose} width="max-h-[80dvh] w-[min(760px,calc(100vw-32px))]">
      <div className="eb-dialog-head">
        <h2 id={titleId} className="text-l font-semibold">{title}</h2>
        <button type="button" className="icon-btn" aria-label="표 닫기" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <div className="eb-dialog-body">
        <table className="eb-table">
          <TableHead>
            <tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr>
          </TableHead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <th scope="row" className="eb-table-name">{row.name}</th>
                {row.cells.map((cell, index) => <td key={columns[index + 1]} data-tone={cell.tone}>{cell.text}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </DialogFrame>
  );
}
