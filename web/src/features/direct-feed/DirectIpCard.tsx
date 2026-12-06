import { useEffect, useRef, useState } from "react";
import { installedDirectControls } from "../../feed/direct/controls";
import { readDirectEnabled } from "../../feed/direct/config";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { useClipboardCopy } from "../ui/IpCopyChip";
import { IP_CARD_TEXT, IP_CHECK_ACTION, IP_CHECK_FAILED_TEXT, IP_CHECK_NOTICE, IP_RECONNECT_ACTION } from "./copy";
import { DirectIpSection } from "./DirectIpSection";

export const useIpRegistrationNeeded = (): boolean => useKeyPresenceStore((state) => state.pool?.type === "ip_registration_needed") && readDirectEnabled();

export function DirectIpCard() {
  const needed = useIpRegistrationNeeded();
  const { copiedText, copy } = useClipboardCopy();
  const [ip, setIp] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  if (!needed) return null;

  const check = async () => {
    setChecking(true);
    setError(null);
    const found = (await installedDirectControls()?.checkIp()) ?? null;
    if (!alive.current) return;
    setChecking(false);
    if (found === null) setError(IP_CHECK_FAILED_TEXT);
    else setIp(found);
  };

  return (
    <section aria-label="직접 연결 IP" role="status" className="flex flex-col gap-3 rounded-m border border-warning bg-surface p-3" data-testid="direct-ip-card">
      <p className="text-m font-semibold">{IP_CARD_TEXT}</p>
      <DirectIpSection destination="증권사" directIp={{ ip, error, checking, onCheck: () => void check() }} copiedText={copiedText} onCopy={(value) => void copy(value)} checkLabel={IP_CHECK_ACTION} notice={IP_CHECK_NOTICE} />
      <button type="button" className="btn btn-sm self-start" onClick={() => installedDirectControls()?.reconnect()}>
        {IP_RECONNECT_ACTION}
      </button>
    </section>
  );
}
