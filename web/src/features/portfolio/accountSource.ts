import { create } from "zustand";
import { gatewayRuntime } from "../../gateway/start";
import { CREATABLE_WINDOW_KINDS, type WindowKind } from "../../layout/kinds";
import { useKeyPresenceStore } from "../../stores/keyPresence";

const REFRESH_MIN_MS = 30_000;

interface AccountSourceState {
  readonly gatewayAccounts: number;
  readonly checkedAt: number | null;
  setGatewayAccounts(count: number, at: number): void;
}

export const useAccountSourceStore = create<AccountSourceState>()((set) => ({
  gatewayAccounts: 0,
  checkedAt: null,
  setGatewayAccounts: (count, at) => set({ gatewayAccounts: count, checkedAt: at }),
}));

type VaultAccounts = Pick<ReturnType<typeof useKeyPresenceStore.getState>, "keys" | "appOnlyAccounts">;

const holdsVaultAccount = (state: VaultAccounts): boolean => state.keys.length > 0 || state.appOnlyAccounts.some((account) => account.brokerAccount !== null);

export function useHasAccountSource(): boolean {
  const vaultAccounts = useKeyPresenceStore(holdsVaultAccount);
  const gatewayAccounts = useAccountSourceStore((state) => state.gatewayAccounts > 0);
  return vaultAccounts || gatewayAccounts;
}

export const hasAccountSource = (): boolean => holdsVaultAccount(useKeyPresenceStore.getState()) || useAccountSourceStore.getState().gatewayAccounts > 0;

export function paletteAccountSource(): boolean {
  void refreshAccountSources();
  return hasAccountSource();
}

export async function refreshAccountSources(now: number = Date.now()): Promise<void> {
  const store = useAccountSourceStore.getState();
  if (store.checkedAt !== null && now - store.checkedAt < REFRESH_MIN_MS) return;
  store.setGatewayAccounts(store.gatewayAccounts, now);
  const orders = gatewayRuntime()?.orders;
  if (!orders) return;
  try {
    const status = await orders.status();
    useAccountSourceStore.getState().setGatewayAccounts(status.accounts.length, now);
  } catch {
    useAccountSourceStore.getState().setGatewayAccounts(0, now);
  }
}

export const creatableWindowKinds = (accountSource: boolean): readonly WindowKind[] =>
  accountSource ? CREATABLE_WINDOW_KINDS : CREATABLE_WINDOW_KINDS.filter((kind) => kind !== "portfolio");
