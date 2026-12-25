import { type FormEvent, type KeyboardEvent, useId, useRef, useState } from "react";
import type { AccountProvider } from "../../api/accountTypes";
import { MAX_DISPLAY_NAME } from "../../persist/profile";
import type { SessionProfile } from "../../session/session";
import { useUiStore } from "../../stores/ui";
import { AccountAvatar } from "../account-menu/AccountAvatar";
import { avatarMark } from "../account-menu/avatarMark";
import { useAccountStore } from "../../stores/account";
import { useLayerEscape } from "../../ui/Popover";
import { formatSignedInAt } from "./accountMenu";
import { NO_NICKNAME_TEXT, nicknameDraftToSave, nicknameView } from "./nicknameView";
import { PROVIDER_NAME } from "./provider";
import { useReturnFocus } from "./useReturnFocus";
import { toward } from "../../lib/josa";

export { NO_NICKNAME_TEXT };

interface Props {
  provider: AccountProvider;
  profile: SessionProfile | null;
  signedInAt?: number;
}

export function MyInfoSection({ provider, profile, signedInAt }: Props) {
  const customName = useUiStore((s) => s.prefs.profile.displayName);
  const setDisplayName = useUiStore((s) => s.setDisplayName);
  const view = nicknameView({ provider, customName, providerNickname: profile?.nickname ?? null });
  const status = useAccountStore((s) => s.status);
  const mark = avatarMark(status, view.kind === "empty" ? null : view.display);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const ids = useId();
  const hintId = `${ids}-hint`;
  const errorId = `${ids}-error`;
  const editButton = useReturnFocus<HTMLButtonElement>(editing);

  const cancelEdit = () => {
    setEditing(false);
  };

  useLayerEscape(editing, cancelEdit);

  const decision = editing ? nicknameDraftToSave(view, draft) : null;
  const tooLong = decision?.kind === "too_long" ? decision : null;

  const startEdit = () => {
    setDraft(view.initialDraft);
    setEditing(true);
  };

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = nicknameDraftToSave(view, draft);
    switch (next.kind) {
      case "too_long":
        inputRef.current?.focus();
        return;
      case "save":
        setDisplayName(next.raw);
        setEditing(false);
        return;
      case "noop":
        setEditing(false);
        return;
      default: {
        const _exhaustive: never = next;
        return _exhaustive;
      }
    }
  };

  const revert = () => {
    setDisplayName("");
    editButton.current?.focus();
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
        <form noValidate className="acct-who-form" onSubmit={save} onKeyDown={onFormKeyDown}>
          <div className="acct-who-edit">
            <input
              ref={inputRef}
              type="text"
              aria-label="닉네임"
              aria-describedby={tooLong ? `${hintId} ${errorId}` : hintId}
              aria-invalid={tooLong ? true : undefined}
              className="ui-field"
              value={draft}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button type="submit" className="btn-primary">저장</button>
            <button type="button" className="btn" onClick={cancelEdit}>취소</button>
          </div>
          <p id={hintId} className="acct-who-sub">최대 {MAX_DISPLAY_NAME}자 · 비우고 저장하면 직접 정한 이름이 지워집니다</p>
          {tooLong && (
            <p id={errorId} role="alert" className="acct-who-error">
              직접 정하는 닉네임은 최대 {tooLong.max}자까지입니다 (현재 {tooLong.length}자)
            </p>
          )}
        </form>
      ) : (
        <>
          <div className="acct-who-text">
            <b>{view.display}</b>
            <small>{signInLine}</small>
            {profile?.email != null && <small className="acct-who-email">{profile.email}</small>}
            {view.kind === "custom_over_provider" && (
              <small className="acct-who-note">
                <span>{view.providerNote.text}</span>
                <button type="button" className="btn-ghost btn-sm" onClick={revert}>{view.providerNote.revertLabel}</button>
              </small>
            )}
          </div>
          <button ref={editButton} type="button" className="btn" onClick={startEdit}>
            닉네임 {view.actionLabel}
          </button>
        </>
      )}
    </section>
  );
}
