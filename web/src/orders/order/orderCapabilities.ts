import type { Broker } from "../../api/generated/Broker";
import type { OrderVenue } from "../../api/generated/contract/OrderVenue";
import type { PriceKind } from "../../api/generated/contract/profile/PriceKind";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import type { Venue } from "../../api/generated/Venue";
import { toward } from "../../lib/josa";
import { BROKERS } from "../../lib/brokers";
import { ORDER_ROUTES, routeLabel } from "../../layout/windows/orderSettings";

export const AMEND_UNSUPPORTED_TEXT = "이 계좌는 정정을 지원하지 않습니다. 주문을 취소한 뒤 새로 내세요";

const ORDER_VENUE_OF_ROUTE: Readonly<Record<Venue, OrderVenue>> = { krx: "krx", nxt: "nxt", combined: "sor" };
const ROUTE_FALLBACK_ORDER: readonly Venue[] = ["krx", "combined", "nxt"];

export const capabilitiesOf = (broker: Broker): TradingCapabilities => BROKERS[broker].trading;

export const orderVenueOf = (route: Venue): OrderVenue => ORDER_VENUE_OF_ROUTE[route];

export const routeOfOrderVenue = (venue: OrderVenue): Venue => (venue === "sor" ? "combined" : venue);

export const routeSupported = (capabilities: TradingCapabilities, route: Venue): boolean => capabilities.venues.includes(ORDER_VENUE_OF_ROUTE[route]);

export const supportedRoutes = (capabilities: TradingCapabilities): readonly Venue[] => ORDER_ROUTES.map((route) => route.value).filter((route) => routeSupported(capabilities, route));

export const priceKindSupported = (capabilities: TradingCapabilities, kind: PriceKind): boolean => capabilities.prices.includes(kind);

export const canAmend = (capabilities: TradingCapabilities): boolean => capabilities.amend !== "none";

export interface RouteChoice {
  readonly venue: Venue;
  readonly notice: string | null;
}

export function settleRoute(capabilities: TradingCapabilities, wanted: Venue, mock: boolean, _broker: Broker): RouteChoice {
  if (mock) return { venue: "krx", notice: null };
  if (routeSupported(capabilities, wanted)) return { venue: wanted, notice: null };
  const venue = ROUTE_FALLBACK_ORDER.find((route) => routeSupported(capabilities, route));
  if (venue === undefined) return { venue: wanted, notice: null };
  return { venue, notice: `이 계좌는 ${routeLabel(wanted)} 경로를 지원하지 않아 ${toward(routeLabel(venue))} 바꿨습니다` };
}
