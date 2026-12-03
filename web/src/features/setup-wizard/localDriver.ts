import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { PublicIpCheck } from "../../api/generated/PublicIpCheck";
import { type IpToRegister, refusalFromLocalProblem, type WizardFacts } from "../key-wizard/flow";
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
  const lastFailure =
    status.state === "failed"
      ? refusalFromLocalProblem(status.problem, status.message, "kiwoom", status.needsAcknowledgement)
      : null;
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
