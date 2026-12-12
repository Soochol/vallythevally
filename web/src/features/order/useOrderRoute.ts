import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import { useOrderSettings } from "../../stores/ui";
import { useMockEnvironment } from "../../stores/kiwoomLink";
import type { OrderAccountChoice } from "./orderAccount";
import { accountCapabilities } from "./orderApi";
import { type RouteChoice, settleRoute } from "../../gateway/order/orderCapabilities";

export interface OrderRoute extends RouteChoice {
  readonly capabilities: TradingCapabilities;
  readonly mock: boolean;
}

export function useOrderRoute(choice: OrderAccountChoice): OrderRoute {
  const mock = useMockEnvironment();
  const wanted = useOrderSettings().venue;
  const broker = choice.current?.broker ?? "kiwoom";
  const capabilities = accountCapabilities(choice.current?.ref ?? null, broker);
  return { ...settleRoute(capabilities, wanted, mock, broker), capabilities, mock };
}
