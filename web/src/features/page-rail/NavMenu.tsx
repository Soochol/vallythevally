import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { rovingTarget } from "../ui/roving";

const HOVER_CLOSE_MS = 160;
const ITEM_SELECTOR = '[role="menuitem"]:not(:disabled)';

function moveMenuFocus(root: HTMLElement | null, key: string): boolean {
  if (root === null) return false;
  const items = [...root.querySelectorAll<HTMLElement>(ITEM_SELECTOR)];
  const current = items.findIndex((item) => item === document.activeElement);
  const next = rovingTarget(items.map(() => false), current, key);
  if (next === null) return false;
  items[next]?.focus({ preventScroll: true });
  return true;
}

type OpenedBy = "hover" | "press";

interface NavMenuProps {
  readonly label: string;
  readonly current?: boolean;
  readonly mark?: ReactNode;
  readonly children: (close: () => void) => ReactNode;
}

export function NavMenu({ label, current = false, mark, children }: NavMenuProps) {
  const [openedBy, setOpenedBy] = useState<OpenedBy | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  const close = () => {
    clearTimeout(closeTimer.current);
    setOpenedBy(null);
  };
  const openOnHover = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    clearTimeout(closeTimer.current);
    setOpenedBy((current) => current ?? "hover");
  };
  const closeOnLeave = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" || openedBy !== "hover") return;
    closeTimer.current = setTimeout(close, HOVER_CLOSE_MS);
  };
  const press = () => {
    if (openedBy === "press") {
      close();
      return;
    }
    clearTimeout(closeTimer.current);
    setOpenedBy("press");
  };
  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      close();
      return;
    }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && moveMenuFocus(panel.current, event.key)) event.preventDefault();
  };

  return (
    <div className="site-nav-menu" onPointerEnter={openOnHover} onPointerLeave={closeOnLeave}>
      <button ref={trigger} type="button" className="site-nav-item" data-current={current ? "" : undefined} aria-haspopup="menu" aria-expanded={openedBy !== null} onClick={press}>
        {label}
        {mark}
        <ChevronIcon size={12} />
      </button>
      {openedBy !== null && (
        <Popover
          key={openedBy}
          panelRef={panel}
          anchor={trigger}
          focusTarget={trigger}
          focus={openedBy === "press"}
          restoreFocus={openedBy === "press"}
          blockChartKeys={openedBy === "press"}
          role="menu"
          aria-label={label}
          className="site-nav-pop"
          onKeyDown={onMenuKeyDown}
          onClose={close}
        >
          <PopoverFrame>{children(close)}</PopoverFrame>
        </Popover>
      )}
    </div>
  );
}
