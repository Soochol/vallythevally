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
  readonly typing?: boolean;
  onConfirm(): void;
  onCancel(): void;
}

export interface ChoiceDialogOption<T extends string = string> {
  readonly id: T;
  readonly label: string;
  readonly tone?: "default" | "primary" | "danger";
}

interface ChoiceDialogProps<T extends string = string> {
  readonly title: string;
  readonly children?: ReactNode;
  readonly choices: readonly ChoiceDialogOption<T>[];
  readonly cancelId: T;
  onChoose(id: T): void;
}

const CONFIRM_CANCEL_LABEL = "취소";

const choiceClass = (tone: ChoiceDialogOption["tone"]) =>
  tone === "danger" ? "btn-danger" : tone === "primary" ? "btn-primary" : "btn";

export function ConfirmDialog({ title, children, confirmLabel, tone, busy = false, error = null, confirmDisabled = false, typing = false, onConfirm, onCancel }: ConfirmDialogProps) {
  const titleId = useId();
  const close = (reason?: "escape" | "outside") => {
    if (busy || (typing && reason === "outside")) return;
    onCancel();
  };
  return (
    <DialogFrame role="alertdialog" labelledBy={titleId} width="w-[min(420px,calc(100vw-32px))]" size="compact" onClose={close}>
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

export function ChoiceDialog<T extends string>({ title, children, choices, cancelId, onChoose }: ChoiceDialogProps<T>) {
  const titleId = useId();
  return (
    <DialogFrame role="alertdialog" labelledBy={titleId} width="w-[min(420px,calc(100vw-32px))]" size="compact" onClose={() => onChoose(cancelId)}>
      <div className="ui-confirm">
        <h2 id={titleId} className="ui-confirm-title">{title}</h2>
        {children !== undefined && <div className="ui-confirm-body">{children}</div>}
        <div className="ui-confirm-actions">
          {choices.map((choice) => (
            <button
              key={choice.id}
              autoFocus={choice.id === cancelId}
              type="button"
              className={choiceClass(choice.tone)}
              onClick={() => onChoose(choice.id)}
            >
              {choice.label}
            </button>
          ))}
        </div>
      </div>
    </DialogFrame>
  );
}
