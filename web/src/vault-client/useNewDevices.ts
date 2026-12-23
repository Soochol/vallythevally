import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { usePublicMode } from "../api/serverMode";
import { browserDeviceSigner } from "../feed/ticket";
import { deviceKeyFingerprint } from "../orders/signing";
import { useAccountStore } from "../stores/account";
import { checkNewDevices, type NewDevice, useNewDeviceStore, watchOtherTabs } from "./newDevices";
import { rememberedVersion } from "./sync";

const CHECK_EVERY_MS = 10 * 60_000;

async function check(account: string): Promise<number> {
  const own = await deviceKeyFingerprint(new Uint8Array(await browserDeviceSigner().publicKey()));
  await checkNewDevices(account, own);
  return Date.now();
}

export function useNewDevice(): NewDevice | null {
  const publicMode = usePublicMode();
  const account = useAccountStore(({ status }) => (publicMode && status?.state === "signed_in" && status.accountId !== "" ? status.accountId : null));
  const open = useNewDeviceStore((state) => state.open);
  const newest = useNewDeviceStore((state) => (state.account === account ? (state.ledger.waiting.at(-1) ?? null) : null));
  useEffect(() => open(account), [account, open]);
  useEffect(watchOtherTabs, []);
  useQuery({
    queryKey: ["vault-sync", "new-devices", account],
    queryFn: () => check(account!),
    enabled: account !== null && (newest !== null || rememberedVersion(account) !== null),
    staleTime: CHECK_EVERY_MS,
    refetchInterval: CHECK_EVERY_MS,
    refetchOnWindowFocus: true,
    retry: false,
  });
  return newest;
}
