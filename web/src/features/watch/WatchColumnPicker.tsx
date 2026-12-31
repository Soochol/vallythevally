import { useRef, useState } from "react";
import { WATCH_COLUMN_LABEL, WATCH_EXTRA_COLUMNS, toggledWatchColumns, type WatchExtraColumn, watchExtraColumns } from "../../lib/watchlist";
import { endSettingPeek, peekSetting } from "../../stores/settingsPeek";
import { useUiStore } from "../../stores/ui";
import { useWatchMicroState } from "../../stores/watchMicro";
import { SlidersIcon } from "../../ui/icons";
import { NarrowHiddenTag } from "../list/NarrowHidden";
import { PopToggle } from "../overlay/PopoverFrame";
import { DropPills, DropRow, SettingsDrop } from "../overlay/SettingsDrop";

export function WatchColumnPicker({ hidden, wordless = false }: { readonly hidden: readonly WatchExtraColumn[]; readonly wordless?: boolean }) {
  const columns = useUiStore((s) => s.prefs.watchColumns);
  const microState = useWatchMicroState();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  const ui = useUiStore.getState();
  const hasMicro = watchExtraColumns(columns).length > 0;

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`btn-ghost btn-sm h-[var(--ctl-s)] flex-none gap-1 rounded-m text-[length:var(--ctrl-fs-s)] phone:h-11 phone:min-w-11 phone:px-2 ${
          open || hasMicro
            ? "bg-accent-soft text-text"
            : ""
        }`}
        title="관심종목 표시 열 설정"
        aria-label="관심종목 열 설정"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <SlidersIcon size={14} />
        {!wordless && <span>열</span>}
      </button>
      {open && (
        <SettingsDrop anchor={trigger} label="관심종목 열 설정" size="narrow" nearOpener onClose={() => setOpen(false)}>
          <DropRow
            label="열"
            name="표시할 열 목록"
            note={hasMicro && microState === "disabled" && <p className="drop-note">공용 시세 자료를 받지 못하면 프로그램·고래 열은 —로 표시됩니다.</p>}
          >
            <DropPills>
              {WATCH_EXTRA_COLUMNS.map((column) => (
                <PopToggle
                  key={column}
                  label={WATCH_COLUMN_LABEL[column]}
                  meta={hidden.includes(column) ? <NarrowHiddenTag /> : undefined}
                  checked={columns.includes(column)}
                  onPeek={(checked) => (checked === null ? endSettingPeek() : peekSetting("watchColumns", (saved) => toggledWatchColumns(saved, column)))}
                  onChange={() => ui.toggleWatchColumn(column)}
                />
              ))}
            </DropPills>
          </DropRow>
        </SettingsDrop>
      )}
    </>
  );
}
