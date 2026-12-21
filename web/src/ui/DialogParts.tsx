import { Popover } from "./Popover";
import { type CSSProperties, type ReactNode, type Ref, useCallback, useRef, useState } from "react";
import { useSheetDrag } from "./useSheetDrag";

const FOCUSABLE = "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex='0']";

function onDialogKeyDown(e: React.KeyboardEvent<HTMLElement>, close: (reason?: "escape" | "outside") => void) {
  if (e.nativeEvent.isComposing || e.keyCode === 229) {
    if (e.key === "Enter") e.preventDefault();
    return;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    close("escape");
  } else if (e.key === "Tab") {
    trapTab(e);
  }
}

export function trapTab(e: React.KeyboardEvent<HTMLElement>) {
  if (e.key !== "Tab") return;
  const root = e.currentTarget;
  const nodes = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => {
    if (n.tabIndex < 0 || n.closest("[hidden], [inert]") !== null) return false;
    const style = getComputedStyle(n);
    return style.display !== "none" && style.visibility !== "hidden";
  });
  if (nodes.length === 0) {
    e.preventDefault();
    root.focus();
    return;
  }
  const first = nodes[0]!;
  const last = nodes.at(-1)!;
  const active = document.activeElement;
  if (e.shiftKey) {
    if (active === first || active === root || !root.contains(active)) {
      e.preventDefault();
      last.focus();
    }
  } else if (active === last || !root.contains(active)) {
    e.preventDefault();
    first.focus();
  }
}

interface FrameProps {
  labelledBy: string;
  role?: "dialog" | "alertdialog";
  width: string;
  onClose(reason?: "escape" | "outside"): void;
  panelRef?: Ref<HTMLDivElement>;
  panelStyle?: CSSProperties;
  panelClassName?: string;
  variant?: "command" | "drawer";
  size?: "default" | "compact";
  solid?: boolean;
  scrim?: boolean;
  placement?: "center" | "top-end";
  children: ReactNode;
}

const OPEN_FRAME = ".ui-dialog-backdrop:not([data-command-frame]), .phone-menu-scrim";

export function DialogFrame({ labelledBy, role = "dialog", width, onClose, panelRef, panelStyle, panelClassName, children, variant, size = "default", solid, scrim = true, placement = "center" }: FrameProps) {
  const [nested] = useState(() => typeof document !== "undefined" && document.querySelector(OPEN_FRAME) !== null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const bindPanelRef = useCallback(
    (node: HTMLDivElement | null) => {
      innerRef.current = node;
      if (typeof panelRef === "function") panelRef(node);
      else if (panelRef && typeof panelRef === "object") (panelRef as { current: HTMLDivElement | null }).current = node;
    },
    [panelRef],
  );
  const sheetEnabled = variant !== "drawer";
  const onPointerDown = useSheetDrag(innerRef, sheetEnabled, onClose);
  const sheetClass =
    variant === "drawer"
      ? ""
      : variant === "command"
        ? " phone:h-auto phone:max-h-full phone:w-screen phone:rounded-b-none phone:pb-[max(0px,calc(var(--safe-bottom)-var(--kb-inset)))] phone:pl-[var(--safe-left)] phone:pr-[var(--safe-right)]"
        : " phone:max-h-[min(calc(85dvh+var(--kb-inset)),calc(100dvh-var(--safe-top)-var(--size-8)))] phone:w-screen phone:rounded-b-none phone:pb-[max(var(--safe-bottom),var(--kb-inset))] phone:pl-[var(--safe-left)] phone:pr-[var(--safe-right)]";

  return (
    <Popover backdrop data-command-frame={variant === "command" ? "" : undefined} data-drawer={variant === "drawer" ? "" : undefined} data-nested={nested ? "" : undefined} data-no-scrim={scrim ? undefined : ""} data-placement={placement === "center" ? undefined : placement} onClose={onClose}
      className={`ui-dialog-backdrop fixed inset-0 flex justify-center${scrim ? " bg-[var(--scrim)]" : ""}`}
    >
      <div
        ref={bindPanelRef}
        style={panelStyle}
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy}
        data-drawer={variant === "drawer" ? "" : undefined}
        data-size={size === "compact" ? "compact" : undefined}
        data-solid={solid ? "" : undefined}
        tabIndex={-1}
        onKeyDown={(e) => onDialogKeyDown(e, onClose)}
        onPointerDown={onPointerDown}
        className={
          `ui-dialog flex ${width} flex-col overflow-hidden rounded-l outline-none` +
          sheetClass +
          (panelClassName ? ` ${panelClassName}` : "")
        }
      >
        {sheetEnabled && (
          <div data-sheet-handle="" aria-hidden="true" className="ui-sheet-handle">
            <span />
          </div>
        )}
        {children}
      </div>
    </Popover>
  );
}

export function Row({ label, labelFor, children }: { label: string; labelFor?: string; children: ReactNode }) {
  const caption = "ui-dialog-row-caption max-sm:leading-snug @max-[300px]:leading-snug";
  return (
    <div className="ui-dialog-row max-sm:grid-cols-1 max-sm:gap-1 @max-[300px]:grid-cols-1 @max-[300px]:gap-1">
      {labelFor ? (
        <label htmlFor={labelFor} className={caption}>
          {label}
        </label>
      ) : (
        <span className={caption}>{label}</span>
      )}
      <div className="flex min-w-0 flex-col gap-1">{children}</div>
    </div>
  );
}

export function Errors({ id, messages }: { id: string; messages: readonly string[] }) {
  if (messages.length === 0) return null;
  return (
    <p id={id} role="alert" className="text-s text-danger">
      {messages.join(" ")}
    </p>
  );
}
