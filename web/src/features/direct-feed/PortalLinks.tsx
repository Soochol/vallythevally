import type { Broker } from "../../api/generated/contract/Broker";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { brokerOrder } from "../../lib/brokers";
import { portalLabel } from "../../vault-client/directFeedCopy";

export function PortalLinks({ brokers, className = "btn btn-sm" }: { brokers?: readonly Broker[]; className?: string }) {
  const among = brokers === undefined || brokers.length === 0 ? brokerOrder() : brokerOrder().filter((broker) => brokers.includes(broker));
  return (
    <>
      {among.map((broker) => (
        <a key={broker} className={className} href={BROKER_GUIDE[broker].portalUrl} target="_blank" rel="noopener noreferrer">
          {portalLabel(BROKER_GUIDE[broker].shortName, among.length)}
        </a>
      ))}
    </>
  );
}
