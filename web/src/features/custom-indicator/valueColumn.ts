import type { Extension } from "@codemirror/state";
import { EditorView, gutter, GutterMarker } from "@codemirror/view";
import { SPARK_HEIGHT, SPARK_WIDTH, sparkPaths, sparkX, valueText, type ValueRow } from "./lineValues";

export interface ValueBoard {
  readonly rows: ReadonlyMap<number, ValueRow>;
  readonly from: number;
  readonly to: number;
  readonly cursor: number | null;
  readonly last: number;
  readonly stale: boolean;
}

export interface ValueColumn {
  readonly extension: Extension;
  show(board: ValueBoard): void;
}

const EMPTY: ValueBoard = { rows: new Map(), from: 0, to: 0, cursor: null, last: 0, stale: false };
const SVG = "http://www.w3.org/2000/svg";

interface Cell {
  readonly line: number;
  readonly view: EditorView;
  readonly svg: SVGSVGElement;
  readonly paths: SVGGElement;
  readonly cursor: SVGLineElement;
  readonly text: HTMLSpanElement;
  drawn: { row: ValueRow; from: number; to: number } | null;
}

function paint(box: HTMLElement, cell: Cell, board: ValueBoard): void {
  const { state } = cell.view;
  const found = board.rows.get(cell.line);
  const row = found && cell.line <= state.doc.lines && state.doc.line(cell.line).text === found.text ? found : null;
  box.toggleAttribute("data-empty", row === null);
  box.toggleAttribute("data-stale", board.stale);
  if (!row) {
    cell.drawn = null;
    cell.paths.replaceChildren();
    cell.text.textContent = "";
    cell.cursor.setAttribute("visibility", "hidden");
    return;
  }
  if (cell.drawn?.row !== row || cell.drawn.from !== board.from || cell.drawn.to !== board.to) {
    cell.drawn = { row, from: board.from, to: board.to };
    cell.paths.replaceChildren(
      ...sparkPaths(row, board.from, board.to).map(({ d, color, width }) => {
        const path = document.createElementNS(SVG, "path");
        path.setAttribute("d", d);
        path.setAttribute("stroke-width", String(width));
        path.style.stroke = color;
        return path;
      }),
    );
  }
  const index = board.cursor ?? board.last;
  cell.text.textContent = valueText(row, index);
  cell.text.title = cell.text.textContent;
  box.toggleAttribute("data-pair", row.traces.length > 1);
  const shown = board.cursor !== null && index >= board.from && index < board.to;
  cell.cursor.setAttribute("visibility", shown ? "visible" : "hidden");
  if (!shown) return;
  const x = String(sparkX(index, board.from, board.to));
  cell.cursor.setAttribute("x1", x);
  cell.cursor.setAttribute("x2", x);
}

export function createValueColumn(): ValueColumn {
  let board = EMPTY;
  const cells = new Map<HTMLElement, Cell>();

  class Marker extends GutterMarker {
    constructor(private readonly line: number) {
      super();
    }

    eq(other: Marker) {
      return other.line === this.line;
    }

    toDOM(view: EditorView) {
      const box = document.createElement("div");
      box.className = "ci-value";
      box.dataset.line = String(this.line);
      const svg = document.createElementNS(SVG, "svg");
      svg.setAttribute("viewBox", `0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`);
      const paths = document.createElementNS(SVG, "g");
      const cursor = document.createElementNS(SVG, "line");
      cursor.setAttribute("y1", "0");
      cursor.setAttribute("y2", String(SPARK_HEIGHT));
      svg.append(paths, cursor);
      const text = document.createElement("span");
      box.append(svg, text);
      const cell: Cell = { line: this.line, view, svg, paths, cursor, text, drawn: null };
      cells.set(box, cell);
      paint(box, cell, board);
      return box;
    }

    destroy(dom: Node) {
      cells.delete(dom as HTMLElement);
    }
  }

  return {
    extension: gutter({
      class: "ci-value-gutter",
      side: "after",
      lineMarker: (view, block) => new Marker(view.state.doc.lineAt(block.from).number),
      lineMarkerChange: (update) => update.docChanged,
    }),
    show(next) {
      board = next;
      for (const [box, cell] of cells) paint(box, cell, board);
    },
  };
}
