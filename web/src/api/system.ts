import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { isPublicMode, usePublicMode } from "../public-mode/serverMode";
import { receiveKiwoomLinkPush, useKiwoomLinkStore } from "../stores/kiwoomLink";
import type { KiwoomLinkStatus } from "./generated/KiwoomLinkStatus";
import type { MarketSourceStatus } from "./generated/MarketSourceStatus";
import type { SystemSettings } from "./generated/SystemSettings";
import type { KisAccountInput } from "./generated/KisAccountInput";
import type { KiwoomConnectInput } from "./generated/KiwoomConnectInput";
import type { KiwoomKeyAdd } from "./generated/KiwoomKeyAdd";
import type { KiwoomKeyAlias } from "./generated/KiwoomKeyAlias";
import type { KiwoomKeyInput } from "./generated/KiwoomKeyInput";
import type { KiwoomKeyList } from "./generated/KiwoomKeyList";
import type { KiwoomKeyDisabledInput } from "./generated/KiwoomKeyDisabledInput";
import type { KiwoomUsage } from "./generated/KiwoomUsage";
import type { OrdersAccountCheck } from "./generated/OrdersAccountCheck";
import type { OrdersStatus } from "./generated/OrdersStatus";
import type { OrdersSwitchInput } from "./generated/OrdersSwitchInput";
import type { PublicIpCheck } from "./generated/PublicIpCheck";
import type { RegisteredIpInput } from "./generated/RegisteredIpInput";
import { gatewayRuntime } from "../gateway/start";
import { installedEngineCaller } from "../gateway/transport";
import { accountSignatureOf, useKeyPresenceStore } from "../stores/keyPresence";
import { ApiRequestError, getJson, putJson, sendJson, sendNoContent } from "./http";

export async function loadKiwoomLink(signal?: AbortSignal): Promise<void> {
  if (isPublicMode()) return;
  await Promise.all([loadKiwoomStatus(signal), loadMarketSource(signal)]);
}

async function loadKiwoomStatus(signal?: AbortSignal): Promise<void> {
  const pushesAtRequest = useKiwoomLinkStore.getState().pushes;
  try {
    const status = await getJson<KiwoomLinkStatus>("/api/system/kiwoom", signal);
    useKiwoomLinkStore.getState().receiveSnapshot(status, pushesAtRequest);
  } catch {
    return;
  }
}

async function loadMarketSource(signal?: AbortSignal): Promise<void> {
  const pushesAtRequest = useKiwoomLinkStore.getState().sourcePushes;
  try {
    const source = await getJson<MarketSourceStatus>("/api/system/market-source", signal);
    useKiwoomLinkStore.getState().receiveSourceSnapshot(source, pushesAtRequest);
  } catch {
    return;
  }
}

export function useSystemSettings() {
  return useQuery({
    queryKey: ["system", "settings"],
    queryFn: ({ signal }) => getJson<SystemSettings>("/api/system/settings", signal),
    staleTime: Infinity,
  });
}

const KIWOOM = "/api/system/kiwoom";

async function applyLink(queryClient: QueryClient | undefined, run: () => Promise<KiwoomLinkStatus>): Promise<void> {
  const pushesAtRequest = useKiwoomLinkStore.getState().pushes;
  useKiwoomLinkStore.getState().receiveSnapshot(await run(), pushesAtRequest);
  void queryClient?.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
}

const post = (path: string, body: unknown = {}) => sendJson<KiwoomLinkStatus>("POST", path, JSON.stringify(body));

export const saveKiwoomKey = (queryClient: QueryClient | undefined, input: KiwoomKeyInput) => applyLink(queryClient, () => putJson<KiwoomLinkStatus>(`${KIWOOM}/key`, input));
export const deleteKiwoomKey = (queryClient: QueryClient | undefined) => applyLink(queryClient, () => sendJson<KiwoomLinkStatus>("DELETE", `${KIWOOM}/key`, "{}"));
export const connectKiwoom = (queryClient: QueryClient | undefined, input: KiwoomConnectInput) => applyLink(queryClient, () => post(`${KIWOOM}/connect`, input));
export const disconnectKiwoom = (queryClient: QueryClient | undefined) => applyLink(queryClient, () => post(`${KIWOOM}/disconnect`));
export const restartRealtime = () => sendNoContent("POST", "/api/system/realtime/restart", "{}");
export const recheckKiwoomTokenFile = (queryClient: QueryClient | undefined) => applyLink(queryClient, () => post(`${KIWOOM}/recheck-token-file`));
export async function saveRegisteredIp(input: RegisteredIpInput): Promise<void> {
  const { registeredIp } = await putJson<KiwoomLinkStatus>(`${KIWOOM}/registered-ip`, input);
  const current = useKiwoomLinkStore.getState().kiwoom;
  if (current) receiveKiwoomLinkPush({ ...current, registeredIp });
}
export const checkPublicIp = () => sendJson<PublicIpCheck>("POST", `${KIWOOM}/ip-check`, "{}");

