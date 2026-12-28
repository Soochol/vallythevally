import type { AccountProvider } from "../../api/accountTypes";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { Field } from "../ui/Field";
import { DELETE_PHRASE } from "./accountMenu";
import { NAVER_UNLINK_NOTE } from "./LegalLinksSection";

const DELETE_TITLE = "계정을 삭제할까요?";
const DELETE_LABEL = "계정 삭제";
const DELETE_WARNING = "계정 서버에 있는 이 계정과 올려 둔 셋업을 지웁니다.";
const DELETE_IRREVERSIBLE = "되돌릴 수 없습니다.";
const COMMUNITY_KEEP_NOTE =
  "커뮤니티에 쓴 글·댓글·채팅은 지워지지 않고 ‘탈퇴한 사용자’로 표시됩니다. 지우려면 계정을 삭제하기 전에 직접 지우세요.";

interface Props {
  readonly linkedProviders: readonly AccountProvider[];
  readonly phrase: string;
  readonly busy: boolean;
  readonly error: string | null;
  onPhraseChange(phrase: string): void;
  onConfirm(): void;
  onCancel(): void;
}

export function DeleteAccountConfirm({ linkedProviders, phrase, busy, error, onPhraseChange, onConfirm, onCancel }: Props) {
  return (
    <ConfirmDialog
      title={DELETE_TITLE}
      confirmLabel={DELETE_LABEL}
      tone="danger"
      busy={busy}
      error={error}
      typing={phrase !== ""}
      confirmDisabled={phrase.trim() !== DELETE_PHRASE}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <p>{DELETE_WARNING} <strong className="text-text">{DELETE_IRREVERSIBLE}</strong></p>
      <p className="text-s">{COMMUNITY_KEEP_NOTE}</p>
      {linkedProviders.includes("naver") && <p className="text-s">{NAVER_UNLINK_NOTE}</p>}
      <Field label={`확인하려면 “${DELETE_PHRASE}”을 입력하세요`} autoFocus value={phrase} autoComplete="off" spellCheck={false} disabled={busy} onChange={(e) => onPhraseChange(e.target.value)} />
    </ConfirmDialog>
  );
}
