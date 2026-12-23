import { BROKER_PROFILE } from "../../api/generated/brokerProfiles";
import type { Broker } from "../../api/generated/contract/Broker";
import type { BrokerProfile } from "../../api/generated/contract/profile/BrokerProfile";
import { BROKER_GUIDE } from "../../lib/brokerGuides";
import { APP_ORDER_TEXT, WEB_ORDER_TEXT } from "../../vault-client/directFeedCopy";

const PLACEMENT_SUB: Readonly<Record<BrokerProfile["placement"]["web"], string>> = {
  direct: WEB_ORDER_TEXT,
  app_only: APP_ORDER_TEXT,
};

export function BrokerPickText({ broker }: { broker: Broker }) {
  return (
    <>
      <b>{BROKER_GUIDE[broker].name}</b>
      <small>{PLACEMENT_SUB[BROKER_PROFILE[broker].placement.web]}</small>
    </>
  );
}
