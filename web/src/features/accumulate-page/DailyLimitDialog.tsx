import { useId, useState } from "react";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";

interface DailyLimitDialogProps {
  currentLimitWon: number;
  busy: boolean;
  error: string | null;
  onSave(limitWon: number): void;
  onClose(): void;
}

export function DailyLimitDialog({
  currentLimitWon,
  busy,
  error,
  onSave,
  onClose,
}: DailyLimitDialogProps) {
  const titleId = useId();
  const inputId = useId();
  const [valueText, setValueText] = useState(() => String(currentLimitWon));
  const [localError, setLocalError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Number(valueText.trim());
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) {
      setLocalError("일일 한도는 0원 이상 정수여야 합니다");
      return;
    }
    setLocalError(null);
    onSave(parsed);
  };

  const shownError = localError ?? error;

  return (
    <DialogFrame
      solid
      size="compact"
      labelledBy={titleId}
      width="w-[min(460px,calc(100vw-24px))]"
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <div className="ui-dialog-head">
          <h2 id={titleId} className="min-w-0 flex-1 truncate">일일 최대 매수 한도</h2>
          <button type="button" className="icon-btn flex-none" aria-label="닫기" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="acc-dlg-body">
          <div className="acc-field">
            <label htmlFor={inputId} className="acc-field-label">하루 한도</label>
            <div className="acc-field-control">
              <input
                id={inputId}
                type="number"
                min={0}
                step={10000}
                value={valueText}
                onChange={(e) => setValueText(e.target.value)}
                className="acc-input acc-input-num acc-num"
              />
              <span className="text-s text-text-2">원</span>
            </div>
            <span className="acc-field-hint">
              모든 규칙의 그날 실주문 매수 금액 합계가 이 값을 넘으면 넘는 규칙부터 스킵합니다
            </span>
          </div>
          {shownError !== null && (
            <p role="alert" className="acc-error">{shownError}</p>
          )}
        </div>
        <div className="ui-dialog-foot">
          <span className="acc-foot-spacer" />
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            취소
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            저장
          </button>
        </div>
      </form>
    </DialogFrame>
  );
}
