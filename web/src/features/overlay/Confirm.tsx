import { create } from "zustand";
import { ChoiceDialog, type ChoiceDialogOption } from "../../ui/ConfirmDialog";

export interface ConfirmChoiceRequest<T extends string> {
  readonly title: string;
  readonly detail?: readonly string[];
  readonly choices: readonly ChoiceDialogOption<T>[];
  readonly cancelId: T;
}

interface PendingChoice {
  readonly title: string;
  readonly detail: readonly string[];
  readonly choices: readonly ChoiceDialogOption<string>[];
  readonly cancelId: string;
  complete(choiceId: string): void;
}

interface ConfirmOptions { action?: string; danger?: boolean; detail?: readonly string[] }

const useConfirmation = create<{ request: PendingChoice | null }>(() => ({ request: null }));

export function confirmChoice<T extends string>(request: ConfirmChoiceRequest<T>): Promise<T> {
  const previous = useConfirmation.getState().request;
  if (previous) previous.complete(previous.cancelId);
  return new Promise<T>((resolve) => {
    useConfirmation.setState({
      request: {
        title: request.title,
        detail: request.detail ?? [],
        choices: request.choices,
        cancelId: request.cancelId,
        complete: (choiceId) => resolve(choiceId as T),
      },
    });
  });
}

export function confirmAction(text: string, { action = "확인", danger = false, detail = [] }: ConfirmOptions = {}): Promise<boolean> {
  return confirmChoice({
    title: text,
    detail,
    choices: [
      { id: "cancel", label: "취소", tone: "default" },
      { id: "confirm", label: action, tone: danger ? "danger" : "primary" },
    ],
    cancelId: "cancel",
  }).then((choice) => choice === "confirm");
}

export function ConfirmHost() {
  const request = useConfirmation((s) => s.request);
  if (!request) return null;
  const close = (choiceId: string) => {
    useConfirmation.setState({ request: null });
    request.complete(choiceId);
  };
  return (
    <ChoiceDialog title={request.title} choices={request.choices} cancelId={request.cancelId} onChoose={close}>
      {request.detail.length > 0 && (
        <ul className="ui-confirm-detail">
          {request.detail.map((line, index) => <li key={index}>{line}</li>)}
        </ul>
      )}
    </ChoiceDialog>
  );
}
