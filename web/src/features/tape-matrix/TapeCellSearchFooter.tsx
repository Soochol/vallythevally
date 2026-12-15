import { type ReactNode, useMemo } from "react";
import { useSymbolInfo } from "../../api/queries";
import { resolveTapeMatrixConfig } from "../../layout/windows/tapeMatrixConfig";
import { useLayoutStore } from "../../stores/layout";
import type { TapeCellTarget } from "../../stores/selection";
import "./tapeCellSearchFooter.css";

interface Props {
  readonly target: TapeCellTarget;
  readonly hints: (filled: boolean) => ReactNode;
  readonly onRetarget: (index: number) => void;
}

export function TapeCellSearchFooter({ target, hints, onRetarget }: Props) {
  const rawWindow = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === target.windowId);
    return win && win.kind === "tape_matrix" ? win : undefined;
  });
  const { grid } = useMemo(() => resolveTapeMatrixConfig(rawWindow), [rawWindow]);
  const targetCell = grid.cells[target.index] ?? null;
  const targetName = useSymbolInfo(targetCell?.symbol ?? null).data?.name ?? targetCell?.symbol;
  const count = grid.cols * grid.rows;
  return (
    <div className="tm-search-foot" data-testid="tape-search-footer">
      <div role="group" aria-label="넣을 칸" className="tm-search-map" style={{ gridTemplateColumns: `repeat(${grid.cols}, var(--tm-map-w))` }}>
        {Array.from({ length: count }, (_, index) => {
          const cell = grid.cells[index] ?? null;
          const state = index === target.index ? "target" : cell !== null ? "filled" : "empty";
          const label = `${index + 1}번 칸${cell !== null ? ` · ${cell.symbol}` : " · 빈 칸"}`;
          return (
            <button
              key={index}
              type="button"
              tabIndex={-1}
              data-testid={`tape-search-map-${index}`}
              data-state={state}
              aria-pressed={index === target.index}
              aria-label={label}
              title={label}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onRetarget(index)}
            >
              {index + 1}
            </button>
          );
        })}
      </div>
      <span className="tm-search-target" data-testid="tape-search-target">
        넣을 칸 <strong>{target.index + 1}번{targetCell !== null ? ` · ${targetName} 대신` : ""}</strong>
      </span>
      <span className="tm-search-sp" />
      <div role="group" aria-label="키 안내" className="tm-search-hints">{hints(targetCell !== null)}</div>
    </div>
  );
}
