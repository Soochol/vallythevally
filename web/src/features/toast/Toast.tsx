import { Popover } from "../../ui/Popover";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSelectionStore, visibleToasts, type ToastAction, type ToastEntry, type ToastTone, type ToastUndo } from "../../stores/selection";
import { CheckCircleIcon, CloseIcon, InfoIcon, WarningIcon } from "../../ui/icons";
import { Kbd } from "../ui/Kbd";

const TOAST_MS = 6000;
const LEAVE_MS = 140;
const KEEP_OPEN = () => undefined;

const TONE_ICON: Record<ToastTone, () => React.ReactNode> = {
  info: () => <InfoIcon />,
  success: () => <CheckCircleIcon />,
  warning: () => <WarningIcon />,
  error: () => <WarningIcon />,
};

function raiseToTop(stack: HTMLElement) {
  const focused = document.activeElement;
  const restore = focused instanceof HTMLElement && stack.contains(focused) ? focused : null;
  stack.hidePopover();
  stack.showPopover();
  restore?.focus({ preventScroll: true });
}

export function Toast() {
  const toasts = useSelectionStore((s) => visibleToasts(s));
  const newest = toasts.at(-1)?.id;
  const shownNewest = useRef<number | undefined>(undefined);
  useEffect(() => {
    const previous = shownNewest.current;
    shownNewest.current = newest;
    if (previous === undefined || newest === undefined || previous === newest) return;
    const stack = document.querySelector<HTMLElement>(".ui-toast-stack");
    if (stack?.matches(":popover-open")) raiseToTop(stack);
  }, [newest]);
  if (toasts.length === 0) return null;
  return <Popover dismiss={false} focus={false} blockChartKeys={false} restoreFocus={false} onClose={KEEP_OPEN} data-layer-passthrough="" className="ui-toast-stack">
    {toasts.map((toast) => <ToastItem key={toast.id} toast={toast} />)}
  </Popover>;
}

function ToastItem({ toast }: { toast: ToastEntry }) {
  const clearToast = useSelectionStore((s) => s.clearToast);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [settled, setSettled] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const remainingMs = useRef(TOAST_MS);
  const held = hovered || focused;
  const persistent = toast.tone === "error";
  const leave = useCallback(() => setLeaving(true), []);
  useEffect(() => {
    if (persistent || held || leaving) return;
    const startedAt = Date.now();
    const id = setTimeout(leave, remainingMs.current);
    return () => {
      clearTimeout(id);
      remainingMs.current = Math.max(0, remainingMs.current - (Date.now() - startedAt));
    };
  }, [persistent, held, leaving, leave]);
  useEffect(() => {
    if (!leaving) return;
    const id = setTimeout(() => clearToast(toast.id), LEAVE_MS);
    return () => clearTimeout(id);
  }, [leaving, toast.id, clearToast]);
  return <div className="ui-toast-slot" data-leaving={leaving ? "" : undefined} data-settled={settled ? "" : undefined}>
    <div className="ui-toast-slot-body">
      <div role={persistent ? "alert" : "status"} data-tone={toast.tone} data-held={held ? "" : undefined} className="ui-toast"
        style={persistent ? undefined : { "--toast-ms": `${TOAST_MS}ms` } as React.CSSProperties}
        onAnimationEnd={(event) => { if (event.target === event.currentTarget) setSettled(true); }}
        onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
        <span className="ui-toast-icon">{TONE_ICON[toast.tone]()}</span>
        <span className="ui-toast-text">{toast.text}</span>
        {toast.undo && <UndoButton action={toast.undo} close={leave} />}
        {toast.action && <ActionButton action={toast.action} close={leave} />}
        <button type="button" className="icon-btn ui-toast-close" aria-label="알림 닫기" onClick={leave}><CloseIcon /></button>
        {!persistent && <span className="ui-toast-timer" aria-hidden="true" />}
      </div>
    </div>
  </div>;
}

function UndoButton({ action, close }: { action: ToastUndo; close(): void }) {
  const enabled = useSyncExternalStore(action.subscribe, action.available);
  return <button type="button" className="btn-ghost btn-sm gap-1.5" disabled={!enabled} aria-keyshortcuts={action.shortcut === undefined ? undefined : "Control+Z Meta+Z"} onClick={() => { action.run(); close(); }}>되돌리기{action.shortcut && <Kbd aria-hidden="true">{action.shortcut}</Kbd>}</button>;
}

function ActionButton({ action, close }: { action: ToastAction; close(): void }) {
  return <button type="button" className="btn-ghost btn-sm" onClick={() => { action.run(); close(); }}>{action.label}</button>;
}
