import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { BROKER_PROFILE } from "../../api/generated/brokerProfiles";
import type { OrdersAccount } from "../../api/generated/OrdersAccount";
import { readDirectEnabled } from "../../feed/direct/config";
import { gatewayRuntime } from "../../gateway/start";
import { useAccountStore } from "../../stores/account";
import { accountSignatureOf, useKeyPresenceStore } from "../../stores/keyPresence";
import { DialogFrame } from "../dialog/DialogParts";
import { SUNSET_CONFIRM_ACTION, SUNSET_TEXT, SUNSET_TITLE } from "./copy";

export const SUNSET_SEEN_STORAGE = "tikk.sunset.appOnlyOrders";
const APP_ONLY_ACCOUNTS_KEY = ["sunset", "app-only-accounts"] as const;
const NO_ACCOUNTS: readonly OrdersAccount[] = [];

function loadSeen(): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SUNSET_SEEN_STORAGE) ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function saveSeen(seen: ReadonlySet<string>): void {
  try {
    localStorage.setItem(SUNSET_SEEN_STORAGE, JSON.stringify([...seen]));
  } catch {
    return;
  }
}

const isAppOnly = (account: OrdersAccount): boolean => BROKER_PROFILE[account.broker].placement.web === "app_only";

async function appOnlyAccounts(): Promise<readonly OrdersAccount[]> {
  const status = await gatewayRuntime()?.orders.status();
  return status?.accounts.filter(isAppOnly) ?? NO_ACCOUNTS;
}

function useAppOnlyAccounts(): readonly OrdersAccount[] {
  const queryClient = useQueryClient();
  const signature = useKeyPresenceStore(accountSignatureOf);
  useEffect(
    () =>
      gatewayRuntime()?.client.watchLink((view) => {
        if (view.link === "open") void queryClient.invalidateQueries({ queryKey: APP_ONLY_ACCOUNTS_KEY });
      }),
    [queryClient],
  );
  return useQuery({ queryKey: [...APP_ONLY_ACCOUNTS_KEY, signature], queryFn: appOnlyAccounts, staleTime: Infinity, retry: false, refetchOnWindowFocus: false }).data ?? NO_ACCOUNTS;
}

interface NoticedKey {
  readonly keyId: string;
  readonly alias: string;
}

function useUnnumberedKeys(): readonly NoticedKey[] {
  const appOnly = useKeyPresenceStore((state) => state.appOnlyAccounts);
  return appOnly.filter((account) => account.brokerAccount === null).map((account) => ({ keyId: `${account.broker}::${account.alias}`, alias: account.alias }));
}

function SunsetDialog() {
  const accounts: readonly NoticedKey[] = [...useAppOnlyAccounts(), ...useUnnumberedKeys()];
  const [seen, setSeen] = useState(loadSeen);
  const titleId = useId();
  const unseen = accounts.filter((account) => !seen.has(account.keyId));
  if (unseen.length === 0) return null;
  const confirm = () => {
    const next = new Set([...seen, ...unseen.map((account) => account.keyId)]);
    saveSeen(next);
    setSeen(next);
  };

  return (
    <DialogFrame role="alertdialog" labelledBy={titleId} width="w-[min(460px,calc(100vw-32px))]" size="compact" onClose={confirm}>
      <div className="ui-dialog-head">
        <h2 id={titleId} className="text-l font-semibold text-text">
          {SUNSET_TITLE}
        </h2>
      </div>
      <div className="flex flex-col gap-2 px-5 py-4" data-testid="sunset-notice">
        <ul className="text-s text-text-3">
          {unseen.map((account) => (
            <li key={account.keyId}>{account.alias}</li>
          ))}
        </ul>
        <p className="text-m text-text">{SUNSET_TEXT}</p>
      </div>
      <div className="ui-dialog-foot flex flex-wrap items-center gap-2">
        <span className="flex-1" />
        <button autoFocus type="button" className="btn-primary" onClick={confirm}>
          {SUNSET_CONFIRM_ACTION}
        </button>
      </div>
    </DialogFrame>
  );
}

export function SunsetNotice() {
  const signedIn = useAccountStore((state) => state.status?.state === "signed_in");
  if (!readDirectEnabled() || !signedIn) return null;
  return <SunsetDialog />;
}
