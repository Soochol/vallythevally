import type { MarketOrigin } from "../../api/generated/contract/MarketOrigin";
import { type ChartSource, stalestOrigin } from "./savedSource";

export const SECONDARY_BADGE_TEXT = "보조 시세";

export const SECONDARY_DETAIL_LINES: readonly string[] = [
  "주 시세 대신 보조 시세로 보고 있습니다.",
  "VI·프로그램·거래원은 받지 못합니다.",
  "주 시세가 돌아오면 봉을 자동으로 바꿉니다.",
];

export function badgeOrigin(source: ChartSource | null, feedSecondary: boolean): MarketOrigin {
  return stalestOrigin([source?.origin ?? "kiwoom", feedSecondary ? "kis" : "kiwoom"]);
}
