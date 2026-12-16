import { create } from "zustand";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
interface Request { text: string; detail: readonly string[]; action: string; danger: boolean; complete(confirmed: boolean): void }
interface ConfirmOptions { action?: string; danger?: boolean; detail?: readonly string[] }
const useConfirmation = create<{ request: Request | null }>(() => ({ request: null }));
export function confirmAction(text: string, { action = "확인", danger = false, detail = [] }: ConfirmOptions = {}): Promise<boolean> {
  useConfirmation.getState().request?.complete(false);
  return new Promise((resolve) => useConfirmation.setState({ request: { text, detail, action, danger, complete: resolve } }));
}
export function ConfirmHost() {
  const request = useConfirmation((s) => s.request);
  if (!request) return null;
  const close = (confirmed: boolean) => { useConfirmation.setState({ request: null }); request.complete(confirmed); };
  return <ConfirmDialog title={request.text} confirmLabel={request.action} tone={request.danger ? "danger" : "primary"} onConfirm={() => close(true)} onCancel={() => close(false)}>
    {request.detail.length > 0 && <ul className="ui-confirm-detail">{request.detail.map((line, index) => <li key={index}>{line}</li>)}</ul>}
  </ConfirmDialog>;
}
