import type { AccountProvider } from "../../api/accountTypes";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { Field } from "../ui/Field";
import { DELETE_PHRASE } from "./accountMenu";
import { NAVER_UNLINK_NOTE } from "./LegalLinksSection";

export const DELETE_TITLE = "계정을 삭제할까요?";
export const DELETE_LABEL = "계정 삭제";
export const DELETE_WARNING = "계정 서버에 있는 이 계정과 올려 둔 셋업을 지웁니다.";
export const DELETE_IRREVERSIBLE = "되돌릴 수 없습니다.";

interface Props {
  readonly provider: AccountProvider;
  readonly phrase: string;
  readonly busy: boolean;
  readonly error: string | null;
  onPhraseChange(phrase: string): void;
  onConfirm(): void;
  onCancel(): void;
}

export function DeleteAccountConfirm({ provider, phrase, busy, error, onPhraseChange, onConfirm, onCancel }: Props) {
  return (
    <ConfirmDialog
      title={DELETE_TITLE}
      confirmLabel={DELETE_LABEL}
      tone="danger"
      busy={busy}
      error={error}
      confirmDisabled={phrase.trim() !== DELETE_PHRASE}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p>{DELETE_WARNING} <strong className="text-text">{DELETE_IRREVERSIBLE}</strong></p>
      {provider === "naver" && <p className="text-s">{NAVER_UNLINK_NOTE}</p>}
      <Field label={`확인하려면 “${DELETE_PHRASE}”을 입력하세요`} autoFocus value={phrase} autoComplete="off" spellCheck={false} disabled={busy} onChange={(e) => onPhraseChange(e.target.value)} />
    </ConfirmDialog>
  );
}
