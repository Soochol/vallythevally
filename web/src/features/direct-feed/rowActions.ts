import type { Broker } from "../../api/generated/contract/Broker";
import { installedDirectControls } from "../../feed/direct/controls";
import { openSystemSettings } from "../system-settings/open";
import type { BrokerRow, RowFix } from "./brokerRows";

export const openAccountDetail = (keyId: string) => openSystemSettings({ kind: "account", keyId });

export function fixOf(row: BrokerRow, fix: RowFix, onOpenIp?: (broker: Broker) => void): () => void {
  const { keyId } = row;
  switch (fix) {
    case "resume":
      return () => keyId !== null && installedDirectControls()?.resume(keyId);
    case "takeover":
      return () => keyId !== null && installedDirectControls()?.takeover(keyId);
    case "retry":
      return () => keyId !== null && installedDirectControls()?.retry(keyId);
    case "ip":
      return () => {
        if (onOpenIp !== undefined) onOpenIp(row.broker);
        else openSystemSettings("kiwoom");
      };
    case "key":
      return () => openAccountDetail(row.rowId);
  }
}
