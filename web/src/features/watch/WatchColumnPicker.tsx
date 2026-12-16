import { useRef, useState } from "react";
import { WATCH_COLUMN_LABEL, WATCH_EXTRA_COLUMNS, type WatchExtraColumn, watchExtraColumns } from "../../lib/watchlist";
import { useUiStore } from "../../stores/ui";
import { useWatchMicroState } from "../../stores/watchMicro";
import { CheckIcon, SlidersIcon } from "../../ui/icons";
import { NarrowHiddenTag } from "../list/NarrowHidden";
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
            ? "bg-accent-soft text-accent"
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
          onClose={() => setOpen(false)}
          className="ui-pop-pad w-[248px] phone:w-[min(320px,calc(100vw-16px))]"
        >
          <div className="ui-pop-head">
            <span className="font-[600] text-text">표시 열 설정</span>
          </div>
          <ul className="space-y-0.5" aria-label="표시할 열 목록">
            {WATCH_EXTRA_COLUMNS.map((column) => {
              const checked = columns.includes(column);
              const isHidden = hidden.includes(column);
              return (
                <li
                  key={column}
                  className="ui-pop-row rounded-s hover:bg-[var(--hover)]"
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    className="flex min-h-[var(--ctrl-row)] min-w-0 flex-1 items-center gap-2 text-left phone:min-h-[var(--touch-min)]"
                    onClick={() => ui.toggleWatchColumn(column)}
                  >
                    <span
                      className={`grid size-4 flex-none place-items-center rounded-s border ${
                        checked
                          ? "border-accent bg-accent text-accent-ink"
                          : "border-[var(--line-strong)] bg-transparent text-transparent"
                      }`}
                    >
                      <CheckIcon size={11} />
                    </span>
                    <span className={checked ? "font-[500] text-text" : "text-text-2"}>
                      {WATCH_COLUMN_LABEL[column]}
                    </span>
                    {isHidden && <NarrowHiddenTag />}
                  </button>
                </li>
              );
            })}
          </ul>
          {hasMicro && microState === "disabled" && (
            <p className="ui-pop-sub mt-2 border-t border-[var(--line-subtle)] pt-2 text-text-3">
              수집기가 연결되지 않으면 프로그램·고래 열은 —로 표시됩니다.
            </p>
          )}
        </Popover>
      )}
    </>
  );
}
