import type { ReactNode } from "react";
import { CloseIcon } from "../../ui/icons";
import "./codeHead.css";

export interface CodeHeadProps {
  readonly name: ReactNode;
  readonly about?: ReactNode;
  readonly status: ReactNode;
  readonly inline: boolean;
  readonly actions: ReactNode;
  onClose(): void;
}

export function CodeHead({ name, about, status, inline, actions, onClose }: CodeHeadProps) {
  return (
    <header className="ci-head">
      <div className="ci-head-line">
        <div className="ci-name">{name}</div>
        {about}
        <div className="ci-status" data-inline={inline ? "" : undefined}>{status}</div>
        <span className="ci-head-actions" data-icon-tooltips="">
          {actions}
          <button type="button" className="icon-btn" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}><CloseIcon size={14} /></button>
        </span>
      </div>
    </header>
  );
}
