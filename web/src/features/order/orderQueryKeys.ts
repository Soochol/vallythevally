export const ORDER_QUERY_KEY = ["order"] as const;
export const ORDERABLE_QUERY_KEY = [...ORDER_QUERY_KEY, "orderable"] as const;
export const CREDIT_ORDERABLE_QUERY_KEY = [...ORDER_QUERY_KEY, "credit-orderable"] as const;

const NO_ACCOUNT = "none";

export const accountScopeOf = (account: string | null): string => account ?? NO_ACCOUNT;

export const accountQueryKey = (account: string | null) => [...ORDER_QUERY_KEY, accountScopeOf(account)] as const;
export const openOrdersQueryKey = (account: string | null) => [...accountQueryKey(account), "open"] as const;
export const commandsQueryKey = (account: string | null) => [...accountQueryKey(account), "commands"] as const;
export const executionsQueryKey = (account: string | null) => [...accountQueryKey(account), "executions"] as const;
export const orderEventsQueryKey = (account: string | null, day: string) => [...accountQueryKey(account), "order-events", day] as const;
export const balanceQueryKey = (account: string | null) => [...accountQueryKey(account), "balance"] as const;
export const fundsQueryKey = (account: string | null) => [...accountQueryKey(account), "funds"] as const;
export const orderableAccountQueryKey = (account: string | null) => [...ORDERABLE_QUERY_KEY, accountScopeOf(account)] as const;
export const creditOrderableAccountQueryKey = (account: string | null) => [...CREDIT_ORDERABLE_QUERY_KEY, accountScopeOf(account)] as const;
