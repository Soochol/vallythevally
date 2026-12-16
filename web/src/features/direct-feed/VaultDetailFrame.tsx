import { type FocusEvent, useEffect, useMemo } from "react";
import { browserDeviceSigner } from "../../feed/ticket";
import { isDesktopApp } from "../../shell";
import type { VaultLocation } from "../../vault-client/config";
import { useVaultFrame, VAULT_UNAVAILABLE_TEXT, VaultFrame } from "../../vault-client/vaultFrame";
import { VaultSyncControls } from "../../vault-client/VaultSyncControls";
import { SecureKeyFrame } from "../key-wizard/SecureKeyFrame";

export type VaultDetailView = { readonly kind: "add" } | { readonly kind: "key"; readonly key: string } | { readonly kind: "sync" };

interface VaultDetailFrameProps {
  readonly vault: VaultLocation;
  readonly view: VaultDetailView;
  readonly onKeySaved?: () => void;
  readonly onKeyRemoved?: () => void;
}

export function VaultDetailFrame({ vault, view, onKeySaved, onKeyRemoved }: VaultDetailFrameProps) {
  const { frameRef, client, status, setStatus, failed, promptOpen, heightPx } = useVaultFrame(vault.origin, { onKeySaved, onKeyRemoved });
  const signer = useMemo(() => browserDeviceSigner(), []);
  const ready = status !== null;
  const keyId = view.kind === "key" ? view.key : null;

  useEffect(() => {
    if (!ready) return;
    const request = keyId !== null ? ({ type: "view", view: "key", key: keyId } as const) : view.kind === "sync" ? ({ type: "view", view: "sync" } as const) : ({ type: "view", view: "add" } as const);
    void client.request(request).catch(() => undefined);
  }, [keyId, client, ready, view.kind]);

  const keepFocusInDialog = (event: FocusEvent<HTMLElement>) => {
    if (event.relatedTarget === null) event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus();
    else frameRef.current?.focus();
  };

  const frameShown = view.kind !== "sync" || promptOpen || failed;
  return (
    <div className="flex min-h-0 flex-col gap-3">
      {failed && <p role="alert" className="text-m text-danger">{VAULT_UNAVAILABLE_TEXT}</p>}
      {view.kind === "sync" && <VaultSyncControls client={client} signer={signer} ready={ready} onStatus={setStatus} />}
      <SecureKeyFrame origin={vault.origin} place={isDesktopApp() ? "이 앱" : "이 브라우저"} visible={frameShown} below={false}>
        <VaultFrame frameRef={frameRef} src={vault.url} heightPx={heightPx} />
      </SecureKeyFrame>
      {frameShown && <span tabIndex={0} className="sr-only" onFocus={keepFocusInDialog} />}
    </div>
  );
}
