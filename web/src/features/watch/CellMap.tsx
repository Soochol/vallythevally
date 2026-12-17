import type { WatchPlacement } from "../../layout/windows/watchGrid";

interface CellMapProps {
  readonly cols: number;
  readonly cells: WatchPlacement;
  readonly cell: number;
  readonly onPick: (cell: number) => void;
}

export function CellMap({ cols, cells, cell: current, onPick }: CellMapProps) {
  return (
    <div role="group" aria-label="아래 종목과 함께 칸으로 옮기기" className="watch-cell-map">
      <div className="ui-menu-heading">아래 종목과 함께 칸으로 옮기기</div>
      <div className="watch-cell-map-grid" style={{ "--watch-cols": cols } as React.CSSProperties}>
        {cells.map((groups, cell) => (
          <button
            key={cell}
            type="button"
            aria-label={`칸 ${cell + 1}`}
            aria-current={cell === current || undefined}
            data-filled={groups.length > 0 ? "" : undefined}
            disabled={cell === current}
            onClick={() => onPick(cell)}
          >
            {cell + 1}
          </button>
        ))}
      </div>
    </div>
  );
}
