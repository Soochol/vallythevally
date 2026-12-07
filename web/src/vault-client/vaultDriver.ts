import { BROKER_PROFILE } from "../api/generated/brokerProfiles";
import type { Broker } from "../api/generated/contract/Broker";
import { brokerNeedsIpRegistration, type WizardFacts, type WizardRefusal, type WizardStoredProgress } from "../features/key-wizard/flow";
import type { EngineState } from "../feed/enginePort";
import type { PresenceKey } from "../stores/keyPresence";
import type { EnginePoolView } from "../vault/engine/types";
import type { VaultStatus } from "../vault/protocol";

export const PUBLIC_CONNECT_STAGES: readonly string[] = [
  "로그인 확인",
  "주문 서버 키 확인",
  "키 봉투 보냄",
  "증권사 토큰 발급",
  "계좌 읽기",
];

export const DIRECT_CONNECT_STAGES: readonly string[] = [
  "키 확인",
  "증권사 토큰 발급",
  "계좌 읽기",
];

export interface DirectConnectSummary {
  readonly state: "idle" | "running" | "connected" | "failed";
  readonly stage: number;
  readonly refusal: WizardRefusal | null;
  readonly detail: string | null;
  readonly retryKind: "reconnect" | "takeover" | "retry" | null;
  readonly targetKeyId: string | null;
  readonly statusText: string;
}

const APP_ONLY_STORED_SUMMARY: DirectConnectSummary = {
  state: "connected",
  stage: DIRECT_CONNECT_STAGES.length,
  refusal: null,
  detail: null,
  retryKind: null,
  targetKeyId: null,
  statusText: "저장됨 · 데스크톱 앱에서 주문",
};

const ALL_KEYS_OFF_SUMMARY: DirectConnectSummary = { state: "idle", stage: 0, refusal: null, detail: null, retryKind: null, targetKeyId: null, statusText: "사용 중지됨" };

export function directConnectSummary(
  presence: { readonly engine: EngineState; readonly pool: EnginePoolView | null; readonly keys: readonly PresenceKey[]; readonly appOnly?: readonly { readonly broker: Broker }[] },
  hasKeys: boolean,
  broker?: Broker | null,
): DirectConnectSummary {
  if (!hasKeys) {
    return { state: "idle", stage: 0, refusal: null, detail: null, retryKind: null, targetKeyId: null, statusText: "저장된 키 없음" };
  }
  if (broker && BROKER_PROFILE[broker].placement.web === "app_only") return APP_ONLY_STORED_SUMMARY;
  const matching = presence.keys.filter((key) => broker === undefined || broker === null || key.broker === broker);
  const relevant = matching.filter((key) => BROKER_PROFILE[key.broker].placement.web === "direct" && !key.disabled);
  const appOnlyStored = (presence.appOnly ?? []).some((item) => broker === undefined || broker === null || item.broker === broker);
  if (relevant.length === 0 && appOnlyStored) return APP_ONLY_STORED_SUMMARY;
  if (relevant.length === 0 && matching.length > 0) return ALL_KEYS_OFF_SUMMARY;
  if (presence.pool?.type === "ip_registration_needed") {
    return {
      state: "failed",
      stage: 1,
      refusal: "ip_not_registered",
      detail: "증권사가 이 PC의 IP를 거절했습니다.",
      retryKind: "reconnect",
      targetKeyId: null,
      statusText: "이 PC의 IP 등록 필요",
    };
  }
  const elsewhere = relevant.find((key) => key.owner === "elsewhere" || key.owner === "taken_over" || (key.view?.type === "blocked" && key.view.reason === "in_use_elsewhere"));
  if (elsewhere) {
    return {
      state: "failed",
      stage: 1,
      refusal: "key_in_use",
      detail: "이 키는 다른 곳에서 쓰고 있습니다.",
      retryKind: "takeover",
      targetKeyId: elsewhere.id,
      statusText: "다른 곳에서 쓰는 중",
    };
  }
  const rejected = relevant.find((key) => key.view?.type === "blocked" && key.view.reason === "token_rejected");
  if (rejected) {
    return {
      state: "failed",
      stage: 1,
      refusal: "key_rejected",
      detail: "증권사가 앱키·시크릿을 받지 않았습니다. 키를 다시 확인하세요.",
      retryKind: "retry",
      targetKeyId: rejected.id,
      statusText: "키 확인 필요",
    };
  }
  const lost = relevant.find((key) => key.view?.type === "blocked" && key.view.reason === "token_lost");
  if (lost) {
    return {
      state: "failed",
      stage: 1,
      refusal: "broker_unavailable",
      detail: "증권사가 지금 응답하지 않습니다. 잠시 뒤 다시 시도하세요.",
      retryKind: "retry",
      targetKeyId: lost.id,
      statusText: "다시 연결 필요",
    };
  }
  const readyKey = relevant.find((key) => key.owner === "owned" && key.view?.type === "ready");
  if (readyKey) {
    return {
      state: "connected",
      stage: DIRECT_CONNECT_STAGES.length,
      refusal: null,
      detail: null,
      retryKind: null,
      targetKeyId: readyKey.id,
      statusText: "연결됨",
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
      statusText: "직접 연결 불가",
    };
  }
  const stage = presence.engine === "ready" && relevant.length > 0 ? 1 : 0;
  return { state: "running", stage, refusal: null, detail: null, retryKind: null, targetKeyId: null, statusText: "연결 확인 중" };
}

export function publicWizardFacts(
  status: VaultStatus | null,
  progress: WizardStoredProgress,
  syncedVersion: number | null,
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
    storageChosen: syncedVersion !== null ? "sync" : progress.storageChosen,
    connected,
    lastFailure,
  };
}
