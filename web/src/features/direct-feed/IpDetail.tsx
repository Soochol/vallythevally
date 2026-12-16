import { useEffect, useRef } from "react";
import { menuOfDetail } from "../../lib/settingsPlace";
import { openSystemSettings } from "../system-settings/open";
import { DirectIpCard, IpCheckSection, useIpRegistrationNeeded } from "./DirectIpCard";

export function IpDetail() {
  const needed = useIpRegistrationNeeded();
  const wasNeeded = useRef(needed);
  useEffect(() => {
    if (wasNeeded.current && !needed) openSystemSettings(menuOfDetail.ip);
    wasNeeded.current = needed;
  }, [needed]);
  return <div className="flex flex-col gap-3">{needed ? <DirectIpCard /> : <IpCheckSection />}</div>;
}
