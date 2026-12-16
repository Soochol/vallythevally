import { useEffect, useRef, useState } from "react";
import { installedDirectControls } from "../../feed/direct/controls";
import { IP_CHECK_FAILED_TEXT } from "../../vault-client/directFeedCopy";
import { useCheckedIp } from "./checkedIp";
import type { DirectIpCheck } from "./DirectIpSection";

export function useIpCheck(): DirectIpCheck {
  const ip = useCheckedIp((state) => state.ip);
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
    if (found !== null) useCheckedIp.getState().setIp(found);
    if (!alive.current) return;
    setChecking(false);
    if (found === null) setError(IP_CHECK_FAILED_TEXT);
  };

  return { ip, error, checking, onCheck: () => void check() };
}
