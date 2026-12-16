import { type ReactNode, useId } from "react";
import { DialogFrame } from "./DialogParts";

interface ConfirmDialogProps {
  readonly title: string;
  readonly children?: ReactNode;
  readonly confirmLabel: string;
  readonly tone: "danger" | "primary";
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly confirmDisabled?: boolean;
  onConfirm(): void;
  onCancel(): void;
}

export const CONFIRM_CANCEL_LABEL = "취소";

const noop = () => undefined;

export function ConfirmDialog({ title, children, confirmLabel, tone, busy = false, error = null, confirmDisabled = false, onConfirm, onCancel }: ConfirmDialogProps) {
  const titleId = useId();
  return (
    <DialogFrame role="alertdialog" labelledBy={titleId} width="w-[min(420px,calc(100vw-32px))]" size="compact" onClose={busy ? noop : onCancel}>
      <div className="ui-confirm">
        <h2 id={titleId} className="ui-confirm-title">{title}</h2>
        {children !== undefined && <div className="ui-confirm-body">{children}</div>}
        {error !== null && <p role="alert" className="text-s text-danger">{error}</p>}
        <div className="ui-confirm-actions">
          <button autoFocus type="button" className="btn" disabled={busy} onClick={onCancel}>{CONFIRM_CANCEL_LABEL}</button>
          <button type="button" className={tone === "danger" ? "btn-danger" : "btn-primary"} disabled={busy || confirmDisabled} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </DialogFrame>
  );
}
