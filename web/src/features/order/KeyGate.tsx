import { usePublicMode } from "../../api/serverMode";
import { readDirectEnabled } from "../../feed/direct/config";
import { hasDirectAccount, useKeyPresenceStore } from "../../stores/keyPresence";
import { brokerMenuAvailable } from "../../vault-client/config";
import { KEY_RESTORE_TITLE } from "../../vault-client/directFeedCopy";
import { useSavedKeys } from "../../vault-client/savedKeys";
import { openSystemSettings } from "../system-settings/open";

export const KEY_GATE_TITLE = "주문하려면 증권사 키를 연결하세요";
export const KEY_GATE_SHORT_TITLE = "주문은 키 연결 후";
const KEY_CONNECT_ACTION = "키 연결하기";

export function useHasOrderableAccount(): boolean {
  const engineHasAccount = useKeyPresenceStore(hasDirectAccount);
  return readDirectEnabled() && engineHasAccount;
}

export function useOrderKeyMissing(): boolean {
  const publicMode = usePublicMode();
  const hasAccount = useHasOrderableAccount();
  return publicMode && !hasAccount;
}

export function KeyGate({ nudged = false }: { readonly nudged?: boolean }) {
  const saved = useSavedKeys().state === "saved";
  return (
    <section aria-label={KEY_GATE_TITLE} data-testid="key-gate" className="od-key" data-nudged={nudged ? "" : undefined}>
      <span className="od-key-text">{KEY_GATE_TITLE}</span>
      <span className="od-key-text-short">{KEY_GATE_SHORT_TITLE}</span>
      {brokerMenuAvailable() && (
        <button type="button" className="btn-primary" onClick={() => openSystemSettings(saved ? { kind: "key-restore" } : "kiwoom")}>
          {saved ? KEY_RESTORE_TITLE : KEY_CONNECT_ACTION}
        </button>
      )}
    </section>
  );
}
