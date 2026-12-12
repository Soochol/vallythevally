import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { PublicIpCheck } from "../../api/generated/PublicIpCheck";
import { connectKiwoom, disconnectKiwoom, recheckKiwoomTokenFile, saveRegisteredIp } from "../../session/system";
import { useKiwoomOnlyLink, useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { type Confirmations, NO_CONFIRMATIONS } from "./kiwoomPanel";
import { useCommand } from "./useCommand";
import { useConfirmations } from "./useConfirmations";
import { useWaitingClock } from "./useWaitingClock";

export function useKiwoomPanel(holdConfirmations = false) {
  const queryClient = useQueryClient();
  const status = useKiwoomOnlyLink();
  const now = useWaitingClock([status?.retryAt]);
  const command = useCommand();
  const ipCommand = useCommand();
  const [checkedIp, setCheckedIp] = useState<PublicIpCheck | null>(null);
  const { confirmations, setConfirmations, view } = useConfirmations(status, now, holdConfirmations);

  const confirm = async (next: Confirmations, registeredIpChecked: boolean) => {
    setConfirmations(next);
    if (!registeredIpChecked || !checkedIp) return;
    if (!(await command.run(() => saveRegisteredIp({ ip: checkedIp.ip })))) setConfirmations((c) => ({ ...c, registeredIp: false }));
  };

  const connect = async (acknowledged: boolean) => {
    await command.run(() => connectKiwoom(queryClient, { acknowledged }));
    if (useKiwoomLinkStore.getState().kiwoom?.problem === "authBlocked8050") setConfirmations(NO_CONFIRMATIONS);
  };

  return {
    status,
    view,
    command,
    ipCommand,
    confirmations,
    checkedIp,
    setCheckedIp,
    clearConfirmations: () => setConfirmations(NO_CONFIRMATIONS),
    confirm: (next: Confirmations, registeredIpChecked: boolean) => void confirm(next, registeredIpChecked),
    connect: (acknowledged: boolean) => void connect(acknowledged),
    disconnect: () => void command.run(() => disconnectKiwoom(queryClient)),
    recheckTokenFile: () => void command.run(() => recheckKiwoomTokenFile(queryClient)),
  };
}

export type KiwoomPanel = ReturnType<typeof useKiwoomPanel>;
