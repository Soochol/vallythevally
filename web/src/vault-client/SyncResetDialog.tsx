import { useEffect, useId, useRef } from "react";

interface SyncResetDialogProps {
  open: boolean;
  busy: boolean;
  onCancel(): void;
  onConfirm(): void;
}

export function SyncResetDialog({ open, busy, onCancel, onConfirm }: SyncResetDialogProps) {
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    cancelRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-[var(--z-modal)] grid place-items-center bg-[var(--scrim-nested)] p-4"
    >
      <div className="flex w-full max-w-[460px] flex-col gap-4 rounded-l border border-line bg-surface p-5 shadow-[var(--shadow-s)]">
        <h2 id={titleId} className="text-l font-semibold text-text">동기화 금고를 초기화합니다</h2>
        <div className="grid grid-cols-2 gap-2 text-s max-md:grid-cols-1">
          <div className="rounded-m border border-line bg-raised p-3">
            <h3 className="mb-1 text-s font-semibold text-success">남는 것</h3>
            <ul className="list-disc pl-4 text-text-2">
              <li>이 기기 금고에 있는 키(있다면)</li>
              <li>계정의 관심종목·레이아웃</li>
            </ul>
          </div>
          <div className="rounded-m border border-line bg-raised p-3">
            <h3 className="mb-1 text-s font-semibold text-danger">사라지는 것</h3>
            <ul className="list-disc pl-4 text-text-2">
              <li>서버의 동기화 묶음(모든 기기 공통)</li>
              <li>다른 기기의 다음 되살리기</li>
            </ul>
          </div>
        </div>
        <p className="text-m text-text-2">
          <strong className="font-semibold text-text">되돌릴 수 없습니다.</strong> 초기화한 뒤 키를 다시 넣고 새 비밀번호로 동기화를 켤 수 있습니다.
        </p>
        <div className="flex items-center gap-2 border-t border-line pt-4">
          <button ref={cancelRef} type="button" className="btn" disabled={busy} onClick={onCancel}>
            취소
          </button>
          <span className="flex-1" />
          <button type="button" className="btn-danger" disabled={busy} onClick={onConfirm}>
            동기화 금고 초기화
          </button>
        </div>
      </div>
    </div>
  );
}
