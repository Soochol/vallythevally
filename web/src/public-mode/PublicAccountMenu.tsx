import { useState } from "react";
import { ApiRequestError } from "../api/http";
import { DELETE_PHRASE, deleteFailureText, formatSignedInAt } from "../features/account/accountMenu";
import { LegalLinksSection, NAVER_UNLINK_NOTE } from "../features/account/LegalLinksSection";
import { MyInfoSection } from "../features/account/MyInfoSection";
import { useReturnFocus } from "../features/account/useReturnFocus";
import { LogoutConfirm } from "../features/account-menu/LogoutConfirm";
import { useCommand } from "../features/system-settings/useCommand";
import { Field } from "../features/ui/Field";
import { useAccountStore } from "../stores/account";
import { deletePublicAccount } from "../session/accountActions";
import { useSessionProfileStore } from "../session/session";
import "../features/system-settings/account-tab.css";

export const DELETE_WARNING = "계정 서버에 있는 이 계정과 올려 둔 셋업을 지웁니다.";

export function PublicAccountMenu() {
  const status = useAccountStore((s) => s.status);
  const profile = useSessionProfileStore();
  const command = useCommand();
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const logoutButton = useReturnFocus<HTMLButtonElement>(loggingOut);
  const deleteButton = useReturnFocus<HTMLButtonElement>(deleting);

  if (status?.state !== "signed_in") return <p className="text-m text-text-2">로그인 상태를 확인하는 중입니다</p>;

  const remove = async () => {
    setDeleteError(null);
    await command.run(async () => {
      try {
        await deletePublicAccount();
      } catch (e) {
        setDeleteError(deleteFailureText(e instanceof ApiRequestError ? e : null));
        throw e;
      }
    });
  };

  return (
    <div className="sys-stack">
      <MyInfoSection provider={status.provider} profile={profile} />
      <dl className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 gap-y-3 text-m max-md:grid-cols-1 max-md:gap-y-1">
        <dt className="text-text-2">로그인 시각</dt>
        <dd className="max-md:mb-2">{formatSignedInAt(status.signedInAt)}</dd>
      </dl>
      <div className="flex flex-wrap gap-2">
        {!loggingOut && (
          <button
            ref={logoutButton}
            type="button"
            className="btn"
            disabled={command.busy}
            onClick={() => {
              setDeleting(false);
              setPhrase("");
              setDeleteError(null);
              setLoggingOut(true);
            }}
          >
            로그아웃
          </button>
        )}
        {!deleting && (
          <button
            ref={deleteButton}
            type="button"
            className="btn text-danger"
            disabled={command.busy || logoutBusy}
            onClick={() => {
              setLoggingOut(false);
              setDeleting(true);
            }}
          >
            계정 삭제
          </button>
        )}
      </div>
      {loggingOut && (
        <LogoutConfirm
          storage="browser_vault"
          className="sys-card sys-flat"
          onCancel={() => setLoggingOut(false)}
          onDone={() => setLoggingOut(false)}
          onBusyChange={setLogoutBusy}
        />
      )}
      {deleting && (
        <section aria-label="계정 삭제" className="sys-card sys-flat">
          <p className="text-m">{DELETE_WARNING}</p>
          {status.provider === "naver" && <p className="text-s text-text-2">{NAVER_UNLINK_NOTE}</p>}
          <Field label={`확인하려면 “${DELETE_PHRASE}”을 입력하세요`} autoFocus value={phrase} autoComplete="off" spellCheck={false} onChange={(e) => setPhrase(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn" disabled={command.busy} onClick={() => { setDeleting(false); setPhrase(""); setDeleteError(null); }}>취소</button>
            <button type="button" className="btn-danger" disabled={phrase.trim() !== DELETE_PHRASE || command.busy} onClick={() => void remove()}>
              계정 삭제 실행
            </button>
          </div>
          {deleteError && <p role="alert" className="text-m text-danger">{deleteError}</p>}
        </section>
      )}
      <LegalLinksSection />
    </div>
  );
}
