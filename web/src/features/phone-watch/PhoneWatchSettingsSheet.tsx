import { useEffect, useId, useRef } from "react";
import { WATCH_COLUMN_LABEL, WATCH_COLUMNS } from "../../lib/watchlist";
import { useWatchlistSymbolCap } from "../../stores/keyPresence";
import { useUiStore } from "../../stores/ui";
import { usePhoneShellStore } from "../phone-shell";
import {
  PHONE_DENSITY_LABELS,
  type PhoneDensity,
  Segmented,
  type SegmentedOption,
} from "../phone-ui";
import { Switch } from "../ui/Switch";

const DENSITY_OPTIONS: readonly SegmentedOption<PhoneDensity>[] = [
  { value: "compact", label: PHONE_DENSITY_LABELS.compact },
  { value: "normal", label: PHONE_DENSITY_LABELS.normal },
  { value: "spacious", label: PHONE_DENSITY_LABELS.spacious },
];

export interface PhoneWatchSettingsSheetProps {
  readonly open: boolean;
  readonly totalSymbolCount: number;
  readonly onClose: (restoreFocus: boolean) => void;
}

function PhoneWatchSettingsSheetDialog({
  totalSymbolCount,
  onClose,
}: Omit<PhoneWatchSettingsSheetProps, "open">) {
  const density = usePhoneShellStore((s) => s.density);
  const columns = useUiStore((s) => s.prefs.watchColumns);
  const cap = useWatchlistSymbolCap();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const densityGroupId = useId();
  const columnsGroupId = useId();

  useEffect(() => {
    closeBtnRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  return (
    <>
      <div
        className="phone-menu-scrim"
        aria-hidden="true"
        onClick={() => onClose(true)}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="보기 설정"
        data-testid="phone-watch-settings-sheet"
        className="phone-menu-sheet"
      >
        <button
          ref={closeBtnRef}
          type="button"
          className="phone-menu-handle-btn"
          aria-label="보기 설정 닫기"
          onClick={() => onClose(true)}
        >
          <span className="phone-menu-handle-pill" aria-hidden="true" />
        </button>

        <div className="phone-menu-body phone-watch-sheet-body">
          <section className="phone-watch-sheet-group" aria-labelledby={densityGroupId}>
            <div id={densityGroupId} className="phone-menu-group-label">
              줄 높이
            </div>
            <Segmented
              label="줄 높이"
              mode="radio"
              variant="plain"
              layout="grid"
              options={DENSITY_OPTIONS}
              value={density}
              onChange={(next) => usePhoneShellStore.getState().setDensity(next)}
              className="phone-watch-sheet-seg"
            />
          </section>

          <section className="phone-watch-sheet-group" aria-labelledby={columnsGroupId}>
            <div id={columnsGroupId} className="phone-menu-group-label">
              표에 보일 열
            </div>
            <div className="phone-watch-sheet-switches">
              {WATCH_COLUMNS.map((col) => (
                <Switch
                  key={col}
                  checked={columns.includes(col)}
                  onChange={() => useUiStore.getState().toggleWatchColumn(col)}
                  label={WATCH_COLUMN_LABEL[col]}
                  className="phone-watch-sheet-switch"
                />
              ))}
            </div>
          </section>

          {cap !== null && (
            <div
              data-testid="phone-watchlist-cap"
              data-over={totalSymbolCount >= cap ? "true" : undefined}
              className="phone-watch-sheet-cap num"
            >
              {totalSymbolCount} / {cap}종목
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export function PhoneWatchSettingsSheet({ open, ...rest }: PhoneWatchSettingsSheetProps) {
  if (!open) return null;
  return <PhoneWatchSettingsSheetDialog {...rest} />;
}
