import { useEffect, useRef, useState } from "react";
import { installedDirectControls } from "../../feed/direct/controls";
import { IP_CHECK_FAILED_TEXT } from "../../vault-client/directFeedCopy";
import type { DirectIpCheck } from "./DirectIpSection";

export function useIpCheck(): DirectIpCheck {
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

  const check = async () => {
    setChecking(true);
    setError(null);
    const found = (await installedDirectControls()?.checkIp()) ?? null;
    if (!alive.current) return;
    setChecking(false);
    if (found === null) setError(IP_CHECK_FAILED_TEXT);
    else setIp(found);
  };

  return { ip, error, checking, onCheck: () => void check() };
}
