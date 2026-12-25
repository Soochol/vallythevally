import type { GatewayCall } from "../api/generated/contract/GatewayCall";
import { isIntIn, matches, type QueryShapes, queryReader } from "../lib/wireQuery";

type AccountQueryType =
  | "balance"
  | "holdings"
  | "open_orders"
  | "fills"
  | "funds"
  | "fills_range"
  | "order_events"
  | "realized_sales"
  | "buying_power"
  | "credit_buying_power";

type WithoutTarget<C> = C extends unknown ? Omit<C, "target"> : never;

export type AccountCall = Extract<GatewayCall, { type: AccountQueryType }>;
export type EngineAccountQuery = WithoutTarget<AccountCall>;

export const QUERY_WAIT_MS = 15_000;
const HISTORY_WAIT_MS = 60_000;

const isSymbol = matches(/^[A-Z0-9]{6}$/);
const isPrice = isIntIn(0, 4_294_967_295);
const isCompactDay = matches(/^\d{8}$/);

const ACCOUNT_QUERIES: QueryShapes<EngineAccountQuery> = {
  balance: { fields: {} },
  holdings: { fields: {} },
  open_orders: { fields: {} },
  fills: { fields: {} },
  funds: { fields: {} },
  fills_range: { fields: { from: isCompactDay, to: isCompactDay } },
  order_events: { fields: { day: isCompactDay } },
  realized_sales: { fields: { from: isCompactDay, to: isCompactDay } },
  buying_power: { fields: { symbol: isSymbol, price: isPrice } },
  credit_buying_power: { fields: { symbol: isSymbol, price: isPrice } },
};

export const readAccountQuery = queryReader<EngineAccountQuery>(ACCOUNT_QUERIES);

export const isAccountCall = (call: GatewayCall): call is AccountCall => Object.hasOwn(ACCOUNT_QUERIES, call.type);

export function accountQueryOf({ target: _target, ...query }: AccountCall): EngineAccountQuery {
  return query;
}

export const accountQueryWaitMs = (query: EngineAccountQuery): number =>
  query.type === "fills_range" || query.type === "order_events" ? HISTORY_WAIT_MS : QUERY_WAIT_MS;
