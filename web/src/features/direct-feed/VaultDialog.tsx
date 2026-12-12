import { useEffect, useId, useMemo } from "react";
import type { Broker } from "../../api/generated/contract/Broker";
import { browserDeviceSigner } from "../../feed/ticket";
import { isDesktopApp } from "../../shell";
import type { VaultLocation } from "../../vault-client/config";
import { useVaultFrame, VAULT_UNAVAILABLE_TEXT, VaultFrame } from "../../vault-client/vaultFrame";
import { VaultSyncControls } from "../../vault-client/VaultSyncControls";
import { DialogFrame } from "../../ui/DialogParts";
import { SecureKeyFrame } from "../key-wizard/SecureKeyFrame";
import { CLOSE_ACTION, CONNECT_ACCOUNT_ACTION, KEY_MANAGE_ACTION, SYNC_ACTION } from "../../vault-client/directFeedCopy";

export type VaultDialogRequest = { readonly kind: "add" } | { readonly kind: "key"; readonly broker: Broker } | { readonly kind: "sync" };

const TITLE: Readonly<Record<VaultDialogRequest["kind"], string>> = { add: CONNECT_ACCOUNT_ACTION, key: KEY_MANAGE_ACTION, sync: SYNC_ACTION };

export function VaultDialog({ vault, request, onClose }: { vault: VaultLocation; request: VaultDialogRequest; onClose(): void }) {
  const titleId = useId();
  const { frameRef, client, status, setStatus, failed, promptOpen } = useVaultFrame(vault.origin);
  const signer = useMemo(() => browserDeviceSigner(), []);
  const ready = status !== null;
  const broker = request.kind === "key" ? request.broker : null;

  useEffect(() => {
    if (!ready) return;
    if (broker !== null) void client.request({ type: "view", view: "keys", broker }).catch(() => undefined);
    else if (request.kind === "sync") void client.request({ type: "view", view: "sync" }).catch(() => undefined);
  }, [broker, client, ready, request.kind]);

  const frameShown = request.kind !== "sync" || promptOpen || failed;
  return (
    <DialogFrame labelledBy={titleId} size="compact" solid width="w-[min(480px,calc(100vw-32px))]" onClose={onClose}>
      <div className="ui-dialog-head">
        <h2 id={titleId}>{TITLE[request.kind]}</h2>
      </div>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-[var(--ui-dlg-pad)]">
        {failed && <p role="alert" className="text-m text-danger">{VAULT_UNAVAILABLE_TEXT}</p>}
        {request.kind === "sync" && <VaultSyncControls client={client} signer={signer} ready={ready} onStatus={setStatus} />}
        <SecureKeyFrame origin={vault.origin} place={isDesktopApp() ? "이 앱" : "이 브라우저"} visible={frameShown} below={false}>
          <VaultFrame frameRef={frameRef} src={vault.url} className="h-[min(36rem,60dvh)] w-full rounded-s bg-surface" />
        </SecureKeyFrame>
      </div>
      <div className="ui-dialog-foot justify-end">
        <button type="button" className="btn" onClick={onClose}>
          {CLOSE_ACTION}
        </button>
      </div>
    </DialogFrame>
  );
}
