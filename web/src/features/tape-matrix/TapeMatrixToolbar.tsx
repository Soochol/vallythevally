import { useRef, useState } from "react";
import { type TapeGrid, type TapeMatrixShow } from "../../layout/windows/tapeMatrixConfig";
import { CogIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { TapeArrayPicker } from "./TapeArrayPicker";
import type { TapeBodySize, TapeGridMetrics } from "./tapeGridLayout";

const SHOW_FLAGS: readonly { readonly key: keyof TapeMatrixShow; readonly label: string }[] = [
  { key: "rate", label: "호가별 등락률" },
  { key: "bars", label: "잔량 막대" },
  { key: "totals", label: "총잔량 비율 바" },
  { key: "vi", label: "VI·예상체결 표시" },
  { key: "skip", label: "빈 호가 건너뛰기" },
];

export interface TapeMatrixToolbarProps {
  readonly grid: TapeGrid;
  readonly show: TapeMatrixShow;
  readonly hiddenSymbols: number;
  readonly filledCells: number;
  readonly body: TapeBodySize;
  readonly metrics: TapeGridMetrics;
  readonly onResize: (cols: number, rows: number) => void;
  readonly onRevealHidden: () => void;
  readonly onToggleShow: (key: keyof TapeMatrixShow, checked: boolean) => void;
  readonly onClearAll: () => void;
}

type Open = "array" | "settings" | null;

export function TapeMatrixToolbar({
  grid,
  show,
  hiddenSymbols,
  filledCells,
  body,
  metrics,
  onResize,
  onRevealHidden,
  onToggleShow,
  onClearAll,
}: TapeMatrixToolbarProps) {
  const [open, setOpen] = useState<Open>(null);
  const arrayRef = useRef<HTMLButtonElement>(null);
  const gearRef = useRef<HTMLButtonElement>(null);
  const toggle = (which: Exclude<Open, null>) => setOpen((was) => (was === which ? null : which));

  return (
    <div className="tm-head" data-testid="tape-matrix-toolbar">
      <button
        ref={arrayRef}
        type="button"
        className="tm-tb-btn"
        data-testid="tape-array-btn"
        aria-haspopup="dialog"
        aria-expanded={open === "array"}
        aria-label={`배열 ${grid.cols}열 ${grid.rows}행`}
        onClick={() => toggle("array")}
      >
        <span className="tm-array-glyph" aria-hidden="true">
          {Array.from({ length: 6 }, (_, at) => <i key={at} />)}
        </span>
        <span>{grid.cols} × {grid.rows}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open === "array" && (
        <TapeArrayPicker
          grid={grid}
          body={body}
          metrics={metrics}
          showTotals={show.totals}
          anchor={arrayRef}
          onPick={(cols, rows) => {
            setOpen(null);
            onResize(cols, rows);
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {hiddenSymbols > 0 && (
        <button type="button" className="tm-tb-btn" data-testid="tape-hidden-btn" onClick={onRevealHidden}>
          가려진 {hiddenSymbols}종목
        </button>
      )}
      <span className="tm-spacer" />
      <button
        ref={gearRef}
        type="button"
        className="tm-tb-icon"
        data-testid="tape-settings-btn"
        title="표시 설정"
        aria-label="표시 설정"
        aria-expanded={open === "settings"}
        onClick={() => toggle("settings")}
      >
        <CogIcon size={14} />
      </button>
      {open === "settings" && (
        <Popover
          solid
          anchor={gearRef}
          releasesClick={(target) => gearRef.current?.contains(target) === true}
          onClose={() => setOpen(null)}
          role="dialog"
          aria-label="표시 설정"
          className="tm-pop"
          data-testid="tape-settings-popover"
        >
          <p className="tm-pop-head">표시 설정</p>
          {SHOW_FLAGS.map((flag) => (
            <label key={flag.key} className="tm-pop-flag">
              <input type="checkbox" checked={show[flag.key]} onChange={(event) => onToggleShow(flag.key, event.target.checked)} />
              <span>{flag.label}</span>
            </label>
          ))}
        </Popover>
      )}
      <button
        type="button"
        className="tm-tb-btn"
        data-testid="tape-clear-all-btn"
        disabled={filledCells === 0}
        onClick={onClearAll}
      >
        모두 비우기
      </button>
    </div>
  );
}
