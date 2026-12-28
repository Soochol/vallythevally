import { useEffect, useRef, useState } from "react";
import { beginSettingsTransaction, flushSettledSettingsTransactions, type SettingsTransaction } from "../../chart/settingsHistory";
import type { HexColor, PaletteColorToken } from "../../lib/colors";
import { ColorDialog } from "./ColorPicker";

export function CustomColorButton<T extends string>({ label, value, hex, paletteToken, width, swatch, capture, onChange }: {
  readonly label: string;
  readonly value: HexColor | PaletteColorToken | T;
  readonly hex: HexColor;
  readonly paletteToken: PaletteColorToken | null;
  readonly width: number;
  readonly swatch: string | null;
  readonly capture?: () => () => void;
  onChange(color: HexColor | PaletteColorToken | T): void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<(() => void) | null>(null);
  const restore = useRef<(() => void) | null>(null);
  const transaction = useRef<SettingsTransaction | null>(null);
  const ending = useRef<"commit" | "cancel" | null>(null);

  const settle = (flushNow: boolean) => {
    const held = transaction.current;
    if (held === null) return;
    transaction.current = null;
    const mode = ending.current ?? "commit";
    ending.current = null;
    held.settle(mode);
    if (flushNow) held.flush();
  };

  useEffect(() => {
    if (!open) settle(false);
  }, [open]);

  useEffect(() => () => settle(true), []);

  const toggle = () => {
    if (open) {
      confirmRef.current?.();
      return;
    }
    if (capture) restore.current = capture();
    else {
      flushSettledSettingsTransactions();
      restore.current = () => onChange(value);
      ending.current = null;
      transaction.current = beginSettingsTransaction();
    }
    setOpen(true);
  };

  return (
    <>
      <button ref={trigger} type="button" className="win-text-btn line-look-custom" aria-haspopup="dialog" aria-expanded={open} onClick={toggle}>
        {swatch && <i aria-hidden="true" style={{ background: swatch }} />}
        다른 색 고르기
      </button>
      {open && (
        <ColorDialog
          label={label}
          initial={hex}
          selectedToken={paletteToken}
          width={width}
          trigger={trigger}
          confirmRef={confirmRef}
          startCustom
          onChoosePalette={onChange}
          onChange={onChange}
          onConfirm={() => { ending.current = "commit"; }}
          onRevert={() => {
            ending.current = "cancel";
            restore.current?.();
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
