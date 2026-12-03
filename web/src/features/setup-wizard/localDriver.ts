import type { QueryClient } from "@tanstack/react-query";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { OrdersStatus } from "../../api/generated/OrdersStatus";
import type { PublicIpCheck } from "../../api/generated/PublicIpCheck";
import { getJson } from "../../api/http";
import { checkPublicIp, connectKiwoom, loadKiwoomLink } from "../../api/system";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import {
  type ConnectProgress,
  type IpToRegister,
  type KeyWizardDriver,
  type MaskedAccount,
  refusalFromLocalProblem,
  type WizardFacts,
} from "../key-wizard/flow";
import { CONNECT_STEPS, ipDiffers } from "../system-settings/kiwoomPanel";

export function localWizardFacts(
  status: KiwoomLinkStatus | null,
  portalIpConfirmed: boolean,
  needsSetupChoice: boolean,
): WizardFacts {
  if (!status) {
    return {
      ipConfirmed: portalIpConfirmed,
      keysStored: false,
      storageChosen: null,
      connected: false,
      lastFailure: null,
      needsSetupChoice,
    };
  }
  const connected = status.state === "connected";
  const keysStored = status.keySource !== "none";
  const lastFailure = status.state === "failed" ? refusalFromLocalProblem(status.problem, status.message) : null;
  return {
    ipConfirmed: portalIpConfirmed || status.registeredIp !== null || connected,
    keysStored,
    storageChosen: null,
    connected,
    lastFailure,
    needsSetupChoice,
  };
}

export function localIpToRegister(checked: PublicIpCheck | null, status: KiwoomLinkStatus | null): IpToRegister {
  return {
    kind: "local",
    ip: checked?.ip ?? null,
    checkedAt: checked?.checkedAt ?? null,
    registeredIp: status?.registeredIp?.ip ?? null,
    differs: ipDiffers(checked?.ip ?? null, status),
  };
}

export function localConnectStageIndex(status: KiwoomLinkStatus | null): number {
  if (!status) return 0;
  if (status.state === "connected") return CONNECT_STEPS.length;
  if (status.state === "connecting") {
    const index = CONNECT_STEPS.findIndex((item) => item.step === status.step);
    return index >= 0 ? index : 0;
  }
  if (status.state === "failed") {
    if (status.problem === "keyFileUnusable" || status.problem === "tokenFileUnusable") return 0;
    return 1;
  }
  return 0;
}

export function createLocalWizardDriver(queryClient: QueryClient, options: {
  getStatus: () => KiwoomLinkStatus | null;
  getIpConfirmed: () => boolean;
  getNeedsSetupChoice: () => boolean;
  acknowledged?: boolean;
}): KeyWizardDriver {
  return {
    mode: "local",
    keyStep: { kind: "local-form" },
    storageStep: null,
    async facts() {
      if (!options.getStatus()) await loadKiwoomLink();
      const current = options.getStatus() ?? useKiwoomLinkStore.getState().kiwoom;
      return localWizardFacts(current, options.getIpConfirmed(), options.getNeedsSetupChoice());
    },
    async registerIp() {
      const checked = await checkPublicIp();
      return localIpToRegister(checked, options.getStatus());
    },
    async *connect(): AsyncIterable<ConnectProgress> {
      yield { stageIndex: 0, status: "running" };
      await connectKiwoom(queryClient, { acknowledged: options.acknowledged ?? false });
      const latest = useKiwoomLinkStore.getState().kiwoom;
      if (!latest) {
        yield { stageIndex: 0, status: "failed", refusal: "unknown" };
        return;
      }
      if (latest.state === "connected") {
        yield { stageIndex: CONNECT_STEPS.length, status: "connected" };
        return;
      }
      if (latest.state === "failed") {
        yield {
          stageIndex: localConnectStageIndex(latest),
          status: "failed",
          refusal: refusalFromLocalProblem(latest.problem, latest.message),
          detail: latest.message,
          retryAt: latest.retryAt,
        };
        return;
      }
      yield {
        stageIndex: localConnectStageIndex(latest),
        status: latest.state === "connecting" ? "running" : "idle",
        retryAt: latest.retryAt,
      };
    },
    async accounts(): Promise<readonly MaskedAccount[]> {
      const orders = await getJson<OrdersStatus>("/api/system/orders");
      return orders.accounts
        .filter((account): account is typeof account & { accountTail: string } => account.accountTail !== null)
        .map((account) => ({
          keyId: account.keyId,
          alias: account.alias,
          accountTail: account.accountTail,
          broker: account.broker,
        }));
    },
  };
}
