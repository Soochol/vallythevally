import { ConfirmDialog } from "../ui/ConfirmDialog";

interface SyncResetDialogProps {
  open: boolean;
  busy: boolean;
  error?: string | null;
  onCancel(): void;
  onConfirm(): void;
}

export function SyncResetDialog({ open, busy, error = null, onCancel, onConfirm }: SyncResetDialogProps) {
  if (!open) return null;

  return (
    <ConfirmDialog title="서버 저장을 초기화합니다" confirmLabel="서버 저장 초기화" tone="danger" busy={busy} error={error} onConfirm={onConfirm} onCancel={onCancel}>
      <div className="grid grid-cols-2 gap-2 text-s max-md:grid-cols-1">
        <div className="rounded-m bg-raised p-3">
          <h3 className="mb-1 text-s font-semibold text-success">남는 것</h3>
          <ul className="list-disc pl-4 text-text-2">
            <li>이 기기 금고에 있는 키(있다면)</li>
            <li>계정의 관심종목·레이아웃</li>
          </ul>
        </div>
        <div className="rounded-m bg-raised p-3">
          <h3 className="mb-1 text-s font-semibold text-danger">사라지는 것</h3>
          <ul className="list-disc pl-4 text-text-2">
            <li>서버에 저장된 암호화 키(모든 기기 공통)</li>
            <li>다른 기기에서의 다음 불러오기</li>
          </ul>
        </div>
      </div>
      <p className="text-m text-text-2">
        <strong className="font-semibold text-text">되돌릴 수 없습니다.</strong> 초기화한 뒤 키를 다시 넣고 새 비밀번호로 다시 저장할 수 있습니다.
      </p>
    </ConfirmDialog>
  );
}
