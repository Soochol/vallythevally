import { type FocusEvent, useEffect, useMemo, useState } from "react";
import type { Broker } from "../../api/generated/contract/Broker";
import { browserDeviceSigner } from "../../feed/ticket";
import { isDesktopApp } from "../../shell";
import type { VaultLocation } from "../../vault-client/config";
import { useVaultFrame, VAULT_UNAVAILABLE_TEXT, VaultFrame } from "../../vault-client/vaultFrame";
import { VaultSyncControls } from "../../vault-client/VaultSyncControls";
import { SecureKeyFrame } from "../key-wizard/SecureKeyFrame";

export type VaultDetailView = { readonly kind: "add"; readonly broker: Broker } | { readonly kind: "key"; readonly key: string } | { readonly kind: "sync" };

interface VaultDetailFrameProps {
  readonly vault: VaultLocation;
  readonly view: VaultDetailView;
  readonly frameTitle?: string;
  readonly onKeySaved?: () => void;
  readonly onKeyRemoved?: () => void;
}

function vaultViewRequest(view: VaultDetailView) {
  switch (view.kind) {
    case "key":
      return { type: "view", view: "key", key: view.key } as const;
    case "add":
      return { type: "view", view: "add", broker: view.broker } as const;
    case "sync":
      return { type: "view", view: "sync" } as const;
  }
}

export function VaultDetailFrame({ vault, view, frameTitle, onKeySaved, onKeyRemoved }: VaultDetailFrameProps) {
  const { frameRef, client, status, setStatus, failed, promptOpen, heightPx } = useVaultFrame(vault.origin, {
    onKeySaved,
    onKeyRemoved,
    onEscape: () => frameRef.current?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })),
  });
  const [viewShown, setViewShown] = useState(false);
  const signer = useMemo(() => browserDeviceSigner(), []);
  const ready = status !== null;
  const broker = view.kind === "add" ? view.broker : null;
  const keyId = view.kind === "key" ? view.key : null;

  useEffect(() => {
    if (!ready) return;
    let current = true;
    setViewShown(false);
    void client.request(vaultViewRequest(view)).then(
      () => current && setViewShown(true),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [broker, keyId, client, ready, view.kind]);

  const keepFocusInDialog = (event: FocusEvent<HTMLElement>) => {
    if (event.relatedTarget === null) event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus();
    else frameRef.current?.focus();
  };

  const frameShown = view.kind !== "sync" || promptOpen || failed;
  return (
    <div className="flex min-h-0 flex-col gap-3">
      {failed && <p role="alert" className="text-m text-danger">{VAULT_UNAVAILABLE_TEXT}</p>}
      {view.kind === "sync" && <VaultSyncControls client={client} signer={signer} ready={ready} onStatus={setStatus} />}
      <SecureKeyFrame origin={vault.origin} place={isDesktopApp() ? "이 앱" : "이 브라우저"} visible={frameShown} below={false} title={frameTitle}>
        <VaultFrame frameRef={frameRef} src={vault.url} heightPx={heightPx} className={viewShown ? "" : "invisible"} />
      </SecureKeyFrame>
      {frameShown && <span tabIndex={0} className="sr-only" onFocus={keepFocusInDialog} />}
    </div>
  );
}
