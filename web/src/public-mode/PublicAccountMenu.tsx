import { useState } from "react";
import { ApiRequestError } from "../api/http";
import { deleteFailureText } from "../features/account/accountMenu";
import { DeleteAccountConfirm } from "../features/account/DeleteAccountConfirm";
import { LegalLinksSection } from "../features/account/LegalLinksSection";
import { AccountNumberSection } from "../features/account/AccountNumberSection";
import { MyInfoSection } from "../features/account/MyInfoSection";
import { useReturnFocus } from "../features/account/useReturnFocus";
import { LogoutConfirm } from "../features/account-menu/LogoutConfirm";
import { SettingsGroup, SettingsGroupTail } from "../features/system-settings/SettingsGroup";
import { useCommand } from "../features/system-settings/useCommand";
import { useAccountStore } from "../stores/account";
import { deletePublicAccount } from "../session/accountActions";
import { useLinkedProvidersStore, useSessionProfileStore } from "../session/session";
import "../features/system-settings/account-tab.css";

const LOGOUT_ROW_HELP = "증권사 키는 이 브라우저 금고에 남습니다";
const DELETE_ROW_HELP = "계정과 올려 둔 셋업을 지웁니다. 되돌릴 수 없습니다";

export function PublicAccountMenu() {
  const status = useAccountStore((s) => s.status);
  const profile = useSessionProfileStore();
  const linkedProviders = useLinkedProvidersStore((s) => s.providers);
  const command = useCommand();
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const logoutButton = useReturnFocus<HTMLButtonElement>(loggingOut, true);
  const deleteButton = useReturnFocus<HTMLButtonElement>(deleting, true);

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

  const closeDelete = () => {
    setDeleting(false);
    setPhrase("");
    setDeleteError(null);
  };

  return (
    <div className="sys-groups">
      <SettingsGroup title="프로필">
        <MyInfoSection provider={status.provider} profile={profile} signedInAt={status.signedInAt} />
      </SettingsGroup>
      <SettingsGroup title="계정">
        {status.accountId !== "" && <AccountNumberSection accountId={status.accountId} />}
        <div className="acct-rows">
          <div className="acct-row">
            <div className="acct-row-text">
              <b>로그아웃</b>
              <span>{LOGOUT_ROW_HELP}</span>
            </div>
            <button ref={logoutButton} type="button" className="btn" disabled={command.busy} onClick={() => { closeDelete(); setLoggingOut(true); }}>
              로그아웃
            </button>
          </div>
        </div>
        <div className="acct-rows">
          <div className="acct-row">
            <div className="acct-row-text">
              <b>계정 삭제</b>
              <span>{DELETE_ROW_HELP}</span>
            </div>
            <button ref={deleteButton} type="button" className="btn-ghost" disabled={command.busy || logoutBusy} onClick={() => { setLoggingOut(false); setDeleting(true); }}>
              계정 삭제…
            </button>
          </div>
        </div>
      </SettingsGroup>
      <SettingsGroupTail>
        <LegalLinksSection />
      </SettingsGroupTail>
      {loggingOut && (
        <LogoutConfirm
          storage="browser_vault"
          onCancel={() => setLoggingOut(false)}
          onDone={() => setLoggingOut(false)}
          onBusyChange={setLogoutBusy}
        />
      )}
      {deleting && (
        <DeleteAccountConfirm
          linkedProviders={linkedProviders}
          phrase={phrase}
          busy={command.busy}
          error={deleteError}
          onPhraseChange={setPhrase}
          onConfirm={() => void remove()}
          onCancel={closeDelete}
        />
      )}
    </div>
  );
}
