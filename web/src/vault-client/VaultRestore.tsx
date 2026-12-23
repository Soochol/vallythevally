import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { VaultBlobView } from "../api/generated/contract/VaultBlobView";
import type { DeviceSigner } from "../feed/ticket";
import type { VaultStatus } from "../vault/protocol";
import type { VaultClient } from "./client";
import { KEY_RESTORE_GUIDE, KEY_RESTORE_RETRY_ACTION, LOADING_TEXT, NO_SAVED_KEYS_TEXT, SAVED_KEYS_RESET_ACTION } from "./directFeedCopy";
import { FAILURE_TEXT } from "./failures";
import { type SavedKeysAnswer, savedKeysQueryKey } from "./savedKeys";
import { SyncResetDialog } from "./SyncResetDialog";
import { fetchBlob, rememberStrongPassword, rememberVersion, resetSyncBlob, VAULT_SYNC_AUDIT_KEY, vaultSyncProblemText } from "./sync";
import { useSyncAccount } from "./useSyncAccount";

interface VaultRestoreProps {
  readonly client: VaultClient;
  readonly signer: DeviceSigner;
  readonly ready: boolean;
  readonly prompting: boolean;
  readonly onStatus: (status: VaultStatus) => void;
  readonly onRestored: () => void;
  readonly onReset: () => void;
}

type Stage = { readonly kind: "opening" } | { readonly kind: "stopped"; readonly problem: string; readonly savedOnServer: boolean };

const OPENING: Stage = { kind: "opening" };

export function VaultRestore({ client, signer, ready, prompting, onStatus, onRestored, onReset }: VaultRestoreProps) {
  const { account, checked } = useSyncAccount();
  const queryClient = useQueryClient();
  const [stage, setStage] = useState<Stage>(OPENING);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const startedFor = useRef<string | null>(null);
  const received = useRef<{ readonly owner: string; readonly view: VaultBlobView } | null>(null);
  const latest = useRef({ onStatus, onRestored, onReset });
  latest.current = { onStatus, onRestored, onReset };

  const remember = useCallback(
    (owner: string, version: number | null) => {
      rememberVersion(owner, version);
      queryClient.setQueryData<SavedKeysAnswer>(savedKeysQueryKey(owner), version === null ? "none" : "saved");
    },
    [queryClient],
  );

  const openReset = useCallback(() => {
    setResetError(null);
    setResetOpen(true);
  }, []);

  const restore = useCallback(
    async (owner: string) => {
      setStage(OPENING);
      try {
        const view = received.current?.owner === owner ? received.current.view : await fetchBlob(signer);
        received.current = view === null ? null : { owner, view };
        if (view === null) {
          remember(owner, null);
          return setStage({ kind: "stopped", problem: NO_SAVED_KEYS_TEXT, savedOnServer: false });
        }
        const reply = await client.request({ type: "sync_open", blob: view.blob });
        latest.current.onStatus(reply.status);
        if (reply.type === "failed") {
          setStage({ kind: "stopped", problem: FAILURE_TEXT[reply.code], savedOnServer: true });
          if (reply.code === "reset_requested") openReset();
          return;
        }
        remember(owner, view.blob.version);
        if (reply.type === "result" && reply.strongPassword === true) rememberStrongPassword(owner, view.blob.version);
        latest.current.onRestored();
      } catch (error) {
        setStage({ kind: "stopped", problem: vaultSyncProblemText(error), savedOnServer: true });
      }
    },
    [client, signer, remember, openReset],
  );

  useEffect(() => {
    if (!ready || account === null || startedFor.current === account) return;
    startedFor.current = account;
    void restore(account);
  }, [ready, account, restore]);

  const reset = async (owner: string) => {
    setResetBusy(true);
    setResetError(null);
    try {
      const written = await resetSyncBlob(signer, null);
      if (!written.ok && written.latestVersion !== null) return setResetError("다른 기기가 방금 저장해 초기화하지 못했습니다. 다시 눌러 주세요.");
      remember(owner, null);
      queryClient.removeQueries({ queryKey: [...VAULT_SYNC_AUDIT_KEY, owner] });
      latest.current.onReset();
    } catch (error) {
      setResetError(vaultSyncProblemText(error));
    } finally {
      setResetBusy(false);
    }
  };

  const signedOut = checked && account === null;
  const problem = signedOut ? FAILURE_TEXT.ticket : stage.kind === "stopped" ? stage.problem : null;
  return (
    <section className="bk-stack" data-testid="vault-restore" aria-label="저장해 둔 키 불러오기">
      <p className="bk-note">{KEY_RESTORE_GUIDE}</p>
      {problem !== null ? (
        <p role="alert" className="text-m text-danger">
          {problem}
        </p>
      ) : (
        !prompting && (
          <p role="status" className="text-m text-text-3">
            {LOADING_TEXT}
          </p>
        )
      )}
      {account !== null && stage.kind === "stopped" && stage.savedOnServer && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-primary" onClick={() => void restore(account)}>
            {KEY_RESTORE_RETRY_ACTION}
          </button>
          <button type="button" className="btn-ghost" onClick={openReset}>
            {SAVED_KEYS_RESET_ACTION}
          </button>
        </div>
      )}
      <SyncResetDialog open={resetOpen} busy={resetBusy} error={resetError} onCancel={() => setResetOpen(false)} onConfirm={() => account !== null && void reset(account)} />
    </section>
  );
}
