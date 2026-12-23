import { useRef, useState } from "react";
import { WATCH_COLUMN_LABEL, WATCH_EXTRA_COLUMNS, type WatchExtraColumn, watchExtraColumns } from "../../lib/watchlist";
import { useUiStore } from "../../stores/ui";
import { useWatchMicroState } from "../../stores/watchMicro";
import { SlidersIcon } from "../../ui/icons";
import { NarrowHiddenTag } from "../list/NarrowHidden";
import { PopoverFrame, PopToggle } from "../overlay/PopoverFrame";
import { Popover } from "../../ui/Popover";

export function WatchColumnPicker({ hidden }: { hidden: readonly WatchExtraColumn[] }) {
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
        <span>열</span>
      </button>
      {open && (
        <Popover
          anchor={trigger}
          placement="bottom"
          role="dialog"
          aria-label="관심종목 열 설정"
          solid
          settings
          onClose={() => setOpen(false)}
        >
          <PopoverFrame
            head={{ title: "표시 열 설정" }}
            footer={hasMicro && microState === "disabled" ? (
              <p className="ui-pop-sub text-text-3">
                공용 시세 자료를 받지 못하면 프로그램·고래 열은 —로 표시됩니다.
              </p>
            ) : undefined}
          >
            <ul className="pop-toggles" aria-label="표시할 열 목록">
              {WATCH_EXTRA_COLUMNS.map((column) => {
                const checked = columns.includes(column);
                const isHidden = hidden.includes(column);
                return (
                  <li key={column} className={isHidden ? "col-span-2" : undefined}>
                    <PopToggle
                      label={WATCH_COLUMN_LABEL[column]}
                      meta={isHidden ? <NarrowHiddenTag /> : undefined}
                      checked={checked}
                      onChange={() => ui.toggleWatchColumn(column)}
                    />
                  </li>
                );
              })}
            </ul>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}
