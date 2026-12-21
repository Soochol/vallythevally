import type { Broker } from "../api/generated/contract/Broker";
import { conditionOfKey, type KeyCondition } from "./keyStates";
import { brokerNeedsIpRegistration, type WizardFacts, type WizardRefusal, type WizardStoredProgress } from "./keyFlow";
import type { EngineState } from "../feed/enginePort";
import { isBrokerAppOnlyHere, isBrokerDirectHere } from "../shell";
import type { PresenceKey } from "../stores/keyPresence";
import type { EnginePoolView } from "../vault/engine/types";
import type { VaultStatus } from "../vault/protocol";

export const DIRECT_CONNECT_STAGES: readonly string[] = [
  "키 확인",
  "증권사 토큰 발급",
  "계좌 읽기",
];

export type DirectConnectSummary = {
  readonly stage: number;
  readonly retryKind: "reconnect" | "takeover" | "retry" | null;
  readonly targetKeyId: string | null;
} & (
  | { readonly state: "failed"; readonly refusal: WizardRefusal; readonly detail: string }
  | { readonly state: "idle" | "running" | "connected"; readonly refusal: null; readonly detail: null }
);

const APP_ONLY_STORED_SUMMARY: DirectConnectSummary = {
  state: "connected",
  stage: DIRECT_CONNECT_STAGES.length,
  refusal: null,
  detail: null,
  retryKind: null,
  targetKeyId: null,
};

const IDLE_SUMMARY: DirectConnectSummary = { state: "idle", stage: 0, refusal: null, detail: null, retryKind: null, targetKeyId: null };

export function directConnectSummary(
  presence: { readonly engine: EngineState; readonly pool: EnginePoolView | null; readonly keys: readonly PresenceKey[]; readonly appOnly?: readonly { readonly broker: Broker }[] },
  hasKeys: boolean,
  broker?: Broker | null,
): DirectConnectSummary {
  if (!hasKeys) return IDLE_SUMMARY;
  if (broker && isBrokerAppOnlyHere(broker)) return APP_ONLY_STORED_SUMMARY;
  const matching = presence.keys.filter((key) => broker === undefined || broker === null || key.broker === broker);
  const relevant = matching.filter((key) => isBrokerDirectHere(key.broker) && conditionOfKey(key) !== "off");
  const appOnlyStored = (presence.appOnly ?? []).some((item) => broker === undefined || broker === null || item.broker === broker);
  if (relevant.length === 0 && appOnlyStored) return APP_ONLY_STORED_SUMMARY;
  if (relevant.length === 0 && matching.length > 0) return IDLE_SUMMARY;
  if (presence.pool?.type === "ip_registration_needed" && relevant.some((key) => key.broker === "kiwoom")) {
    return {
      state: "failed",
      stage: 1,
      refusal: "ip_not_registered",
      detail: "증권사가 이 PC의 IP를 거절했습니다.",
      retryKind: "reconnect",
      targetKeyId: null,
    };
  }
  const firstIn = (condition: KeyCondition) => relevant.find((key) => conditionOfKey(key) === condition);
  const ipBlocked = firstIn("ip_blocked");
  if (ipBlocked) {
    return {
      state: "failed",
      stage: 1,
      refusal: "ip_not_registered",
      detail: "증권사가 이 PC의 IP를 거절했습니다.",
      retryKind: "retry",
      targetKeyId: ipBlocked.id,
    };
  }
  const elsewhere = firstIn("elsewhere");
  if (elsewhere) {
    return {
      state: "failed",
      stage: 1,
      refusal: "key_in_use",
      detail: "이 키는 다른 곳에서 쓰고 있습니다.",
      retryKind: "takeover",
      targetKeyId: elsewhere.id,
    };
  }
  const rejected = firstIn("rejected");
  if (rejected) {
    return {
      state: "failed",
      stage: 1,
      refusal: "key_rejected",
      detail: "증권사가 앱키·시크릿을 받지 않았습니다. 키를 다시 확인하세요.",
      retryKind: "retry",
      targetKeyId: rejected.id,
    };
  }
  const lost = firstIn("lost");
  if (lost) {
    return {
      state: "failed",
      stage: 1,
      refusal: "broker_unavailable",
      detail: "증권사가 지금 응답하지 않습니다. 잠시 뒤 다시 시도하세요.",
      retryKind: "retry",
      targetKeyId: lost.id,
    };
  }
  const readyKey = firstIn("active");
  if (readyKey) {
    return {
      state: "connected",
      stage: DIRECT_CONNECT_STAGES.length,
      refusal: null,
      detail: null,
      retryKind: null,
      targetKeyId: readyKey.id,
    };
  }
  if (presence.engine === "unavailable") {
    return {
      state: "failed",
      stage: 0,
      refusal: "unknown",
      detail: "이 브라우저에서 직접 연결을 시작하지 못했습니다.",
      retryKind: null,
      targetKeyId: null,
    };
  }
  const stage = presence.engine === "ready" && relevant.length > 0 ? 1 : 0;
  return { state: "running", stage, refusal: null, detail: null, retryKind: null, targetKeyId: null };
}

export function publicWizardFacts(
  status: VaultStatus | null,
  progress: WizardStoredProgress,
  lastFailure: WizardRefusal | null,
  directConnected = false,
): WizardFacts {
  const connected = directConnected || Boolean(status?.connected);
  const keysStored = (status?.keys ?? 0) > 0;
  const broker = progress.broker ?? null;
  const ipNeeded = broker === null || brokerNeedsIpRegistration(broker);
  return {
    brokerChosen: broker !== null || keysStored || connected,
    ipConfirmed: progress.ipConfirmedAt !== null || connected || !ipNeeded,
    keysStored,
    connected,
    lastFailure,
  };
}
