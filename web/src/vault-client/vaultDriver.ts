import { type DeviceSigner, fetchTicket, TicketError } from "../feed/ticket";
import { gatewayRuntime } from "../gateway/start";
import type { VaultStatus } from "../vault/protocol";
import {
  type ConnectProgress,
  type KeyWizardDriver,
  type MaskedAccount,
  refusalFromVaultFailure,
  type WizardFacts,
  type WizardRefusal,
  type WizardStoredProgress,
} from "../features/key-wizard/flow";
import type { VaultClient } from "./client";
import { fetchGatewayEgress, readGatewayHttpOrigin } from "./egress";

export const PUBLIC_CONNECT_STAGES: readonly string[] = [
  "로그인 확인",
  "게이트웨이 키 확인",
  "키 봉투 보냄",
  "키움 토큰 발급",
  "계좌 읽기",
];

export function publicWizardFacts(
  status: VaultStatus | null,
  progress: WizardStoredProgress,
  syncedVersion: number | null,
  lastFailure: WizardRefusal | null,
): WizardFacts {
  const connected = Boolean(status?.connected);
  const keysStored = (status?.keys ?? 0) > 0;
  return {
    ipConfirmed: progress.ipConfirmedAt !== null || connected,
    keysStored,
    storageChosen: syncedVersion !== null ? "sync" : progress.storageChosen,
    connected,
    lastFailure,
  };
}

export function createVaultWizardDriver(options: {
  client: VaultClient;
  signer: DeviceSigner;
  getStatus: () => VaultStatus | null;
  getProgress: () => WizardStoredProgress;
  getSyncedVersion: () => number | null;
  getLastFailure: () => WizardRefusal | null;
  gatewayOrigin?: string | null;
}): KeyWizardDriver {
  return {
    mode: "public",
    keyStep: { kind: "vault-frame", view: "keys" },
    storageStep: "vault-sync",
    async facts() {
      return publicWizardFacts(
        options.getStatus(),
        options.getProgress(),
        options.getSyncedVersion(),
        options.getLastFailure(),
      );
    },
    async registerIp() {
      return fetchGatewayEgress(options.gatewayOrigin ?? readGatewayHttpOrigin());
    },
    async *connect(): AsyncIterable<ConnectProgress> {
      yield { stageIndex: 0, status: "running" };
      let ticket: string;
      try {
        ticket = (await fetchTicket(options.signer, "gw")).ticket;
      } catch (error) {
        const refusal: WizardRefusal = error instanceof TicketError ? "signed_out" : "broker_unavailable";
        yield { stageIndex: 0, status: "failed", refusal };
        return;
      }
      yield { stageIndex: 2, status: "running" };
      try {
        const reply = await options.client.request({ type: "connect", ticket });
        if (reply.type === "failed") {
          const refusal = refusalFromVaultFailure(reply.code);
          const stageIndex = refusal === "signed_out" ? 0 : refusal === "key_in_use" ? 2 : 3;
          yield { stageIndex, status: "failed", refusal };
          return;
        }
        yield { stageIndex: PUBLIC_CONNECT_STAGES.length, status: "connected" };
      } catch {
        yield { stageIndex: 2, status: "failed", refusal: "broker_unavailable" };
      }
    },
    async accounts(): Promise<readonly MaskedAccount[]> {
      const orders = await gatewayRuntime()?.orders.status();
      if (!orders) return [];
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
