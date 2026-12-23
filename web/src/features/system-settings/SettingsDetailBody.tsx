import type { SettingsDetail } from "../../lib/settingsPlace";
import type { VaultLocation } from "../../vault-client/config";
import { AccountAddDetail } from "../direct-feed/AccountAddDetail";
import { AccountDetail } from "../direct-feed/AccountDetail";
import { KeyRestoreDetail } from "../direct-feed/KeyRestoreDetail";
import { VaultSyncDetail } from "../direct-feed/VaultSyncDetail";
import { BundleImportDetail } from "../setup-bundle/BundleImportDetail";

export function SettingsDetailBody({ detail, vault }: { detail: SettingsDetail; vault: VaultLocation | null }) {
  switch (detail.kind) {
    case "account-add":
      return vault === null ? null : <AccountAddDetail vault={vault} initialBroker={detail.broker} />;
    case "key-restore":
      return vault === null ? null : <KeyRestoreDetail vault={vault} />;
    case "account":
      return vault === null ? null : <AccountDetail vault={vault} keyId={detail.keyId} />;
    case "vault-sync":
      return vault === null ? null : <VaultSyncDetail vault={vault} />;
    case "bundle-import":
      return <BundleImportDetail file={detail.file} />;
  }
}
