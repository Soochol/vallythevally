export type TransferMode = "net" | "gross";
export const TRANSFER_RANGE_PRESETS = ["all", "last60", "last30", "last10", "peak"] as const;
export type TransferRangePreset = (typeof TRANSFER_RANGE_PRESETS)[number];

export const BROKER_VIEWS = ["board", "list", "table", "transfer"] as const;
export type BrokerView = (typeof BROKER_VIEWS)[number];

export const BROKER_CARDS = ["bars", "both", "numbers"] as const;
export type BrokerCards = (typeof BROKER_CARDS)[number];

export const BROKER_BOARD_SCOPES = ["top", "all"] as const;
export type BrokerBoardScope = (typeof BROKER_BOARD_SCOPES)[number];

export interface BrokerPrefs {
  readonly transferMode: TransferMode;
  readonly transferShowOther: boolean;
  readonly transferRangePreset: TransferRangePreset;
  readonly replayView: BrokerView;
  readonly replayCards: BrokerCards;
}

export const DEFAULT_BROKER_PREFS: BrokerPrefs = {
  transferMode: "net",
  transferShowOther: true,
  transferRangePreset: "all",
  replayView: "transfer",
  replayCards: "numbers",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isBrokerView = (value: unknown): value is BrokerView =>
  value === "board" || value === "list" || value === "table" || value === "transfer";

export const isBrokerCards = (value: unknown): value is BrokerCards =>
  value === "bars" || value === "both" || value === "numbers";

export const isBrokerBoardScope = (value: unknown): value is BrokerBoardScope =>
  value === "top" || value === "all";

const isTransferMode = (value: unknown): value is TransferMode =>
  value === "net" || value === "gross";

const isTransferRangePreset = (value: unknown): value is TransferRangePreset =>
  TRANSFER_RANGE_PRESETS.some((preset) => preset === value);

export function parseBrokerPrefs(raw: unknown): BrokerPrefs {
  if (!isRecord(raw)) return DEFAULT_BROKER_PREFS;
  const flag = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);
  return {
    transferMode: isTransferMode(raw.transferMode) ? raw.transferMode : DEFAULT_BROKER_PREFS.transferMode,
    transferShowOther: flag(raw.transferShowOther, DEFAULT_BROKER_PREFS.transferShowOther),
    transferRangePreset: isTransferRangePreset(raw.transferRangePreset) ? raw.transferRangePreset : DEFAULT_BROKER_PREFS.transferRangePreset,
    replayView: isBrokerView(raw.replayView) ? raw.replayView : DEFAULT_BROKER_PREFS.replayView,
    replayCards: isBrokerCards(raw.replayCards) ? raw.replayCards : DEFAULT_BROKER_PREFS.replayCards,
  };
}

export function mergeBrokerPrefs(current: BrokerPrefs, patch: Partial<BrokerPrefs>): BrokerPrefs {
  const next: BrokerPrefs = {
    transferMode: patch.transferMode ?? current.transferMode,
    transferShowOther: patch.transferShowOther ?? current.transferShowOther,
    transferRangePreset: patch.transferRangePreset ?? current.transferRangePreset,
    replayView: patch.replayView ?? current.replayView,
    replayCards: patch.replayCards ?? current.replayCards,
  };
  if (
    next.transferMode === current.transferMode &&
    next.transferShowOther === current.transferShowOther &&
    next.transferRangePreset === current.transferRangePreset &&
    next.replayView === current.replayView &&
    next.replayCards === current.replayCards
  ) {
    return current;
  }
  return next;
}
