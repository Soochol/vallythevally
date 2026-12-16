import { useMemo } from "react";
import type { Broker } from "../../api/generated/Broker";
import type { FillAccount } from "./useReplayFills";

interface OrderAccountRef {
  readonly ref: string | null;
  readonly broker: Broker;
}

export function useFillAccount(current: OrderAccountRef | null, active = true): FillAccount | null {
  const ref = active ? (current?.ref ?? null) : null;
  const broker = current?.broker ?? null;
  return useMemo(() => (ref === null || broker === null ? null : { ref, broker }), [ref, broker]);
}
