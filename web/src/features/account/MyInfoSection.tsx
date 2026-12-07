import { type FormEvent, type KeyboardEvent, useId, useRef, useState } from "react";
import type { AccountProvider } from "../../api/generated/AccountProvider";
import { MAX_DISPLAY_NAME } from "../../persist/profile";
import type { SessionProfile } from "../../public-mode/session";
import { useUiStore } from "../../stores/ui";
import { useLayerEscape } from "../overlay/Popover";
import { NO_NICKNAME_TEXT, nicknameDraftToSave, nicknameView } from "./nicknameView";
import { PROVIDER_NAME } from "./provider";
import { useReturnFocus } from "./useReturnFocus";

export { NO_NICKNAME_TEXT };

const ACTION_TOUCH = "phone:h-auto phone:min-h-[var(--touch-min)] phone:min-w-[var(--touch-min)]";

interface Props {
  provider: AccountProvider;
  profile: SessionProfile | null;
}

export function MyInfoSection({ provider, profile }: Props) {
  const customName = useUiStore((s) => s.prefs.profile.displayName);
  const setDisplayName = useUiStore((s) => s.setDisplayName);
  const view = nicknameView({ provider, customName, providerNickname: profile?.nickname ?? null });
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

  return (
    <section aria-label="내 정보" className="sys-card rounded-m border border-line bg-surface">
      <h3 className="text-m font-semibold">내 정보</h3>
      <dl className="text-m grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 gap-y-3 max-md:grid-cols-1 max-md:gap-y-1">
        <dt className="text-text-2">닉네임</dt>
        <dd className="min-w-0 max-md:mb-2">
          {editing ? (
            <form noValidate className="flex flex-col gap-2" onSubmit={save} onKeyDown={onFormKeyDown}>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={inputRef}
                  type="text"
                  aria-label="닉네임"
                  aria-describedby={tooLong ? `${hintId} ${errorId}` : hintId}
                  aria-invalid={tooLong ? true : undefined}
                  className="ui-field min-w-0 flex-1 phone:min-h-[var(--touch-min)]"
                  value={draft}
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setDraft(event.target.value)}
                />
                <button type="submit" className={`btn-primary btn-sm ${ACTION_TOUCH}`}>저장</button>
                <button type="button" className={`btn btn-sm ${ACTION_TOUCH}`} onClick={cancelEdit}>취소</button>
              </div>
              <p id={hintId} className="text-s text-text-2">최대 {MAX_DISPLAY_NAME}자 · 비우고 저장하면 직접 정한 이름이 지워집니다</p>
              {tooLong && (
                <p id={errorId} role="alert" className="text-s text-danger">
                  직접 정하는 닉네임은 최대 {tooLong.max}자까지입니다 (현재 {tooLong.length}자)
                </p>
              )}
            </form>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className={view.kind === "empty" ? "text-text-2 break-words" : "min-w-0 break-words"}>{view.display}</span>
                <button ref={editButton} type="button" className={`btn-ghost btn-sm ${ACTION_TOUCH}`} onClick={startEdit}>{view.actionLabel}</button>
              </div>
              {view.kind === "custom_over_provider" && (
                <div className="text-s mt-1 flex flex-wrap items-center gap-2 text-text-2">
                  <span className="min-w-0 break-words">{view.providerNote.text}</span>
                  <button type="button" className={`btn-ghost btn-sm ${ACTION_TOUCH}`} onClick={revert}>{view.providerNote.revertLabel}</button>
                </div>
              )}
            </>
          )}
        </dd>
        {profile !== null && profile.email !== null && (
          <>
            <dt className="text-text-2">이메일</dt>
            <dd className="min-w-0 break-all max-md:mb-2">{profile.email}</dd>
          </>
        )}
        <dt className="text-text-2">로그인 제공자</dt>
        <dd className="max-md:mb-2">{PROVIDER_NAME[provider]}</dd>
      </dl>
    </section>
  );
}
