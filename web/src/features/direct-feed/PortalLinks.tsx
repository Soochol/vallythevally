import type { Broker } from "../../api/generated/contract/Broker";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { portalLabel } from "../../vault-client/directFeedCopy";

export function PortalLink({ broker, className = "btn btn-sm" }: { broker: Broker; className?: string }) {
  return (
    <a className={className} href={BROKER_GUIDE[broker].portalUrl} target="_blank" rel="noopener noreferrer">
      {portalLabel(BROKER_GUIDE[broker].shortName)}
    </a>
  );
}
