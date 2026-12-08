import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Broker } from "../../api/generated/contract/Broker";
import { browserDeviceSigner } from "../../feed/ticket";
import { isDesktopApp } from "../../shell";
import { VaultClient } from "../../vault-client/client";
import type { VaultLocation } from "../../vault-client/config";
import { VAULT_READY_TIMEOUT_MS, VAULT_UNAVAILABLE_TEXT } from "../../vault-client/KeyConnectPanel";
import { VaultSyncControls } from "../../vault-client/VaultSyncControls";
import type { VaultStatus } from "../../vault/protocol";
import { DialogFrame } from "../dialog/DialogParts";
import { SecureKeyFrame } from "../key-wizard/SecureKeyFrame";
import { CLOSE_ACTION, CONNECT_ACCOUNT_ACTION, KEY_MANAGE_ACTION, SYNC_ACTION } from "./copy";

export type VaultDialogRequest = { readonly kind: "add" } | { readonly kind: "key"; readonly broker: Broker } | { readonly kind: "sync" };

const TITLE: Readonly<Record<VaultDialogRequest["kind"], string>> = { add: CONNECT_ACCOUNT_ACTION, key: KEY_MANAGE_ACTION, sync: SYNC_ACTION };

export function VaultDialog({ vault, request, onClose }: { vault: VaultLocation; request: VaultDialogRequest; onClose(): void }) {
  const titleId = useId();
  const frame = useRef<HTMLIFrameElement>(null);
  const client = useMemo(() => new VaultClient(() => frame.current?.contentWindow ?? null, vault.origin), [vault.origin]);
  const signer = useMemo(() => browserDeviceSigner(), []);
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const ready = status !== null;
  const broker = request.kind === "key" ? request.broker : null;

  useEffect(() => {
    const onMessage = (event: MessageEvent) => client.receive(event);
    window.addEventListener("message", onMessage);
    const readyTimer = setTimeout(() => setUnavailable(true), VAULT_READY_TIMEOUT_MS);
    const stops = [
      client.onReady((next) => {
        clearTimeout(readyTimer);
        setUnavailable(false);
        setStatus(next);
      }),
      client.onUnavailable(() => setUnavailable(true)),
      client.onKeySaved(setStatus),
      client.onKeyRemoved(setStatus),
      client.onPrompt(setPromptOpen),
    ];
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(readyTimer);
      for (const stop of stops) stop();
    };
  }, [client]);

  useEffect(() => {
    if (!ready) return;
    if (broker !== null) void client.request({ type: "view", view: "keys", broker }).catch(() => undefined);
    else if (request.kind === "sync") void client.request({ type: "view", view: "sync" }).catch(() => undefined);
  }, [broker, client, ready, request.kind]);

  const failed = unavailable && status === null;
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
          <iframe
            ref={frame}
            title="증권사 키 금고"
            src={vault.url}
            allow="clipboard-read"
            referrerPolicy="no-referrer"
            className="h-[min(36rem,60dvh)] w-full rounded-s border border-line bg-surface"
          />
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
