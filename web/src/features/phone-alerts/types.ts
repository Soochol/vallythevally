import type { ScreenerRow } from "../../api/generated/ScreenerRow";

export const ALERT_HISTORY_STORAGE_KEY = "vally:phone-alerts-history";
export const ALERT_SETTINGS_STORAGE_KEY = "vally:phone-alerts-settings";
export const MAX_ALERT_HISTORY = 100;

export type AlertSection = "inbox" | "rules";
export type AlertFilterScope = "today" | "all";
export type AlertSpoofingCost = "high" | "medium" | "low";

export interface AlertEvidenceLine {
  readonly id: string;
  readonly text: string;
  readonly met: boolean;
  readonly cost: AlertSpoofingCost;
}

export type AlertRecordSource =
  | {
      readonly kind: "screener_entry";
      readonly screenId: string;
      readonly screenName: string;
    }
  | {
      readonly kind: "composite_rule";
      readonly ruleId: string;
      readonly ruleName: string;
      readonly paper: boolean;
    };

export interface AlertRecord {
  readonly id: string;
  readonly symbol: string;
  readonly symbolName: string;
  readonly changeRate: number | null;
  readonly close: number | null;
  readonly triggeredAtMs: number;
  readonly read: boolean;
  readonly quiet: boolean;
  readonly source: AlertRecordSource;
  readonly evidence: readonly AlertEvidenceLine[];
}

export interface QuietHoursConfig {
  readonly enabled: boolean;
  readonly startMinute: number;
  readonly endMinute: number;
}

export const DEFAULT_QUIET_HOURS: QuietHoursConfig = {
  enabled: false,
  startMinute: 22 * 60,
  endMinute: 8 * 60,
};

export interface PhoneAlertsSettings {
  readonly quietHours: QuietHoursConfig;
  readonly disabledScreenIds: readonly string[];
}

export const DEFAULT_PHONE_ALERTS_SETTINGS: PhoneAlertsSettings = {
  quietHours: DEFAULT_QUIET_HOURS,
  disabledScreenIds: [],
};

export interface ScreenerRunDiff {
  readonly screenId: string;
  readonly screenName: string;
  readonly enteredRows: readonly ScreenerRow[];
}
