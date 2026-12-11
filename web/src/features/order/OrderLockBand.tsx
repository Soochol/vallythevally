import type { Broker } from "../../api/generated/contract/Broker";
import { ORDER_LOCK_TEXT, webOrderLocked } from "./orderAccount";

export function OrderLockBand({ broker }: { readonly broker: Broker | null }) {
  if (broker === null || !webOrderLocked(broker)) return null;
  return (
    <div className="od-gate" role="status" data-testid="order-lock-band">
      <span>{ORDER_LOCK_TEXT}</span>
    </div>
  );
}
