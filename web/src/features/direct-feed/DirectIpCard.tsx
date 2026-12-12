import { installedDirectControls } from "../../feed/direct/controls";
import { readDirectEnabled } from "../../feed/direct/config";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useClipboardCopy } from "../ui/IpCopyChip";
import { IP_CARD_TEXT, IP_CHECK_ACTION, IP_CHECK_NOTICE, IP_RECONNECT_ACTION } from "../../vault-client/directFeedCopy";
import { DirectIpSection } from "./DirectIpSection";
import { useIpCheck } from "./useIpCheck";

export const useIpRegistrationNeeded = (): boolean => useKeyPresenceStore((state) => state.pool?.type === "ip_registration_needed") && readDirectEnabled();

export function IpCheckSection() {
  const { copiedText, copy } = useClipboardCopy();
  const directIp = useIpCheck();
  return <DirectIpSection destination="증권사" directIp={directIp} copiedText={copiedText} onCopy={(value) => void copy(value)} checkLabel={IP_CHECK_ACTION} notice={IP_CHECK_NOTICE} />;
}

export function DirectIpCard() {
  const needed = useIpRegistrationNeeded();
  if (!needed) return null;
  return (
    <section aria-label="직접 연결 IP" role="status" className="flex flex-col gap-3 rounded-m border border-warning bg-surface p-3" data-testid="direct-ip-card">
      <p className="text-m font-semibold">{IP_CARD_TEXT}</p>
      <IpCheckSection />
      <button type="button" className="btn btn-sm self-start" onClick={() => installedDirectControls()?.reconnect()}>
        {IP_RECONNECT_ACTION}
      </button>
    </section>
  );
}
