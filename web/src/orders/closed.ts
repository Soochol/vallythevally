import type { GatewayOutcome } from "../api/generated/contract/GatewayOutcome";
import type { PageLife } from "../feed/client";
import type { OrdersWorkerLink } from "./client";
import type { OrdersWorkerMessage } from "./protocol";

export const CLOSED_OUTCOME: GatewayOutcome = { status: "err", error: { code: "not_connected", manualActionRequired: false } };

export function closedWorkerLink(): OrdersWorkerLink {
  let deliver: (message: OrdersWorkerMessage) => void = () => {};
  return {
    post: (message) => {
      if (message.type === "call") deliver({ type: "reply", callId: message.callId, outcome: CLOSED_OUTCOME, sent: false });
    },
    listen: (handler) => {
      deliver = handler;
      handler({ type: "link", link: "no_keys", session: null });
    },
  };
}

export const closedPageLife: PageLife = {
  visible: () => true,
  onChange: () => {},
  onLeave: () => {},
  every: () => {},
};
