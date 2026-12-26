import { type FormEvent, type KeyboardEvent, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AccountProvider } from "../../api/accountTypes";
import type { SessionProfile } from "../../session/session";
import { AccountAvatar } from "../account-menu/AccountAvatar";
import { avatarMark } from "../account-menu/avatarMark";
import { useAccountStore } from "../../stores/account";
import { useLayerEscape } from "../../ui/Popover";
import { formatSignedInAt } from "./accountMenu";
import { NO_NICKNAME_TEXT, nicknameView } from "./nicknameView";
import { PROVIDER_NAME } from "./provider";
import { checkNickname, COMMUNITY_NICKNAME_MAX, nicknameSaveFailure, saveNickname } from "./saveNickname";
import { useReturnFocus } from "./useReturnFocus";
import { toward } from "../../lib/josa";

export { NO_NICKNAME_TEXT };

interface Props {
  provider: AccountProvider;
  profile: SessionProfile | null;
  signedInAt?: number;
}

export function MyInfoSection({ provider, profile, signedInAt }: Props) {
  const queryClient = useQueryClient();
  const chosenNickname = profile?.chosenNickname ?? null;
  const view = nicknameView(chosenNickname);
  const status = useAccountStore((s) => s.status);
  const mark = avatarMark(status, chosenNickname ?? profile?.nickname ?? null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const ids = useId();
  const hintId = `${ids}-hint`;
  const errorId = `${ids}-error`;
  const editButton = useReturnFocus<HTMLButtonElement>(editing);

  const cancelEdit = () => {
    setEditing(false);
  };

  useLayerEscape(editing, cancelEdit);

  const startEdit = () => {
    setDraft(view.initialDraft);
    setError(null);
    setEditing(true);
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const checked = checkNickname(draft);
    if (checked.kind === "refused") {
      setError(checked.message);
      inputRef.current?.focus();
      return;
    }
    if (checked.name === chosenNickname) {
      setEditing(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await saveNickname(checked.name, queryClient);
      setEditing(false);
    } catch (err) {
      setError(nicknameSaveFailure(err));
    } finally {
      setBusy(false);
    }
  };

  const onFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === "Enter") event.preventDefault();
    }
  };

  const signInLine = signedInAt === undefined ? `${toward(PROVIDER_NAME[provider])} 로그인` : `${toward(PROVIDER_NAME[provider])} 로그인, ${formatSignedInAt(signedInAt)}`;

  return (
    <section aria-label="내 정보" className="acct-who">
      {mark !== null && <AccountAvatar mark={mark} size={40} />}
      {editing ? (
        <form noValidate className="acct-who-form" onSubmit={(event) => void save(event)} onKeyDown={onFormKeyDown}>
          <div className="acct-who-edit">
            <input
              ref={inputRef}
              type="text"
              aria-label="닉네임"
              aria-describedby={error !== null ? `${hintId} ${errorId}` : hintId}
              aria-invalid={error !== null ? true : undefined}
              className="ui-field"
              value={draft}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setDraft(event.target.value);
                setError(null);
              }}
            />
            <button type="submit" className="btn-primary" disabled={busy}>저장</button>
            <button type="button" className="btn" onClick={cancelEdit}>취소</button>
          </div>
          <p id={hintId} className="acct-who-sub">최대 {COMMUNITY_NICKNAME_MAX}자 · 글과 댓글, 채팅에 표시됩니다</p>
          {error !== null && (
            <p id={errorId} role="alert" className="acct-who-error">{error}</p>
          )}
        </form>
      ) : (
        <>
          <div className="acct-who-text">
            <b>{view.display}</b>
            <small>{signInLine}</small>
            {profile?.email != null && <small className="acct-who-email">{profile.email}</small>}
          </div>
          <button ref={editButton} type="button" className="btn" onClick={startEdit}>
            닉네임 {view.actionLabel}
          </button>
        </>
      )}
    </section>
  );
}
