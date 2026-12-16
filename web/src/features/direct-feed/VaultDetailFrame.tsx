import { useEffect, useMemo } from "react";
import type { Broker } from "../../api/generated/contract/Broker";
import { browserDeviceSigner } from "../../feed/ticket";
import { isDesktopApp } from "../../shell";
import type { VaultLocation } from "../../vault-client/config";
import { useVaultFrame, VAULT_UNAVAILABLE_TEXT, VaultFrame } from "../../vault-client/vaultFrame";
import { VaultSyncControls } from "../../vault-client/VaultSyncControls";
import { SecureKeyFrame } from "../key-wizard/SecureKeyFrame";

export type VaultDetailView = { readonly kind: "add" } | { readonly kind: "keys"; readonly broker: Broker } | { readonly kind: "sync" };

interface VaultDetailFrameProps {
  readonly vault: VaultLocation;
  readonly view: VaultDetailView;
  readonly onKeyChanged?: () => void;
}

export function VaultDetailFrame({ vault, view, onKeyChanged }: VaultDetailFrameProps) {
  const { frameRef, client, status, setStatus, failed, promptOpen } = useVaultFrame(vault.origin, { onKeySaved: onKeyChanged, onKeyRemoved: onKeyChanged });
  const signer = useMemo(() => browserDeviceSigner(), []);
  const ready = status !== null;
  const broker = view.kind === "keys" ? view.broker : null;

  useEffect(() => {
    if (!ready) return;
    if (broker !== null) void client.request({ type: "view", view: "keys", broker }).catch(() => undefined);
    else if (view.kind === "sync") void client.request({ type: "view", view: "sync" }).catch(() => undefined);
  }, [broker, client, ready, view.kind]);

  const frameShown = view.kind !== "sync" || promptOpen || failed;
  return (
    <div className="flex min-h-0 flex-col gap-3">
      {failed && <p role="alert" className="text-m text-danger">{VAULT_UNAVAILABLE_TEXT}</p>}
      {view.kind === "sync" && <VaultSyncControls client={client} signer={signer} ready={ready} onStatus={setStatus} />}
      <SecureKeyFrame origin={vault.origin} place={isDesktopApp() ? "이 앱" : "이 브라우저"} visible={frameShown} below={false}>
        <VaultFrame frameRef={frameRef} src={vault.url} className="h-[min(36rem,60dvh)] w-full rounded-s bg-surface" />
      </SecureKeyFrame>
    </div>
  );
}
