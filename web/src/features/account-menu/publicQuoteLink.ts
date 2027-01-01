import { useMemo } from "react";
import { readDirectEnabled } from "../../feed/direct/config";
import type { EngineState, VaultReport } from "../../feed/enginePort";
import { usePublicMode } from "../../api/serverMode";
import { directUsable, type PresenceKey, useKeyPresenceStore } from "../../stores/keyPresence";
import { readVaultLocation } from "../../vault-client/config";
import { ENGINE_HELD_BY_OLD_TAB_TEXT } from "../../vault-client/directFeedCopy";
import { directConnectSummary } from "../../vault-client/vaultDriver";
import type { AppOnlyAccountListing } from "../../vault/engine/keys";
import type { EnginePoolView } from "../../vault/engine/types";
import type { QuoteLink } from "./accountMenuView";

export interface DirectPresence {
  readonly vault: VaultReport;
  readonly engine: EngineState;
  readonly engineHeldByOldTab: boolean;
  readonly pool: EnginePoolView | null;
  readonly keys: readonly PresenceKey[];
  readonly appOnlyAccounts: readonly AppOnlyAccountListing[];
}

const noKey: QuoteLink = { state: "noKey", tone: "gray", detail: "증권사 키를 등록하면 시세를 직접 받습니다" };
const connecting: QuoteLink = { state: "connecting", tone: "amber", detail: "시세에 연결하는 중입니다" };
const connected: QuoteLink = { state: "connected", tone: "mint", detail: "내 키로 시세를 직접 받습니다" };
const noDirectKey: QuoteLink = { state: "disconnected", tone: "gray", detail: "이 브라우저에서 시세를 직접 받는 키가 없습니다" };
const directOff: QuoteLink = { state: "disconnected", tone: "gray", detail: "이 화면은 내 키로 시세를 직접 받지 않습니다" };
const failed = (detail: string): QuoteLink => ({ state: "failed", tone: "red", detail });

export function directQuoteLink({ vault, engine, engineHeldByOldTab, pool, keys, appOnlyAccounts }: DirectPresence): QuoteLink | null {
  if (vault.type === "unknown") return null;
  if (vault.type === "silent") return failed("금고를 열지 못했습니다. 잠시 뒤 새로 고치세요.");
  if (vault.count === 0) return noKey;
  if (engineHeldByOldTab) return failed(ENGINE_HELD_BY_OLD_TAB_TEXT);
  if (directUsable({ engine, pool, keys })) return connected;
  const summary = directConnectSummary({ engine, pool, keys, appOnly: appOnlyAccounts }, true);
  switch (summary.state) {
    case "failed":
      return failed(summary.detail);
    case "running":
      return connecting;
    case "idle":
    case "connected":
      return noDirectKey;
    default: {
      const _exhaustive: never = summary;
      return _exhaustive;
    }
  }
}

export function usePublicQuoteLink(): QuoteLink | null {
  const publicMode = usePublicMode();
  const vault = useKeyPresenceStore((s) => s.vault);
  const engine = useKeyPresenceStore((s) => s.engine);
  const engineHeldByOldTab = useKeyPresenceStore((s) => s.engineHeldByOldTab);
  const pool = useKeyPresenceStore((s) => s.pool);
  const keys = useKeyPresenceStore((s) => s.keys);
  const appOnlyAccounts = useKeyPresenceStore((s) => s.appOnlyAccounts);
  return useMemo(() => {
    if (!publicMode) return null;
    if (!readDirectEnabled() || readVaultLocation() === null) return directOff;
    return directQuoteLink({ vault, engine, engineHeldByOldTab, pool, keys, appOnlyAccounts });
  }, [publicMode, vault, engine, engineHeldByOldTab, pool, keys, appOnlyAccounts]);
}
