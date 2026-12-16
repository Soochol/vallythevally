import { readDirectEnabled } from "../../feed/direct/config";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { IP_CARD_TEXT } from "../../vault-client/directFeedCopy";
import { Notice } from "../ui/Notice";

export const useIpRegistrationNeeded = (): boolean => useKeyPresenceStore((state) => state.pool?.type === "ip_registration_needed") && readDirectEnabled();

export function DirectIpCard() {
  const needed = useIpRegistrationNeeded();
  if (!needed) return null;
  return (
    <div data-testid="direct-ip-card">
      <Notice tone="warning">{IP_CARD_TEXT}</Notice>
    </div>
  );
}
