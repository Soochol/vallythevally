import { useRef, useState } from "react";
import { hiddenSymbolCount, MAX_TAPE_COLS, MAX_TAPE_ROWS, type TapeGrid, type TapeMatrixShow } from "../../layout/windows/tapeMatrixConfig";
import { ChevronIcon, CogIcon } from "../../ui/icons";
import { PopToggle } from "../overlay/PopoverFrame";
import { DropPills, DropRow, SettingsDrop } from "../overlay/SettingsDrop";
import { TradeHighlightField } from "../trades/TradeHighlightField";
import { TextButton, WindowToolbar } from "../ui/WindowRows";
import { ArrayPicker } from "../array-picker/ArrayPicker";
import { arrayNote, type ArrayShape } from "../array-picker/arrayShape";
import { type TapeBodySize, type TapeGridMetrics, tapeScrollAxes } from "./tapeGridLayout";

const SHOW_FLAGS: readonly { readonly key: keyof TapeMatrixShow; readonly label: string; readonly ariaLabel?: string }[] = [
  { key: "rate", label: "등락률", ariaLabel: "호가별 등락률" },
  { key: "divider", label: "구분선" },
  { key: "bars", label: "잔량 막대" },
  { key: "totals", label: "총잔량" },
  { key: "vi", label: "VI·예상체결", ariaLabel: "VI·예상체결 표시" },
  { key: "skip", label: "빈 호가 건너뛰기" },
];

export interface TapeMatrixToolbarProps {
  readonly grid: TapeGrid;
  readonly show: TapeMatrixShow;
  readonly hiddenSymbols: number;
  readonly filledCells: number;
  readonly body: TapeBodySize;
  readonly metrics: TapeGridMetrics;
  readonly largestBody: () => TapeBodySize;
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
  largestBody,
  onResize,
  onRevealHidden,
  onToggleShow,
  onClearAll,
}: TapeMatrixToolbarProps) {
  const [open, setOpen] = useState<Open>(null);
  const arrayRef = useRef<HTMLButtonElement>(null);
  const gearRef = useRef<HTMLButtonElement>(null);
  const noteFor = (preview: ArrayShape) => {
    const hidden = hiddenSymbolCount({ ...grid, ...preview });
    const now = tapeScrollAxes(body, preview, show.totals, metrics);
    const fits = !now.horizontal && !now.vertical;
    return arrayNote(hidden > 0 ? `${hidden}종목` : null, fits ? now : tapeScrollAxes(largestBody(), preview, show.totals, metrics), fits ? "widen" : "grow");
  };
  const toggle = (which: Exclude<Open, null>) => setOpen((was) => (was === which ? null : which));

  return (
    <WindowToolbar
      buttons
      data-testid="tape-matrix-toolbar"
      trailing={
        <>
          <TextButton data-testid="tape-clear-all-btn" disabled={filledCells === 0} onClick={onClearAll}>
            모두 비우기
          </TextButton>
          <button
            ref={gearRef}
            type="button"
            className="icon-btn"
            data-testid="tape-settings-btn"
            title="표시 설정"
            aria-label="표시 설정"
            aria-expanded={open === "settings"}
            onClick={() => toggle("settings")}
          >
            <CogIcon size={14} />
          </button>
        </>
      }
    >
      <TextButton
        ref={arrayRef}
        data-testid="tape-array-btn"
        aria-haspopup="dialog"
        expanded={open === "array"}
        aria-label={`배열 ${grid.cols}열 ${grid.rows}행`}
        onClick={() => toggle("array")}
      >
        <span>배열</span>
        <b>{grid.cols} × {grid.rows}</b>
        <ChevronIcon size={12} />
      </TextButton>
      {open === "array" && (
        <ArrayPicker
          shape={grid}
          maxCols={MAX_TAPE_COLS}
          maxRows={MAX_TAPE_ROWS}
          note={noteFor}
          testId="tape-array"
          anchor={arrayRef}
          onPick={(cols, rows) => {
            setOpen(null);
            onResize(cols, rows);
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {hiddenSymbols > 0 && (
        <TextButton data-testid="tape-hidden-btn" onClick={onRevealHidden}>
          가려진 {hiddenSymbols}종목
        </TextButton>
      )}
      {open === "settings" && (
        <SettingsDrop anchor={gearRef} label="표시 설정" testId="tape-settings-popover" onClose={() => setOpen(null)}>
          <DropRow label="호가" name="호가">
            <DropPills>
              {SHOW_FLAGS.map(({ key, label, ariaLabel }) => (
                <PopToggle key={key} label={label} ariaLabel={ariaLabel} checked={show[key]} onChange={(next) => onToggleShow(key, next)} />
              ))}
            </DropPills>
          </DropRow>
          <TradeHighlightField />
        </SettingsDrop>
      )}
    </WindowToolbar>
  );
}