export const KIWOOM_KEYS_QUERY_KEY = ["system", "kiwoom-keys"] as const;
const KEYS = `${KIWOOM}/keys`;
const keyPath = (keyId: string, tail = "") => `${KEYS}/${encodeURIComponent(keyId)}${tail}`;

export function useKiwoomKeys(refreshMs: number) {
  const publicMode = usePublicMode();
  return useQuery({ queryKey: KIWOOM_KEYS_QUERY_KEY, queryFn: ({ signal }) => getJson<KiwoomKeyList>(KEYS, signal), enabled: !publicMode, refetchInterval: refreshMs, staleTime: 0 });
}
export async function storeKiwoomKeys(queryClient: QueryClient, list: KiwoomKeyList): Promise<void> {
  await queryClient.cancelQueries({ queryKey: KIWOOM_KEYS_QUERY_KEY });
  queryClient.setQueryData(KIWOOM_KEYS_QUERY_KEY, list);
  void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
}
export const addKiwoomKey = (input: KiwoomKeyAdd) => sendJson<KiwoomKeyList>("POST", KEYS, JSON.stringify(input));
export const renameKiwoomKey = (keyId: string, input: KiwoomKeyAlias) => putJson<KiwoomKeyList>(keyPath(keyId, "/alias"), input);
export const replaceKiwoomKey = (keyId: string, input: KiwoomKeyInput) => putJson<KiwoomKeyList>(keyPath(keyId, "/key"), input);
export const replaceKisAccount = (keyId: string, input: KisAccountInput) => putJson<KiwoomKeyList>(keyPath(keyId, "/account"), input);
export const removeKiwoomKey = (keyId: string) => sendJson<KiwoomKeyList>("DELETE", keyPath(keyId), "{}");
export const setKeyDisabled = (keyId: string, input: KiwoomKeyDisabledInput) => putJson<KiwoomKeyList>(keyPath(keyId, "/disabled"), input);
export const connectKiwoomKey = (keyId: string, input: KiwoomConnectInput) => sendJson<KiwoomKeyList>("POST", keyPath(keyId, "/connect"), JSON.stringify(input));
export const disconnectKiwoomKey = (keyId: string) => sendJson<KiwoomKeyList>("POST", keyPath(keyId, "/disconnect"), "{}");

const ORDERS = "/api/system/orders";
export const ORDERS_QUERY_KEY = ["system", "orders"] as const;

export function isOrdersStatusStaleError(error: unknown): boolean {
  return error instanceof ApiRequestError && (error.reason === "account_changed" || error.reason === "orders_off");
}

export function invalidateOrdersOnStaleError(queryClient: QueryClient, error: unknown): void {
  if (isOrdersStatusStaleError(error)) {
    void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
  }
}

const gatewayOrders = () => gatewayRuntime()?.orders ?? null;

export function useOrdersStatus() {
  const queryClient = useQueryClient();
  const engineAccounts = useKeyPresenceStore(accountSignatureOf);
  const lastEngineAccounts = useRef(engineAccounts);
  useEffect(() => {
    if (lastEngineAccounts.current === engineAccounts) return;
    lastEngineAccounts.current = engineAccounts;
    void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
  }, [engineAccounts, queryClient]);
  useEffect(
    () =>
      installedEngineCaller()?.transport.onEvent((event) => {
        if (event.type === "order_switch") void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      }),
    [engineAccounts, queryClient],
  );
  useEffect(() => {
    let previous: string | null = null;
    return gatewayRuntime()?.client.watchLink((view) => {
      if (view.link === "open" && previous !== null && previous !== "open") void queryClient.invalidateQueries({ queryKey: ORDERS_QUERY_KEY });
      previous = view.link;
    });
  }, [queryClient]);
  return useQuery({ queryKey: ORDERS_QUERY_KEY, queryFn: ({ signal }) => gatewayOrders()?.status() ?? getJson<OrdersStatus>(ORDERS, signal), staleTime: Infinity });
}
export const checkOrdersAccount = (keyId: string) => gatewayOrders()?.checkAccount(keyId) ?? sendJson<OrdersAccountCheck>("POST", `${ORDERS}/check-account?keyId=${encodeURIComponent(keyId)}`, "{}");
export const switchOrders = (input: OrdersSwitchInput) => gatewayOrders()?.switchOrders(input) ?? putJson<OrdersStatus>(ORDERS, input);

export function useKiwoomUsage(refreshMs: number) {
  return useQuery({ queryKey: ["system", "kiwoom-usage"], queryFn: ({ signal }) => getJson<KiwoomUsage>(`${KIWOOM}/usage`, signal), refetchInterval: refreshMs, staleTime: 0 });
}
