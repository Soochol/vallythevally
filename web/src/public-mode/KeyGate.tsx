import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { canCreateWindow, type WindowKind } from "../layout/kinds";
import { readWizardProgress, type WizardStoredProgress } from "../features/key-wizard/flow";
import { openKeyWizard, useWizardStore } from "../features/setup-wizard/wizardOpen";
import { readDirectEnabled } from "../feed/direct/config";
import { browserDeviceSigner } from "../feed/ticket";
import type { GatewayLink } from "../gateway/protocol";
import { gatewayRuntime } from "../gateway/start";
import { useAccountStore } from "../stores/account";
import { hasDirectAccount, useKeyPresenceStore } from "../stores/keyPresence";
import { readVaultLocation } from "../vault-client/config";
import { fetchBlob } from "../vault-client/sync";
import { usePublicMode } from "./serverMode";

export const KEY_GATE_TITLE = "주문하려면 증권사 키를 연결하세요";
export const KEY_GATE_DESCRIPTION = "주문·잔고·미체결은 내 증권사 키로만 읽습니다.";

export const KEY_GATED_KINDS: ReadonlySet<WindowKind> = new Set<WindowKind>(["order"]);

export type KeyGateActionState = "connect" | "resume" | "restore";

const ACTION_LABEL: Record<KeyGateActionState, string> = {
  connect: "키 연결하기",
  resume: "이어서 하기",
  restore: "비밀번호로 되살리기",
};

export function keyGateActionState(progress: WizardStoredProgress, hasRemoteVault: boolean): KeyGateActionState {
  if (hasRemoteVault) return "restore";
  if (progress.ipConfirmedAt !== null || progress.storageChosen !== null) return "resume";
  return "connect";
}

export function isKeyGated(kind: WindowKind, publicMode: boolean, gatewayOpen = false): boolean {
  if (!publicMode) return false;
  if (KEY_GATED_KINDS.has(kind)) return !gatewayOpen;
  return !canCreateWindow(kind);
}

export function nextGatewayUnlocked(wasUnlocked: boolean, link: GatewayLink): boolean {
  switch (link) {
    case "open":
      return true;
    case "connecting":
    case "backoff":
      return wasUnlocked;
    case "no_keys":
    case "closed":
      return false;
    default: {
      const _exhaustive: never = link;
      return _exhaustive;
    }
  }
}

export function useGatewayOpen(enabled = true): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setOpen(false);
      return;
    }
    const runtime = gatewayRuntime();
    if (!runtime) {
      setOpen(false);
      return;
    }
    return runtime.client.watchLink((view) => {
      setOpen((wasOpen) => nextGatewayUnlocked(wasOpen, view.link));
    });
  }, [enabled]);
  return open;
}

export function hasOrderableAccount(directMode: boolean, engineHasAccount: boolean, gatewayOpen: boolean): boolean {
  return directMode ? engineHasAccount : gatewayOpen;
}

export function useHasOrderableAccount(enabled = true): boolean {
  const directMode = readDirectEnabled();
  const gatewayOpen = useGatewayOpen(enabled && !directMode);
  const engineHasAccount = useKeyPresenceStore(hasDirectAccount);
  return hasOrderableAccount(directMode, engineHasAccount, gatewayOpen);
}

export function useIsKeyGated(kind: WindowKind): boolean {
  const publicMode = usePublicMode();
  const unlocked = useHasOrderableAccount(publicMode && KEY_GATED_KINDS.has(kind));
  return isKeyGated(kind, publicMode, unlocked);
}

export interface KeyGateProps {
  readonly title?: string;
  readonly description?: string;
  readonly children?: ReactNode;
}

export function KeyGate({ title = KEY_GATE_TITLE, description = KEY_GATE_DESCRIPTION, children }: KeyGateProps = {}) {
  const unlocked = useHasOrderableAccount();
  const account = useAccountStore((s) => s.status);
  const accountId = account?.state === "signed_in" ? account.accountId : null;
  const wizardOpen = useWizardStore((s) => s.open);
  const progress = useMemo(() => readWizardProgress(accountId), [accountId, wizardOpen]);
  const blobCheck = useRef<{ accountId: string; promise: Promise<boolean> } | null>(null);
  const [hasRemoteVault, setHasRemoteVault] = useState(false);

  useEffect(() => {
    if (unlocked || accountId === null || readVaultLocation() === null) return;
    if (blobCheck.current?.accountId !== accountId) {
      const promise = fetchBlob(browserDeviceSigner()).then(
        (view) => view !== null,
        () => false,
      );
      blobCheck.current = { accountId, promise };
    }
    let active = true;
    void blobCheck.current.promise.then((exists) => {
      if (active) setHasRemoteVault(exists);
    });
    return () => {
      active = false;
    };
  }, [accountId, unlocked]);

  if (unlocked) return <>{children ?? null}</>;

  const actionState = keyGateActionState(progress, hasRemoteVault);

  return (
    <div data-testid="key-gate" className="grid min-h-0 min-w-0 flex-1 place-items-center p-4">
      <section aria-label={title} className="flex w-full max-w-80 flex-col items-center gap-3 rounded-m border border-line bg-surface p-5 text-center">
        <h2 className="text-m font-semibold text-text">{title}</h2>
        <p className="text-s text-text-2">{description}</p>
        <button type="button" className="btn-primary" onClick={openKeyWizard}>
          {ACTION_LABEL[actionState]}
        </button>
      </section>
    </div>
  );
}
